import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {indexedDB} from 'fake-indexeddb';
const ctx = {console, crypto, TextEncoder, AbortController, DOMException, indexedDB, setTimeout, clearTimeout, performance};
for (const f of ['translation-contract','overlay-renderer','content-store','content']) {
  const code=fs.readFileSync(new URL('../'+f+'.js',import.meta.url),'utf8');
  vm.runInNewContext(code.replace('  start();','  globalThis.api={Cache,Corrections,Pipeline,pixelBudget,groupLines,splitBatches};'),ctx);
}
const {Cache,Corrections,Pipeline,pixelBudget,groupLines,splitBatches}=ctx.api;
const page={src:'https://test.invalid/page',naturalWidth:600,naturalHeight:800};
const bubbles=Array.from({length:270},(_,i)=>({text:'Wait here!',id:'b'+i,confidence:90,box:{x:.1,y:i/300,w:.2,h:.001}}));
const engine={id:'opus',model:'test',version:'1'};
const pipeline=(cache,translate,n=3)=>new Pipeline({
  cache, prepared:new WeakMap([[page,bubbles.slice(0,n)]]), settings:{translationMode:'opus',glossary:{}},
  translator:{describe:async()=>({engine,warnings:[]}),translate}
});
test('Eksik balon tamamlandı sayılmaz, tekrar deneme yalnızca eksik kimliği gönderir',async()=>{
  const cache=new Cache(crypto.randomUUID()),calls=[];
  const p=pipeline(cache,async r=>{
    calls.push([...r.balloons.map(b=>b.id)]);
    return {engine,translations:r.balloons.map(b=>b.id==='b1'&&calls.length===1?null:'Burada bekle!')};
  });
  const run=()=>p.process(page,new AbortController().signal);
  const first=await run();
  assert.equal(first[1].tr,null);
  const second=await run();
  assert.ok(second.every(b=>b.tr));
  assert.deepEqual(calls,[['b0','b1'],['b2'],['b1']]);
  await run();
  assert.equal(calls.length,3);
  await cache.close();
});
test('270 balon ve 32 bin karakter sınırı önceden bölünür, sıra korunur',async()=>{
  const cache=new Cache(crypto.randomUUID());
  const p=pipeline(cache,async r=>({engine,translations:r.balloons.map(b=>'Türkçe '+b.id)}),270);
  const out=await p.process(page,new AbortController().signal);
  assert.equal(out.length,270);
  assert.ok(out.every((b,i)=>b.tr==='Türkçe b'+i));
  assert.equal(splitBatches(Array(17).fill({text:'x'.repeat(2000)})).length,2);
  await cache.close();
});
test('Önbellek boyutu güncellenen ve süresi geçen kayıtları iki kez saymaz',async()=>{
  const c=new Cache(crypto.randomUUID());
  await c.put('tr','a','eski',1);
  await c.put('tr','a','yeni',1);
  assert.equal((await c.stats()).tr.entries,1);
  await c.get('tr','a',2);
  assert.equal((await c.stats()).tr.bytes,0);
  await c.close();
});
test('Kullanıcı düzeltmesi siteye özeldir ve değişen repliğe taşınmaz',async()=>{
  const db={}, storage={get:async()=>db,set:async rows=>Object.assign(db,rows),remove:async keys=>keys.forEach(k=>delete db[k])};
  const a=new Corrections(storage,'a'), b=new Corrections(storage,'b');
  await a.write(bubbles[0],'Bekle');
  await b.write(bubbles[0],'Dur');
  assert.equal((await a.load([bubbles[0]])).get('b0'),'Bekle');
  assert.equal((await a.load([{...bubbles[0],text:'Changed'}])).size,0);
  await a.clear();
  assert.equal((await b.load([bubbles[0]])).get('b0'),'Dur');
});
test('RAM bütçesi ve kısa durum satırları, gürültüyle birlikte sınanır',()=>{
  assert.deepEqual([2,4,8,16].map(pixelBudget),[16e6,32e6,64e6,96e6]);
  const grouped=groupLines(['HP: 950/1000','GO!','NNN','1234'].map((text,i)=>({text,confidence:61,box:{x:5,y:i*100,w:140,h:25}})));
  assert.deepEqual([...grouped.map(b=>b.text)],['HP: 950/1000','GO!']);
});
// OCR testleri için geçerli tek balonluk örnek: boş OCR artık başarı sayılmaz.
const ocrLines=[{text:'WAIT HERE!',confidence:90,box:{x:20,y:20,w:200,h:30}}];
const ocrTranslator={describe:async()=>({engine,warnings:[]}),translate:async r=>({engine,translations:r.balloons.map(()=>'Burada bekle!')})};
test('Değişmeyen resim ikinci kez indirilmez, değişen piksel izi eski çeviriyi kullanmaz',async()=>{
  let pixel=1,downloads=0,reads=0;
  ctx.OffscreenCanvas=class { getContext(){return {drawImage(){},getImageData(){return {data:new Uint8Array([pixel])};}};} };
  const c=new Cache(crypto.randomUUID());
  const p=new Pipeline({cache:c,ocr:{version:'t',recognize:async()=>{reads++;return {width:600,height:800,lines:ocrLines};}},translator:ocrTranslator,settings:{glossary:{}}});
  p.download=async()=>{downloads++;return 'data:';};
  try{
    for (const n of [1,1,2]) {
      pixel=n;
      await p.process({...page,complete:true},new AbortController().signal);
    }
    assert.equal(downloads,2);
    assert.equal(reads,2);
  } finally {delete ctx.OffscreenCanvas;await c.close();}
});

