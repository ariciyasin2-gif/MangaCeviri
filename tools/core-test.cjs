const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),{indexedDB}=require('fake-indexeddb');
const code=fs.readFileSync(__dirname+'/../content.js','utf8').replace('  start();','  globalThis.testApi={TaskQueue,Cache,groupLines,joinLines,looksLikeText,dedupeBubbles,sortReadingOrder,Pipeline};');const ctx={console,indexedDB,AbortController,DOMException,setTimeout,clearTimeout,TextEncoder,crypto,performance};vm.runInNewContext(fs.readFileSync(__dirname+'/../translation-contract.js','utf8'),ctx);vm.runInNewContext(fs.readFileSync(__dirname+'/../overlay-renderer.js','utf8'),ctx);vm.runInNewContext(fs.readFileSync(__dirname+'/../content-store.js','utf8'),ctx);vm.runInNewContext(code,ctx);const {TaskQueue,Cache,groupLines,joinLines,looksLikeText,dedupeBubbles,sortReadingOrder,Pipeline}=ctx.testApi;const results=[];const test=async(name,fn)=>{await fn();results.push({name,status:'geçti'});console.log('PASS',name);};
(async()=>{await test('Kuyruk aynı anahtarı birleştirir ve en fazla 8 görev tutar',async()=>{const q=new TaskQueue(1);let count=0,release;const p=q.enqueue('a',0,()=>new Promise(r=>release=r));assert.equal(q.enqueue('a',0,()=>count++),p);for(let i=0;i<20;i++)q.enqueue('x'+i,1,()=>count++);assert.equal(q.tasks.size,8);await Promise.resolve();release();await p;await new Promise(r=>setTimeout(r,10));assert.equal(count,7);});
await test('Çalışan ve bekleyen iş iptali',async()=>{const q=new TaskQueue(1);let signal,release;const a=q.enqueue('a',0,s=>{signal=s;return new Promise(r=>release=r);});const b=q.enqueue('b',1,()=>assert.fail('İptal edilen iş başladı'));await Promise.resolve();q.cancelAll({includeRunning:true});assert.equal(signal.aborted,true);release();assert.equal(await a,'cancelled');assert.equal(await b,'cancelled');});
await test('IndexedDB sürüm geçersizleştirme ve temizleme',async()=>{const c=new Cache('test-'+Date.now());await c.put('ocr','a',[{text:'REAL'}],'1');assert.equal((await c.get('ocr','a','1'))[0].text,'REAL');assert.equal(await c.get('ocr','a','2'),undefined);await c.put('tr','b','Merhaba','1');await c.clear();assert.equal(await c.get('tr','b','1'),undefined);await c.close();});
await test('Ön çeviri ve ana motor görüntüyü bir kez indirir ve okur', async () => {
  let downloads = 0, reads = 0;
  ctx.fetch = async () => { throw Error('CDN'); };
  ctx.chrome = {runtime: {sendMessage: async () => {
    downloads++;
    return {ok: true, result: 'data:image/png;base64,AAAA'};
  }}};
  const cache = new Cache('prepared-' + Date.now()), prepared = new WeakMap();
  const img = {src: 'https://example.test/shared.png', naturalWidth: 800, naturalHeight: 800};
  const ocr = {version: 'test', recognize: async data => {
    reads++;
    assert.equal(data, 'data:image/png;base64,AAAA');
    return {width: 800, height: 800, lines: [
      {text:'HELLO THERE!', confidence:90, box:{x:22,y:30,w:210,h:35}}
    ]};
  }};
  for (const id of ['chrome', 'ollama']) {
    const engine = {id, model:id, version:'v1'};
    const translator = {describe: async () => ({engine, warnings: []}),
      translate: async () => ({engine, translations:['Merhaba!']})};
    const pipeline = new Pipeline({cache, prepared, ocr, translator, settings:{translationMode:id, glossary:{}}});
    const result = await pipeline.process(img, new AbortController().signal);
    assert.equal(result[0].engine, id);
  }
  assert.equal(downloads, 1);
  assert.equal(reads, 1);
  assert.ok(!JSON.stringify(prepared.get(img)).includes('base64'));
  await cache.close();
});
await test('Başka köken görseli bayt özetiyle tanınır: aynı bayt OCR\'ı ve kimliği korur, aynı adres ve boyutta değişen bayt yeniden okunur', async () => {
  let downloads = 0, reads = 0, translations = 0, payload = 'data:image/png;base64,BBBB';
  ctx.fetch = async () => { throw Error('CDN'); };
  ctx.chrome = {runtime: {sendMessage: async () => { downloads++; return {ok: true, result: payload}; }}};
  const cache = new Cache('bytes-' + Date.now());
  const ocr = {version: 'test', recognize: async data => { reads++; return {width: 800, height: 800, lines: [
    {text: data.endsWith('BBBB') ? 'HELLO THERE!' : 'GOOD BYE NOW!', confidence:90, box:{x:22,y:30,w:210,h:35}}]}; }};
  const engine = {id:'opus', model:'opus', version:'v1'};
  const translator = {describe: async () => ({engine, warnings: []}), translate: async r => { translations++; return {engine, translations:r.balloons.map(()=>'Merhaba!')}; }};
  const run = img => new Pipeline({cache, ocr, translator, settings:{translationMode:'opus', glossary:{}}}).process(img, new AbortController().signal);
  const img = {src: 'https://cdn.example.test/ch1/001.webp', naturalWidth: 800, naturalHeight: 800};
  const first = await run(img);
  assert.equal(first[0].tr, 'Merhaba!');
  assert.equal(downloads, 1, 'Tek işlemde görsel birden çok kez indirildi.');
  // Aynı bayt: OCR ve çeviri önbellekten, kimlik değişmez (ücretli çeviri geçersizleşmez).
  const again = await run({...img});
  assert.equal(reads, 1);
  assert.equal(translations, 1);
  assert.equal(again[0].id, first[0].id);
  assert.equal(downloads, 2, 'Bayt kimliği için her işlemde tek indirme yapılır.');
  // Aynı adres ve boyut, değişen bayt: eski OCR kullanılmaz.
  payload = 'data:image/png;base64,CCCC';
  const changed = await run({...img});
  assert.equal(reads, 2, 'Baytı değişen görsel eski OCR sonucunu aldı.');
  assert.equal(changed[0].text, 'GOOD BYE NOW!');
  assert.notEqual(changed[0].id, first[0].id);
  // Eski içerik geri gelince önceki OCR ve çeviri yeniden kullanılır.
  payload = 'data:image/png;base64,BBBB';
  const before = translations;
  const back = await run({...img});
  assert.equal(reads, 2);
  assert.equal(translations, before);
  assert.equal(back[0].id, first[0].id);
  await cache.close();
});
const ocrKey = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))), b => b.toString(16).padStart(2, '0')).join('');
const isNoText = e => e.name === 'PermanentError' && e.code === 'no-text' && e.manualRetry === true && /okunabilir yazı bulunamadı/.test(e.message);
await test('Kullanılabilir OCR grubu yoksa kalıcı hata: tamamlandı sayılmaz, önbelleğe yazılmaz, çeviri gönderilmez; elle yeniden deneme OCR\'ı yeniler', async () => {
  const data = 'data:image/png;base64,EEEE';
  let reads = 0, translations = 0, lines = [{text:'|=~ /', confidence:40, box:{x:10,y:10,w:60,h:24}}];
  ctx.fetch = async () => { throw Error('CDN'); };
  ctx.chrome = {runtime: {sendMessage: async () => ({ok: true, result: data})}};
  const cache = new Cache('notext-' + Date.now()), prepared = new WeakMap();
  const engine = {id:'opus', model:'opus', version:'v1'};
  const translator = {describe: async () => ({engine, warnings: []}), translate: async r => { translations++; return {engine, translations:r.balloons.map(()=>'Merhaba!')}; }};
  const pipeline = new Pipeline({cache, prepared, ocr:{version:'test', recognize: async () => { reads++; return {width:800, height:800, lines}; }}, translator, settings:{translationMode:'opus', glossary:{}}});
  const img = {src: 'https://cdn.example.test/blank.webp', naturalWidth: 800, naturalHeight: 800};
  await assert.rejects(pipeline.process(img, new AbortController().signal), isNoText);
  lines = [];
  await assert.rejects(pipeline.process(img, new AbortController().signal), isNoText);
  assert.equal(reads, 2);
  assert.equal(translations, 0, 'Metinsiz görsel için ücretli çeviri istendi.');
  assert.equal(prepared.get(img), undefined, 'Boş sonuç hazır sonuç olarak saklandı.');
  assert.equal(await cache.get('ocr', await ocrKey(data), 'test-appearance3-rows1'), undefined, 'Boş OCR sonucu önbelleğe yazıldı.');
  // Elle yeniden deneme: OCR yeniden çalışır ve bu kez metin bulunursa normal akış sürer.
  lines = [{text:'HELLO THERE!', confidence:90, box:{x:22,y:30,w:210,h:35}}];
  const result = await pipeline.process(img, new AbortController().signal);
  assert.equal(reads, 3);
  assert.equal(result[0].tr, 'Merhaba!');
  await cache.close();
});
await test('Eski önbellekteki boş OCR dizisi ve boş hazır sonuç başarı sayılmaz, görsel bir kez yeniden okunur', async () => {
  const data = 'data:image/png;base64,FFFF';
  let reads = 0;
  ctx.fetch = async () => { throw Error('CDN'); };
  ctx.chrome = {runtime: {sendMessage: async () => ({ok: true, result: data})}};
  const cache = new Cache('legacy-empty-' + Date.now());
  const img = {src: 'https://cdn.example.test/legacy.webp', naturalWidth: 800, naturalHeight: 800};
  const prepared = new WeakMap([[img, []]]);
  await cache.put('ocr', await ocrKey(data), [], 'test-appearance3-rows1');
  const engine = {id:'opus', model:'opus', version:'v1'};
  const translator = {describe: async () => ({engine, warnings: []}), translate: async r => ({engine, translations:r.balloons.map(()=>'Merhaba!')})};
  const pipeline = new Pipeline({cache, prepared, ocr:{version:'test', recognize: async () => { reads++; return {width:800, height:800, lines:[
    {text:'HELLO THERE!', confidence:90, box:{x:22,y:30,w:210,h:35}}]}; }}, translator, settings:{translationMode:'opus', glossary:{}}});
  const result = await pipeline.process(img, new AbortController().signal);
  assert.equal(reads, 1);
  assert.equal(result[0].tr, 'Merhaba!');
  assert.equal(prepared.get(img).length, 1);
  assert.equal((await cache.get('ocr', await ocrKey(data), 'test-appearance3-rows1')).length, 1);
  await pipeline.process({...img}, new AbortController().signal);
  assert.equal(reads, 1, 'Yenilenen OCR sonucu yeniden kullanılmadı.');
  await cache.close();
});
await test('Yalnız imza/site adresi içeren görsel metinsiz sayılmaz: başarıyla döner, çeviri gönderilmez', async () => {
  let reads = 0, translations = 0;
  ctx.fetch = async () => { throw Error('CDN'); };
  ctx.chrome = {runtime: {sendMessage: async () => ({ok: true, result: 'data:image/png;base64,GGGG'})}};
  const cache = new Cache('credit-only-' + Date.now());
  const engine = {id:'opus', model:'opus', version:'v1'};
  const translator = {describe: async () => ({engine, warnings: []}), translate: async r => { translations++; return {engine, translations:r.balloons.map(()=>'x')}; }};
  const pipeline = new Pipeline({cache, ocr:{version:'test', recognize: async () => { reads++; return {width:800, height:800, lines:[
    {text:'PR leafsky', confidence:95, box:{x:500,y:700,w:120,h:24}},
    {text:'Asura.gg/discord Asurascans.com', confidence:95, box:{x:100,y:760,w:300,h:24}}]}; }}, translator, settings:{translationMode:'opus', glossary:{}}});
  const img = {src: 'https://cdn.example.test/credits-only.webp', naturalWidth: 800, naturalHeight: 800};
  const result = await pipeline.process(img, new AbortController().signal);
  assert.ok(result.length > 0 && result.every(b => b.credit && b.tr === null));
  await pipeline.process({...img}, new AbortController().signal);
  assert.equal(reads, 1);
  assert.equal(translations, 0);
  await cache.close();
});
await test('OCR ve çeviri önbelleği dönüşümlü yazıldığında ikisi de budanır', async () => {
  const limits = {maxEntries: 4, maxBytes: 8192};
  const cache = new Cache('prune-' + Date.now(), indexedDB, {ocr: limits, tr: limits});
  for (let i = 0; i < 50; i++) {
    await cache.put('ocr', String(i), [i], '1');
    await cache.put('tr', String(i), [i], '1');
  }
  const stats = await cache.stats();
  assert.equal(stats.ocr.entries, 4);
  assert.equal(stats.tr.entries, 4);
  await cache.close();
});
await test('Parça örtüşmesi aynı metni iki kez üretmez',()=>{const l={text:'HELLO!',confidence:96,box:{x:20,y:1700,w:120,h:40}};assert.equal(dedupeBubbles([l,JSON.parse(JSON.stringify(l))]).length,1);});
await test('Yakın iki sütun ayrı kalır, RTL sırası çalışır',()=>{const ls=[{text:'LEFT',confidence:90,box:{x:10,y:10,w:100,h:30}},{text:'RIGHT',confidence:90,box:{x:220,y:10,w:100,h:30}}];const b=groupLines(ls);assert.equal(b.length,2);assert.equal(sortReadingOrder(b,true)[0].text,'RIGHT');});
await test('Satır sonu tiresi birleştirilir, kekeleme ve çizim gürültüsü korunur/elenir',()=>{assert.equal(joinLines(['FROM THE TRAIN-','ING.']),'FROM THE TRAINING.');assert.equal(joinLines(['I-','I DON\'T KNOW']),'I- I DON\'T KNOW');assert.equal(looksLikeText('|=~ /'),false);assert.equal(looksLikeText('WAIT...'),true);assert.equal(groupLines([{text:'HEY THERE',confidence:90,box:{x:100,y:10,w:120,h:30}},{text:'|/= ~',confidence:90,box:{x:100,y:45,w:60,h:30}}])[0].text,'HEY THERE');});
await test('Tek satırlık düşük güvenli çizim gürültüsü balon sayılmaz, kısa gerçek balon kalır',()=>{const b=groupLines([{text:'NNN',confidence:64,box:{x:10,y:10,w:60,h:24}},{text:'CaN A |',confidence:47,box:{x:300,y:300,w:90,h:180}},{text:'WHAT?!',confidence:93,box:{x:500,y:600,w:90,h:26}},{text:'COME WITH ME',confidence:62,box:{x:100,y:900,w:180,h:26}}]);assert.equal(b.map(x=>x.text).join('|'),'WHAT?!|COME WITH ME');});
await test('Hat, tireli BÜYÜK HARF balonu ve sözlük adını çeviriye cümle düzeninde verir',async()=>{ctx.fetch=async()=>{throw Error('ağ yok');};ctx.chrome={runtime:{sendMessage:async()=>({ok:true,result:'data:image/png;base64,AAAA'})}};
const lines=[{text:'OF COURSE | DID.',confidence:90,box:{x:300,y:100,w:200,h:30}},{text:'WE PROMIS-',confidence:90,box:{x:310,y:140,w:180,h:30}},{text:'ED, REMEMBER?',confidence:90,box:{x:300,y:180,w:200,h:30}},{text:'STAY BEHIND ME, JINWOO!',confidence:90,box:{x:100,y:600,w:300,h:30}}];
let sent;const engine={id:'opus',model:'test',version:'test'},cache=new Cache('pipeline-'+Date.now());
const pipeline=new Pipeline({ocr:{version:'test',recognize:async()=>({width:800,height:800,lines})},translator:{describe:async()=>({engine,warnings:[]}),translate:async request=>{sent=request;return {translations:['Tabii ki yaptım. Söz vermiştik, hatırladın mı?','Arkamda kal, Jinwoo!'],engine,warnings:[],metrics:{}};}},cache,settings:{glossary:{Jinwoo:'Jinwoo'}}});
const result=await pipeline.process({src:'https://example.test/page.png',naturalWidth:800,naturalHeight:800},new AbortController().signal);
assert.deepEqual([...sent.balloons.map(b=>b.text)],['Of course I did. We promised, remember?','Stay behind me, Jinwoo!']);assert.equal(result.length,2);assert.equal(result[0].text,'OF COURSE | DID. WE PROMISED, REMEMBER?');await cache.close();});
await test('İmza ve site adresi balonu çevirmene gitmez, sayfayı eksik saydırmaz',async()=>{ctx.fetch=async()=>{throw Error('ağ yok');};ctx.chrome={runtime:{sendMessage:async()=>({ok:true,result:'data:image/png;base64,AAAA'})}};
const lines=[{text:'WHERE ARE YOU GOING?',confidence:95,box:{x:100,y:100,w:220,h:30}},{text:'PR leafsky',confidence:95,box:{x:500,y:700,w:120,h:24}},{text:'Asura.gg/discord Asurascans.com',confidence:95,box:{x:100,y:760,w:300,h:24}}];
const engine={id:'opus',model:'test',version:'test'},cache=new Cache('credits-'+Date.now()),sent=[];
const pipeline=new Pipeline({ocr:{version:'test',recognize:async()=>({width:800,height:800,lines})},translator:{describe:async()=>({engine,warnings:[]}),translate:async r=>{sent.push(...r.balloons.map(b=>b.text));return {translations:r.balloons.map(()=>'Nereye gidiyorsun?'),engine,warnings:[],metrics:{}};}},cache,settings:{glossary:{}}});
const result=await pipeline.process({src:'https://example.test/credits.png',naturalWidth:800,naturalHeight:800},new AbortController().signal);
assert.deepEqual(sent,['Where are you going?']);assert.equal(result.length,3);
assert.equal(JSON.stringify(result.filter(b=>b.credit).map(b=>[b.text,b.tr])),JSON.stringify([['PR leafsky',null],['Asura.gg/discord Asurascans.com',null]]));
assert.equal(result.some(b=>!b.credit&&!b.tr?.trim()),false);await cache.close();});
await test('Aşamalı çeviri: ilk 2 balon önce gösterilir, kısmi sonuç tam önbelleğe girmez',async()=>{ctx.fetch=async()=>{throw Error('ağ yok');};ctx.chrome={runtime:{sendMessage:async()=>({ok:true,result:'data:image/png;base64,AAAA'})}};
const texts=['HELLO THERE.','WHO ARE YOU?','I AM A HUNTER.','GO AWAY NOW.','NEVER EVER.','FINE THEN.','GOOD BYE.'];
const lines=texts.map((t,i)=>({text:t,confidence:95,box:{x:100,y:20+i*110,w:200,h:30}}));
const engine={id:'opus',model:'test',version:'test'},cache=new Cache('progressive-'+Date.now()),calls=[];let fail=false;
let warmups=0;
const translator={describe:async()=>({engine,warnings:[]}),translate:async request=>{calls.push(request);if(fail&&calls.length===2)throw Error('ağ koptu');return {translations:request.balloons.map(b=>'TR örnek çeviri'),engine,warnings:[],metrics:{}};}};
const pipeline=new Pipeline({ocr:{version:'test',recognize:async()=>({width:800,height:800,lines})},translator,cache,warmup:()=>warmups++,settings:{glossary:{}}});
const img={src:'https://example.test/long.png',naturalWidth:800,naturalHeight:800};
// 1) Ara parçada hata: ilk parça gösterilir, tam yanıt önbelleğe girmez.
fail=true;const partials0=[];await assert.rejects(pipeline.process(img,new AbortController().signal,r=>partials0.push(r)));
assert.equal(partials0.length,1);assert.deepEqual([...partials0[0].map(b=>!!b.tr)],[true,true,false,false,false,false,false]);
// 2) Yeniden deneme: ilk parça kendi kimliğiyle önbellekten gelir, kalanlar (en fazla 6) birlikte çevrilir.
fail=false;calls.length=0;const partials=[];const result=await pipeline.process(img,new AbortController().signal,r=>partials.push(r.filter(b=>b.tr).length));
assert.deepEqual(calls.map(c=>c.balloons.length),[5]);assert.deepEqual(partials,[2]);
assert.equal(calls[0].balloons[0].text,'I am a hunter.');
assert.equal(result.length,7);assert.ok(result.every(b=>b.tr.startsWith('TR ')));
// 3) Tam yanıt önbellekte: çeviri çağrısı ve kısmi geri çağırma yok.
calls.length=0;const again=[];await pipeline.process(img,new AbortController().signal,r=>again.push(r));assert.equal(calls.length,0);assert.equal(again.length,0);assert.equal(warmups,1);
// 4) İptal: ilk parça sonrası iptal edilen iş kalan parçaları çevirmez.
const cache2=new Cache('progressive-cancel-'+Date.now()),ac=new AbortController();calls.length=0;
const p2=new Pipeline({ocr:{version:'test',recognize:async()=>({width:800,height:800,lines})},translator,cache:cache2,settings:{glossary:{}}});
await assert.rejects(p2.process(img,ac.signal,()=>ac.abort()),e=>e.name==='AbortError');assert.equal(calls.length,1);
// 5) Henüz görünmeyen görsel ara gösterim olmadan 6'lık gruplarla, TranslateGemma ise küçük parçalarla çevrilir.
const sizes=async(id,visible)=>{const c=new Cache('plan-'+id+visible+Date.now()),e={id,model:'test',version:'test'},n=[];await new Pipeline({ocr:{version:'test',recognize:async()=>({width:800,height:800,lines})},translator:{describe:async()=>({engine:e,warnings:[]}),translate:async r=>{n.push(r.balloons.length);return {translations:r.balloons.map(b=>'TR örnek çeviri'),engine:e,warnings:[],metrics:{}};}},cache:c,settings:{glossary:{}}}).process(img,new AbortController().signal,()=>{},()=>visible);await c.close();return n.join();};
assert.equal(await sizes('opus',false),'6,1');assert.equal(await sizes('opus',true),'2,5');assert.equal(await sizes('ollama',false),'2,4,1');
await cache.close();await cache2.close();});
await test('Arka plan parlaklığı: açık balonda beyaz zemin + siyah yazı, koyu kutuda koyu zemin + beyaz yazı',()=>{const {balloonColors}=ctx.MangaFlowOverlay;
const make=(bg,fg,n=400,textShare=0.25)=>{const a=new Uint8ClampedArray(n*4);for(let i=0;i<n;i++){const c=i%Math.round(1/textShare)===0?fg:bg;a.set([...c,255],i*4);}return a;};
const light=balloonColors(make([250,250,250],[0,0,0]));assert.equal(light.fg,'#111111');assert.equal(light.bg,'#fafafa');assert.equal(light.dark,false);
const dark=balloonColors(make([20,24,48],[255,255,255]));assert.equal(dark.fg,'#ffffff');assert.equal(dark.bg,'#141830');assert.equal(dark.dark,true);
const yellow=balloonColors(make([250,230,120],[0,0,0]));assert.equal(yellow.fg,'#111111');
assert.equal(balloonColors(new Uint8ClampedArray(0)),null);});
fs.writeFileSync(__dirname+'/core-results.json',JSON.stringify(results,null,2));})().catch(e=>{console.error(e);process.exitCode=1;});
