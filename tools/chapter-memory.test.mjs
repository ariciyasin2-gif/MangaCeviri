import test from 'node:test';
import assert from 'node:assert/strict';
import '../translation-contract.js';
import '../chapter-memory.js';
import {indexedDB} from 'fake-indexeddb';
import '../content-store.js';
import {ClaudeClient,engineFor} from '../claude-client.js';

const {Cache,Corrections} = globalThis.MangaFlowStore;
const C = globalThis.MangaFlowTranslation;
const {scope,merge,ChapterMemory} = globalThis.MangaFlowMemory;
const chapter = suffix => scope('https://reader.example/comics/solo-leveling-ab39' + suffix);
const row = id => ({id, text:'Find it '+id, tr:'Onu bul '+id, engine:'claude'});
const request = {balloons:[{id:'new',text:'Give it to him!'}], previous:[{en:'Where is the key?',tr:'Anahtar nerede?'}]};
const model = 'claude-haiku-5-5';
test('Bölüm ve seri ayrılır, sayfa konumu bölüm değiştirmez',()=>{
  const a = chapter('/chapter/12?page=3#panel4'), b = chapter('/chapter/13');
  assert.equal(a.chapter,chapter('/chapter/12?utm_campaign=foo#page5').chapter);
  assert.equal(a.series,b.series);
  assert.equal(a.series,chapter('/chapter-12').series);
  assert.notEqual(a.chapter,b.chapter);
  assert.notEqual(a.series,scope('https://reader.example/comics/other/chapter/12').series);
  assert.notEqual(a.series,scope('https://other.example/comics/solo-leveling-ab39/chapter/12').series);
  assert.equal(scope('https://reader.example/').series,'');
  assert.notEqual(chapter('?chapter=1').chapter,chapter('?chapter=2').chapter);
  assert.equal(chapter('/chapter/1/page/4').chapter,chapter('/chapter/1/page/5').chapter);
  assert.notEqual(scope('https://reader.example/#/manga/a/chapter/1').chapter,scope('https://reader.example/#/manga/a/chapter/2').chapter);
});
test('Seriye özel karşılıklar öncelikli, genel sözlük yerinde kalır',()=>{
  const global = {Hunter:'Avcı',Jinwoo:'Jinwoo'};
  assert.deepEqual({...merge(global, {hunter:'Avcılar'})},{hunter:'Avcılar',Jinwoo:'Jinwoo'});
  assert.equal(global.Hunter,'Avcı');
});
test('Okuma sırası korunur, aynı balon, hatalı çeviri, OPUS ve gelecek sayfa dışarıda kalır',()=>{
  const m = new ChapterMemory(), pages = [{},{},{},{}];
  m.record(pages[3],[row(8)],m.epoch);
  m.record(pages[1],[row(2),row(3),{...row(4),issue:'hata'},{...row(5),engine:'opus'},{...row(6),tr:null}],m.epoch);
  m.record(pages[0],[row(1),row(2)],m.epoch);
  assert.deepEqual(m.collect(pages,pages[2],6).map(p=>p.tr),['Onu bul 1','Onu bul 2','Onu bul 3']);
  assert.deepEqual(m.collect(pages,pages[3],6),[]);
  assert.deepEqual(m.collect(pages,pages[0],6),[]);
  assert.deepEqual(m.collect(pages,pages[2],6,false,[3]).map(p=>p.tr),['Onu bul 1','Onu bul 2']);
});
test('Paralel işlem önceki görseli bekler, temizlikten sonraki eski sonuçlar atılır',async()=>{
  const m = new ChapterMemory(), pages=[{},{}], signal=new AbortController().signal;
  const job = m.begin(pages[0]);
  const pending = m.before(()=>pages,pages[1],6,[],signal,m.epoch);
  m.record(pages[0],[row(1)],job.epoch);
  job.finish();
  assert.equal((await pending)[0].tr,'Onu bul 1');
  m.clear();
  m.record(pages[0],[row(2)],job.epoch);
  assert.deepEqual(m.collect(pages,pages[1],6),[]);
});
test('Açık onay, 3/6/12 balon ve 1800 karakter sınırı',()=>{
  assert.deepEqual(C.memoryOptions({chapterMemory:'true',memoryDepth:100}),{chapterMemory:false,memoryDepth:6});
  for(const n of [3,6,12]) {
    const list=Array.from({length:15},(_,i)=>({en:String(i),tr:'metin'}));
    const context=C.dialogue(list,n);
    assert.equal(context.length,n);
    assert.equal(context.at(-1).en,'14');
  }
  assert.equal(C.dialogue(Array(12).fill({en:'a'.repeat(300),tr:'b'.repeat(300)})).length,3);
});
test('Bağlam SHA-256 anahtarını değiştirir, yerel önbellek etkilenmez',async()=>{
  const engine=engineFor(model);
  const other={...request,previous:[{en:'Book?',tr:'Kitap mı?'}]};
  const key=await C.storageIdentity(engine,request);
  assert.match(key,/^context:[\da-f]{64}$/);
  assert.notEqual(key,await C.storageIdentity(engine,other));
  assert.equal(await C.storageIdentity(C.OPUS,request),await C.storageIdentity(C.OPUS,other));
});
test('Claude geçmişi hedeflerden ayırır ve eski balonun çıktı olarak eklenmesini reddeder',async()=>{
  let sent, extra=false;
  const client=new ClaudeClient(async(_,opts)=>{
    sent=JSON.parse(opts.body);
    const translations=[{id:'new',text:'Anahtarı ona ver!'}];
    if(extra)translations.push({id:'old',text:'Anahtar nerede?'});
    return Response.json({content:[{type:'text',text:JSON.stringify({translations})}]});
  });
  await client.translate('fixture',model,request);
  const payload=()=>JSON.parse(sent.messages[0].content[0].text);
  assert.deepEqual(payload().previous_dialogue,request.previous);
  assert.deepEqual(payload().balloons.map(b=>b.id),['new']);
  await client.translate('fixture',model,{balloons:request.balloons});
  assert.equal(payload().previous_dialogue,undefined);
  extra=true;
  await assert.rejects(()=>client.translate('fixture',model,request),/kimlik/);
});
test('Elle düzeltilen balon bölüm hafızasına ve Claude bağlamına girmez',()=>{
  const m = new ChapterMemory(), pages = [{},{}];
  m.record(pages[0],[row(1),{...row(2),tr:'Kullanıcının yazdığı metin',edited:true},row(3)],m.epoch);
  const pairs = m.collect(pages,pages[1],6);
  assert.deepEqual(pairs.map(p=>p.tr),['Onu bul 1','Onu bul 3']);
  assert.ok(!pairs.some(p=>p.tr.includes('Kullanıcının')));
});