test('Sözlük içeren eski kayıt açık anahtar bırakmadan taşınır ve tekrar çevrilmez',async()=>{
  const c=new Cache(crypto.randomUUID()), C=ctx.MangaFlowTranslation;
  const request={balloons:[{id:'1',text:'Wait here!'}],glossary:{SECRET:'Gizli'}};
  const old=C.cacheIdentity(engine,request), key=await C.storageIdentity(engine,request);
  assert.ok(old.includes('Gizli'));
  assert.match(key,/^context:[a-f0-9]{64}$/);
  await c.put('tr',old,'Burada bekle!',1);
  await c.close();
  assert.equal(await c.get('tr',old,1),undefined);
  assert.equal(await c.get('tr',key,1),'Burada bekle!');
  assert.equal((await c.stats()).tr.entries,1);
  await c.close();
});
test('Kısa oturumlar arasında kalıcı önbellek sınırı aşılmaz',async()=>{
  const name=crypto.randomUUID();
  for (let i=0;i<5;i++) {
    const c=new Cache(name,indexedDB,{tr:{maxEntries:2,maxBytes:1000}});
    await c.put('tr','key'+i,i,1);
    assert.ok((await c.stats()).tr.entries<=2);
    await c.close();
  }
});
test('Claude aynı adres ve boyuttaki farklı görüntüde eski OCR kutularını kullanmaz',async()=>{
  let reads=0;
  const c=new Cache(crypto.randomUUID());
  const p=new Pipeline({cache:c,ocr:{version:'t',recognize:async()=>{reads++;return {width:600,height:800,lines:ocrLines};}},translator:ocrTranslator,settings:{translationMode:'claude',glossary:{}}});
  for (const data of ['AA','AA','BB']) {
    p.download=async()=>data;
    await p.process({...page},new AbortController().signal);
  }
  assert.equal(reads,2);
  await c.close();
});

