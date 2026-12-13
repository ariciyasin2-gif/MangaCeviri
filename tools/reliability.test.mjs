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
test('Değişmeyen resim ikinci kez indirilmez, değişen piksel izi eski çeviriyi kullanmaz',async()=>{
  let pixel=1,downloads=0,reads=0;
  ctx.OffscreenCanvas=class { getContext(){return {drawImage(){},getImageData(){return {data:new Uint8Array([pixel])};}};} };
  const c=new Cache(crypto.randomUUID());
  const p=new Pipeline({cache:c,ocr:{version:'t',recognize:async()=>{reads++;return {width:600,height:800,lines:[]};}},settings:{}});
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
  const p=new Pipeline({cache:c,ocr:{version:'t',recognize:async()=>{reads++;return {width:600,height:800,lines:[]};}},settings:{translationMode:'claude'}});
  for (const data of ['AA','AA','BB']) {
    p.download=async()=>data;
    await p.process({...page},new AbortController().signal);
  }
  assert.equal(reads,2);
  await c.close();
});
