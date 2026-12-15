// Chrome yerleşik çeviri (Translator API) için sahte Translator global'i ile birim testleri.
const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert/strict');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const TR={'Jinwoo, stay behind me! We have 3 minutes.':'Jinwoo, arkamda kal! 3 dakikamız var.','Hey, are you okay? You look pale.':'Hey, iyi misin? Solgun görünüyorsun.','Where is Suho?':'Suho nerede?','Suho':'Suho','Where is':'Nerede',', stay behind me!':', arkamda kal!'};
// state: availability yanıtı; dropNames: bütün balonda adı düşür (terim koruma yolunu sınar); addNumber: doğrulamayı bozan çıktı.
function mockTranslator(state,{dropNames=false,addNumber=false}={}){const calls={create:0,translate:[],destroy:0};return {calls,api:{
  async availability(o){assert.equal(o.sourceLanguage,'en');assert.equal(o.targetLanguage,'tr');return state;},
  async create(o){calls.create++;if(state!=='available')throw new DOMException('Requires a user gesture when availability is "downloading" or "downloadable".','NotAllowedError');assert.equal(o.targetLanguage,'tr');
    return {async translate(text){calls.translate.push(text);if(addNumber)return 'Bekle 99 saniye.';if(dropNames&&text.includes('Suho')&&text!=='Suho')return text.replace(/Suho/g,'').replace('Where is ?','Nerede?').trim();if(TR[text])return TR[text];return 'TR('+text+')';},destroy(){calls.destroy++;}};}}};}
function load({translator,remoteState='unavailable',ua='Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36'}){
  const sent=[];const OPUS_RESULT=req=>({translations:req.balloons.map(b=>'opus çevirisi '+b.id),engine:null,warnings:[],metrics:{elapsedMs:1}});
  const ctx={URL,console,AbortController,DOMException,setTimeout,clearTimeout,TextEncoder,crypto,performance,navigator:{userAgent:ua},location:{pathname:'/manga'},indexedDB:{}};
  ctx.chrome={runtime:{id:'test',async sendMessage(m){sent.push(m);
    if(m.type==='chromeTranslator')return m.op==='availability'?{ok:true,result:remoteState}:{ok:true,result:{translations:m.request.balloons.map(b=>'uzak:'+b.text),engine:ctx.MangaFlowChrome.engineInfo(),warnings:[],metrics:{}}};
    if(m.type!=='engine')return {ok:false,error:'beklenmeyen'};
    assert.notEqual(m.options?.translationMode,'chrome','Offscreen motoruna chrome modu gönderilmemeli');
    if(m.op==='describe')return {ok:true,result:{engine:ctx.MangaFlowTranslation.OPUS,warnings:[]}};
    if(m.op==='warmup')return {ok:true,result:'opus'};
    if(m.op==='translate'){const r=OPUS_RESULT(m.request);r.engine=ctx.MangaFlowTranslation.OPUS;return {ok:true,result:r};}
    return {ok:true,result:null};}}};
  if(translator)ctx.Translator=translator;
  vm.createContext(ctx);for(const f of ['translation-contract.js','chrome-translator.js','overlay-renderer.js'])vm.runInContext(read(f),ctx);
  vm.runInContext(read('content.js').replace('  start();','  globalThis.testApi={RealTranslator,Pipeline,engineOptions};'),ctx);
  return {ctx,sent,C:ctx.MangaFlowTranslation,api:ctx.testApi};}