test('Claude bağlamı değiştiğinde tamamlanan grupları yeniden göndermez veya karışık sonucu tam önbelleğe yazmaz',async()=>{
  const cache=new Cache(crypto.randomUUID()),calls=[];
  const claude={id:'claude',model:'fixture',version:'1'};
  const p=new Pipeline({
    cache, prepared:new WeakMap([[page,bubbles.slice(0,34)]]),
    settings:{translationMode:'claude',chapterMemory:true,memoryDepth:6,glossary:{}},
    translator:{
      describe:async()=>({engine:claude,warnings:[]}),
      translate:async request=>{
        calls.push({ids:Array.from(request.balloons,b=>b.id),previous:request.previous?.[0]?.tr});
        return {engine:claude,translations:request.balloons.map(b=>calls.length===1 && b.id==='b1' ? null : 'Burada bekle!')};
      }
    }
  });
  const run=tr=>p.process(page,new AbortController().signal,null,()=>true,page,async()=>[{en:'I can go now.',tr}]);
  try {
    const first=await run('Artık gidebilirim.');
    assert.equal(first[1].tr,null);
    assert.deepEqual(calls.map(call=>call.ids.length),[32,2]);

    const recovered=await run('Hemen gidiyorum.');
    assert.ok(recovered.every(b=>b.tr==='Burada bekle!'));
    assert.deepEqual(calls[2].ids,['b1']);

    await run('Hemen gidiyorum.');
    assert.deepEqual(calls.slice(3).map(call=>call.ids.length),[32]);
    assert.equal(calls[3].previous,'Hemen gidiyorum.');
    await run('Hemen gidiyorum.');
    assert.equal(calls.length,4);
    await run('Az sonra gidiyorum.');
    assert.equal(calls.length,5,'Yalnızca bağlamı aynı olan tam yanıt yeniden kullanılabilir.');
  } finally {
    await cache.close();
  }
});
test('Yerel mod: okunamayan görselde aynı adres ve boyut, değişen bayt eski OCR kutularını kullanmaz',async()=>{
  for (const translationMode of ['opus','hybrid','ollama','chrome']) {
    let reads=0,downloads=0;
    const c=new Cache(crypto.randomUUID());
    const p=new Pipeline({cache:c,ocr:{version:'t',recognize:async()=>{reads++;return {width:600,height:800,lines:ocrLines};}},translator:ocrTranslator,settings:{translationMode,glossary:{}}});
    for (const data of ['AA','AA','BB','AA']) {
      p.download=async()=>{downloads++;return data;};
      await p.process({...page},new AbortController().signal);
    }
    assert.equal(reads,2,translationMode+': değişen bayt yeniden okunmadı ya da aynı bayt yeniden okundu');
    assert.equal(downloads,4,translationMode+': işlem başına tek indirme beklenir');
    await c.close();
  }
});
test('Sıfır OCR grubu PermanentError verir, hazır boş sonuç yeniden OCR\'a düşer',async()=>{
  let reads=0,lines=[];
  const c=new Cache(crypto.randomUUID()),img={...page},prepared=new WeakMap([[img,[]]]);
  const p=new Pipeline({cache:c,prepared,ocr:{version:'t',recognize:async()=>{reads++;return {width:600,height:800,lines};}},translator:ocrTranslator,settings:{translationMode:'opus',glossary:{}}});
  p.download=async()=>'ZZ';
  await assert.rejects(p.process(img,new AbortController().signal),e=>e.name==='PermanentError'&&e.code==='no-text');
  assert.equal(reads,1);
  assert.equal(prepared.has(img),false);
  lines=ocrLines;
  assert.equal((await p.process(img,new AbortController().signal))[0].tr,'Burada bekle!');
  assert.equal(reads,2);
  await c.close();
});

test('OPUS görünürlük değişince yalnızca eksik balonu yeniden çevirir',async()=>{
  for(const visible of [true,false]){
    const cache=new Cache(crypto.randomUUID()),calls=[];
    const p=pipeline(cache,async r=>{
      calls.push([...r.balloons.map(b=>b.id)]);
      return {engine,translations:r.balloons.map(b=>b.id==='b1'&&calls.length===1?null:'Burada bekle!')};
    },6);
    const run=v=>p.process(page,new AbortController().signal,undefined,()=>v);
    assert.equal((await run(visible))[1].tr,null);
    const n=calls.length;
    assert.ok((await run(!visible)).every(b=>b.tr));
    assert.deepEqual(calls.slice(n),[['b1']]);
    await cache.close();
  }
});