test('Adres değişmeden eklenen yeni bölüm görseli yeni bölüme geçer, yukarıda kalan ve gizli eski görsel geçmez',()=>{
  const {joinsNewChapter}=globalThis.MangaFlowMemory;
  const rect=(top,height=800,width=700)=>({top,bottom:top+height,height,width});
  assert.equal(joinsNewChapter(rect(100),false),true,'görünür alandaki görsel');
  assert.equal(joinsNewChapter(rect(3000),false),true,'aşağıda önceden eklenmiş sonraki bölüm');
  assert.equal(joinsNewChapter(rect(-2000),false),false,'yukarıda kalmış önceki bölüm');
  assert.equal(joinsNewChapter(rect(100,0,0),false),false,'gizlenmiş önceki bölüm');
  assert.equal(joinsNewChapter(rect(100),true),false,'çevrilmiş görsel yeniden damgalanmaz');
  assert.equal(joinsNewChapter(null,false),false);
});
test('Okuma yönü balon sırasını değiştirse de düzeltme doğru balonda kalır, eski kayıtlar okunur',async()=>{
  const db={}, storage={get:async keys=>Object.fromEntries(keys.filter(k=>k in db).map(k=>[k,db[k]])),set:async rows=>Object.assign(db,rows)};
  const c=new Corrections(storage,'site');
  const left={text:'What?',box:{x:.1,y:.1,w:.2,h:.1}}, right={text:'What?',box:{x:.7,y:.1,w:.2,h:.1}}, other={text:'Go!',box:{x:.1,y:.5,w:.2,h:.1}};
  const ltr=[{...left,id:'img-0'},{...right,id:'img-1'},{...other,id:'img-2'}];
  // Görsel yeniden okununca sağdan sola sırada numaralar yer değiştirir.
  const rtl=[{...right,id:'img-0'},{...left,id:'img-1'},{...other,id:'img-2'}];
  await c.write(ltr[0],'Soldaki');
  assert.deepEqual([...(await c.load(ltr))],[['img-0','Soldaki']]);
  assert.deepEqual([...(await c.load(rtl))],[['img-1','Soldaki']]);
  await c.write(rtl[0],'Sağdaki');
  assert.deepEqual([...(await c.load(ltr))],[['img-0','Soldaki'],['img-1','Sağdaki']]);
  db['mangaflow.edits.site.img-2']={text:'Go!',value:'Eski sürüm kaydı'};
  assert.equal((await c.load(ltr)).get('img-2'),'Eski sürüm kaydı');
  await c.write(ltr[2],'Yeni');
  assert.equal((await c.load(ltr)).get('img-2'),'Yeni');
  // OCR güncellenince kutu biraz kayar; düzeltme kaybolmaz.
  const moved={...ltr[2],box:{x:.104,y:.507,w:.196,h:.098}};
  assert.equal((await c.load([moved])).get('img-2'),'Yeni');
});
test('Yazı tipi ayarı değişince eşleştirilmiş OCR kaydı silinmez',async()=>{
  const cache=new Cache(crypto.randomUUID(),indexedDB);
  await cache.put('ocr','a',['auto'],'v1');
  assert.deepEqual(await cache.get('ocr','a','v1-fixed'),['auto']);
  assert.deepEqual(await cache.get('ocr','a','v1'),['auto']);
  // Sabit yazı tipiyle okunan kayıtta eşleştirme yoktur; otomatik seçim için yeniden okunur.
  await cache.put('ocr','b',['fixed'],'v1-fixed');
  assert.equal(await cache.get('ocr','b','v1'),undefined);
  assert.equal(await cache.get('ocr','a','v2-fixed'),undefined);
  await cache.close();
});