const settings={translationMode:'chrome',ollamaEnabled:false,ollamaEndpoint:'http://127.0.0.1:11434',allowOpusFallback:false,glossary:{}};
const request={balloons:[{id:'a',text:'Jinwoo, stay behind me! We have 3 minutes.'},{id:'b',text:'Hey, are you okay? You look pale.'}],glossary:{Jinwoo:'Jinwoo'}};
const tests=[];async function test(name,fn){await fn();tests.push({name,status:'geçti'});console.log('PASS',name);}
(async()=>{
await test('Mod doğrulaması katı kalır; chrome geçerli, bilinmeyen değer OPUS olur',()=>{const {C,api}=load({});assert.equal(C.options({translationMode:'chrome'}).translationMode,'chrome');assert.equal(C.options({translationMode:'google'}).translationMode,'opus');assert.equal(C.options({}).translationMode,'opus');assert.equal(api.engineOptions({translationMode:'chrome'}).translationMode,'opus');assert.equal(api.engineOptions({translationMode:'ollama'}).translationMode,'ollama');});
await test('API hazırsa Chrome ile balon balon çevrilir, OPUS ön yüklemesi başlamaz',async()=>{const m=mockTranslator('available');const {sent,api,C}=load({translator:m.api});const t=new api.RealTranslator(settings);
  const d=await t.describe(new AbortController().signal);assert.equal(d.engine.id,'chrome');assert.deepEqual([...d.warnings],[]);assert.equal(d.engine.version,'chrome-translator-v1-chrome140');
  const r=await t.translate(C.normalizeRequest(request),new AbortController().signal,d.engine);assert.deepEqual([...r.translations],['Jinwoo, arkamda kal! 3 dakikamız var.','Hey, iyi misin? Solgun görünüyorsun.']);assert.equal(r.engine.id,'chrome');assert.deepEqual(m.calls.translate,request.balloons.map(b=>b.text));
  assert.equal(await t.warmup(),'chrome');assert.equal(m.calls.create,1,'Çevirmen bir kez oluşturulup yeniden kullanılır');assert.equal(sent.filter(x=>x.type==='engine').length,0,'Offscreen OPUS motoruna (describe/translate/warmup) hiç gidilmez');});
await test('Ad/sözlük terimi korunmazsa terimin çevresi ayrı çevrilir; doğrulama yine uygulanır',async()=>{const m=mockTranslator('available',{dropNames:true});const {api,C}=load({translator:m.api});const t=new api.RealTranslator(settings);const d=await t.describe();
  const r=await t.translate(C.normalizeRequest({balloons:[{id:'x',text:'Where is Suho?'}],glossary:{Suho:'Suho'}}),new AbortController().signal,d.engine);assert.equal(r.engine.id,'chrome');assert.ok(r.translations[0].includes('Suho'),r.translations[0]);});
await test('Şüpheli sayı balonu düşürmez; Chrome hata verirse OPUS-MT uyarıyla kullanılır',async()=>{const m=mockTranslator('available',{addNumber:true});const {api,C}=load({translator:m.api});const t=new api.RealTranslator(settings);const d=await t.describe();
  const r=await t.translate(C.normalizeRequest(request),new AbortController().signal,d.engine);assert.equal(r.engine.id,'chrome');assert.equal(r.translations.length,2);
  const broken={availability:async()=>'available',create:async()=>({translate:async()=>{throw Error('çevirmen kapandı');}})},x=load({translator:broken}),u=new x.api.RealTranslator(settings),e=await u.describe();
  const s=await u.translate(x.C.normalizeRequest(request),new AbortController().signal,e.engine);assert.equal(s.engine.id,'opus');assert.ok(s.warnings.some(w=>w.includes('Chrome yerleşik çeviri bu görselde başarısız')));});
await test('API yoksa veya kullanılamıyorsa otomatik OPUS-MT ve durum uyarısı',async()=>{for(const [translator,remote,expected] of [[undefined,'unsupported','Chrome yerleşik çeviri bu tarayıcıda yok; OPUS-MT kullanıldı.'],[mockTranslator('unavailable').api,'unavailable','bu cihazda İngilizce→Türkçe için kullanılamıyor']]){
  const {sent,api,C}=load({translator,remoteState:remote});const t=new api.RealTranslator(settings);const d=await t.describe(new AbortController().signal);assert.equal(d.engine.id,'opus');assert.ok(d.warnings[0].includes(expected),d.warnings[0]);
  const r=await t.translate(C.normalizeRequest(request),new AbortController().signal,d.engine);assert.equal(r.engine.id,'opus');assert.equal(await t.warmup(),'opus');assert.ok(sent.some(x=>x.op==='warmup'&&x.options.translationMode==='opus'),'OPUS ön yüklemesi yalnızca geri dönüşte');}});
await test('Dil paketi indirilmemişse etkinleştirmesiz oluşturma denenmez, açılır pencere düğmesi istenir',async()=>{const m=mockTranslator('downloadable');const {api}=load({translator:m.api,remoteState:'downloadable'});const t=new api.RealTranslator(settings);const d=await t.describe();
  assert.equal(d.engine.id,'opus');assert.match(d.warnings[0],/“Chrome çevirisini hazırla” düğmesine tıklayın/);assert.equal(m.calls.create,0);await t.warmup();assert.equal(m.calls.create,0);
  const downloading=load({translator:mockTranslator('downloading').api,remoteState:'downloading'});assert.match((await new downloading.api.RealTranslator(settings).describe()).warnings[0],/indiriliyor/);});
await test('Sitenin kökeninde indirilmemiş görünürse eklenti kökenindeki offscreen belgesi kullanılır',async()=>{const m=mockTranslator('downloadable');const {sent,api,C}=load({translator:m.api,remoteState:'available'});const t=new api.RealTranslator(settings);const d=await t.describe();assert.equal(d.engine.id,'chrome');
  const r=await t.translate(C.normalizeRequest(request),new AbortController().signal,d.engine);assert.equal(r.translations[0],'uzak:'+request.balloons[0].text);assert.ok(sent.some(x=>x.type==='chromeTranslator'&&x.op==='translate'));assert.equal(m.calls.create,0);});
await test('Açılır pencere hazırlığı izleyiciyle oluşturur ve deneme çevirisi döndürür',async()=>{const {ctx}=load({});let progress=null;const calls={};ctx.Translator={availability:async()=>'downloadable',create:async o=>{calls.monitor=typeof o.monitor;o.monitor({addEventListener:(n,f)=>{if(n==='downloadprogress')f({loaded:0.5});}});return {translate:async()=>'Merhaba dostum!'};}};
  const out=await new ctx.MangaFlowChrome.ChromeBuiltinTranslator(ctx).prepare(p=>progress=p);assert.equal(out,'Merhaba dostum!');assert.equal(calls.monitor,'function');assert.equal(progress,0.5);});
await test('Önbellek kimliği Chrome ve OPUS kayıtlarını, farklı Chrome sürümlerini ayırır',async()=>{
  const a=load({translator:mockTranslator('available').api}),b=load({translator:mockTranslator('available').api,ua:'Mozilla/5.0 Chrome/141.0.0.0'}),C=a.C;
  const chrome140=a.ctx.MangaFlowChrome.engineInfo(),chrome141=b.ctx.MangaFlowChrome.engineInfo();
  assert.notEqual(C.cacheIdentity(chrome140,request),C.cacheIdentity(C.OPUS,request));assert.notEqual(C.cacheIdentity(chrome140,request),C.cacheIdentity(chrome141,request));
  // Uçtan uca: aynı OCR sonucu Chrome modunda ve geri dönüşte (OPUS) ayrı anahtarlarla saklanır.
  const store=new Map(),cache={async get(s,k,v){const r=store.get(s+'|'+k);return r&&r.v===v?r.value:undefined;},async put(s,k,value,v){store.set(s+'|'+k,{value,v});}};
  const bubbles=[{id:'p-0',box:{x:0,y:0,w:1,h:1},text:'HEY, ARE YOU OKAY? YOU LOOK PALE.',confidence:90}];
  for(const env of [a,load({translator:mockTranslator('unavailable').api})]){const ctx=env.ctx;ctx.fetch=async()=>new Response(new Uint8Array(4),{headers:{'content-type':'image/png'}});ctx.Blob=Blob;ctx.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,QUJD';setTimeout(()=>this.onload());}};
    store.set('ocr|'+require('crypto').createHash('sha256').update('data:image/png;base64,QUJD').digest('hex'),{value:bubbles,v:'test-ocr-appearance3-rows1'});
    const p=new env.api.Pipeline({ocr:{version:'test-ocr'},translator:new env.api.RealTranslator(settings),cache,settings,rtl:false});const out=await p.process({naturalWidth:800,naturalHeight:600,currentSrc:'http://x/a.png'},new AbortController().signal);assert.equal(out.length,1);}
  const keys=[...store.keys()].filter(k=>k.startsWith('tr|'));assert.ok(keys.every(k=>/^tr\|context:[0-9a-f]{64}$/.test(k)));assert.deepEqual(keys.map(k=>store.get(k).value.engine.id).sort(),['chrome','opus']);});
await test('Offscreen Chrome çevirisi iptal edilince durur; içerik betiği iptali iletir',async()=>{
  const {ctx}=load({});let started=0;
  ctx.Translator={availability:async()=>'available',create:async()=>({translate:(text,o)=>new Promise((ok,no)=>{started++;o?.signal?.addEventListener('abort',()=>no(new DOMException('İptal','AbortError')));})})};
  let listener;const runtime={id:'test',onMessage:{addListener:f=>listener=f}};ctx.MangaFlowChrome.listen(runtime);
  const ask=m=>new Promise(r=>{const sync=listener({target:'chromeTranslator',...m},{id:'test'},r);if(sync===false&&m.op!=='cancel')r(null);});
  const job=ask({op:'translate',requestId:'r1',request});
  for(let i=0;i<20&&!started;i++)await new Promise(r=>setTimeout(r,5));
  assert.ok(started>0,'çeviri başlamalı');
  assert.equal((await ask({op:'cancel',requestId:'r1'}))?.ok,true);
  const r=await job;assert.equal(r.ok,false);assert.match(r.error,/İptal/);
  // İçerik betiği: offscreen yolunda iptal edilen görsel için cancel iletisi gider.
  const m=mockTranslator('downloadable');const env=load({translator:m.api,remoteState:'available'});const t=new env.api.RealTranslator(settings);const d=await t.describe(new AbortController().signal);
  const user=new AbortController();const send=env.ctx.chrome.runtime.sendMessage;
  env.ctx.chrome.runtime.sendMessage=async x=>{if(x.type==='chromeTranslator'&&x.op==='translate'){env.sent.push(x);user.abort();return {ok:true,result:{translations:[],engine:d.engine,warnings:[],metrics:{}}};}return send(x);};
  await assert.rejects(()=>t.translate(env.C.normalizeRequest(request),user.signal,d.engine),{name:'AbortError'});
  const tr=env.sent.find(x=>x.op==='translate'),cancel=env.sent.find(x=>x.op==='cancel');
  assert.ok(tr?.requestId,'çeviri isteği kimlik taşımalı');assert.equal(cancel?.requestId,tr.requestId);});
fs.writeFileSync(path.join(__dirname,'chrome-translator-results.json'),JSON.stringify(tests,null,2));console.log('NOT: Sahte Translator global'+"'"+'i ile birim testi; gerçek Chrome çeviri kalitesi testi değildir.');
})().catch(e=>{console.error(e);process.exitCode=1;});
