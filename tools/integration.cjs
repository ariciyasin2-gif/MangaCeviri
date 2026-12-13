const {chromium}=require('playwright'),{createCanvas,GlobalFonts}=require('@napi-rs/canvas'),fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert/strict');
const testWork=fs.mkdtempSync(path.join(require('os').tmpdir(),'mangaflow-test-')),root=path.join(testWork,'extension');fs.cpSync(path.join(__dirname,'..'),root,{recursive:true,filter:p=>!p.split(path.sep).some(n=>['node_modules','tools','.git','.cache','dist'].includes(n))});const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));manifest.host_permissions=['http://127.0.0.1/*'];fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify(manifest));
const results=[];function record(name,ok,detail){if(ok===false)process.exitCode=1;results.push({name,status:ok===null?'çalıştırılamadı':ok?'geçti':'başarısız',detail});fs.writeFileSync(path.join(__dirname,'test-results.json'),JSON.stringify(results,null,2));console.log(name,ok===null?'çalıştırılamadı':ok?'geçti':'başarısız',JSON.stringify(detail));}
function image(h=700,text='HELLO, MY FRIEND!',font='bold 40px Arial',ink='#000000'){const c=createCanvas(800,h),x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,800,h);x.fillStyle=ink;x.font=font;for(const y of h>1000?[120,1900,3700,23500]:[120])x.fillText(text,80,y);return c.toBuffer('image/png');}
assert.ok(GlobalFonts.registerFromPath(path.join(root,'assets','fonts','Bangers-Regular.woff2'),'Bangers Fixture'));
// Tek balonda ortalanmış, BÜYÜK HARF ve satır sonu tireli çok cümleli metin (telifsiz, test içinde üretilir).
const CAPS_LINES=['OF COURSE I DID.','WE PROMIS-','ED, REMEMBER?'];
function balloonImage(lines){const c=createCanvas(800,500),x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,800,500);x.fillStyle='black';x.font='bold 40px Arial';x.textAlign='center';lines.forEach((l,i)=>x.fillText(l,400,120+i*50));return c.toBuffer('image/png');}
let context,server;let cacheSource='test';
(async()=>{server=http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');const u=decodeURIComponent(req.url.split('?')[0]);
if(u.includes('.png')){res.setHeader('Content-Type','image/png');if(u.includes('bad')){res.end('broken');return;}if(u.includes('caps')){res.end(balloonImage(CAPS_LINES));return;}if(u.includes('italic')){res.end(image(680,'PLEASE WAIT FOR ME!','italic 46px Arial','#163ed0'));return;}if(u.includes('bangers')){res.end(image(680,'SHADOWS RISE AGAIN','48px "Bangers Fixture"','#47118c'));return;}res.end(image(u.includes('long')?24000:700,u.includes('changed')?'WHERE ARE YOU GOING?':'HELLO, MY FRIEND!'));}else {res.setHeader('Content-Security-Policy',"font-src 'none'");res.end('<!doctype html><html><body style="margin:0"><img id="first" src="/test.png" style="width:800px"><img id="duplicate" src="/test.png" style="width:400px"><div style="height:1200px"></div><img id="long" src="/long.png" style="width:800px"></body></html>');}}).listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));const url='http://127.0.0.1:'+server.address().port;
const wp=path.join(root,'translation-worker.js');
context=await chromium.launchPersistentContext(path.join(testWork,'profile'),{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+root,'--load-extension='+root]});
context.on('weberror',e=>console.log('WEB ERROR',e.error().message));context.on('console',m=>{if(m.type()==='error')console.log('CONSOLE',m.text().slice(0,200));});const sw=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');const id=sw.url().split('/')[2],page=await context.newPage();await page.goto('chrome-extension://'+id+'/popup/popup.html');record('Eklenti yüklenmesi',true,id);
// 'texts' kısayolu: düz metinleri OPUS isteğine çevirir, yalnızca çevirileri döndürür.
const opus=texts=>({request:{balloons:texts.map((text,i)=>({id:String(i),text})),glossary:{}},options:{translationMode:'opus'}});
const invoke=async(op,payload={})=>{if(!payload.texts)return raw(op,payload);const r=await raw(op,opus(payload.texts));return r.ok?{...r,result:r.result.translations}:r;};
const raw=(op,payload)=>page.evaluate(async({op,payload})=>Promise.race([chrome.runtime.sendMessage({type:'engine',op,...payload}),new Promise(resolve=>setTimeout(()=>resolve({ok:false,error:'180 saniye zaman aşımı'}),180000))]),{op,payload});
const isolated=await page.evaluate(()=>crossOriginIsolated);record('Çok iş parçacıklı WASM için yalıtılmış eklenti sayfası',isolated,{isolated});
const png=d=>'data:image/png;base64,'+d.toString('base64');
let t=Date.now();const ppWarm=await invoke('warmupOcr'),ppWarmMs=Date.now()-t;t=Date.now();const pp=await invoke('ocr',{data:png(image())}),ppMs=Date.now()-t;
record('PP-OCR ön yüklemesi ve okuma',ppWarm.ok&&pp.ok&&pp.result.lines[0]?.text==='HELLO, MY FRIEND!',{ppWarmMs,ppMs,lines:pp.result?.lines});
// PP-OCR iptali: yoğun metinli uzun görsel 1 sn sonra iptal edilir; yanıt bir algılama/tanıma adımı içinde gelir ve sonraki istek modeli yeniden yüklemeden çalışır.
// İptal service worker'dan gönderilir: eklenti sayfaları (popup) offscreen belgesiyle aynı süreci paylaşır, WASM çalışırken onların zamanlayıcıları da bekler.
function denseImage(h){const c=createCanvas(800,h),x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,800,h);x.fillStyle='black';x.font='bold 30px Arial';for(let y=60;y<h;y+=70)x.fillText('WHERE ARE YOU GOING '+y,40+(y%200),y);return c.toBuffer('image/png');}
const ppCancel=await sw.evaluate(async data=>{const request=(requestId,payload)=>chrome.runtime.sendMessage({type:'engine',target:'engine',requestId,...payload});const started=performance.now();const pending=request('mangaflow-ppocr-cancel',{op:'ocr',data});await new Promise(r=>setTimeout(r,1000));const sentAt=performance.now()-started;await request('mangaflow-ppocr-cancel',{op:'cancel'});const response=await pending;return {response:{ok:response.ok,error:response.error},sentAt,ms:performance.now()-started};},png(denseImage(8000)));
t=Date.now();const ppNext=await invoke('ocr',{data:png(image())}),ppNextMs=Date.now()-t;
record('PP-OCR iptali adım arasında durur',!ppCancel.response.ok&&/İptal/.test(ppCancel.response.error)&&ppCancel.ms-ppCancel.sentAt<2500&&ppNext.ok&&ppNext.result.lines[0]?.text==='HELLO, MY FRIEND!'&&ppNextMs<Math.max(3000,ppMs*3),{cancel:ppCancel,ppNextMs,ppMs});
t=Date.now();let r=await invoke('ocr',{data:png(image())});record('Gerçek İngilizce OCR',r.ok&&r.result.lines[0].text==='HELLO, MY FRIEND!',{ms:Date.now()-t,response:r});
t=Date.now();r=await invoke('translate',{texts:['Hello, my friend!','Where are you going?']});record('Gerçek Türkçe çeviri',r.ok&&r.result[0]==='Merhaba dostum!'&&r.result[1]==='Nereye gidiyorsun?',{ms:Date.now()-t,response:r,weights:'Paket içindeki gerçek model, ağ erişimi kapalı'});
const coldMs=Date.now()-t;t=Date.now();r=await invoke('translate',{texts:['Good night, my friend!']});const warmMs=Date.now()-t;
const names=await invoke('translate',{request:{balloons:[{id:'a',text:'Jinwoo!'},{id:'b',text:'Minho?'},{id:'c',text:'The King is coming.'}],glossary:{}},options:{translationMode:'opus'}});
const words=names.result?.translations;
record('OPUS seslenmedeki adı korur ve unvanı çevirir',names.ok&&words[0]==='Jinwoo!'&&words[1]==='Minho?'&&/kral/i.test(words[2]||''),words);
// Kaydırılıp geçilen görselin iptali: 6 balon x 4 cümlelik iş 800 ms sonra iptal edilir, ardından kısa bir istek gönderilir.
// Worker sonlandırılırsa model baştan yüklenir ("Model yükleniyor" durumu görülür); iptal worker'a ulaşmazsa yeni istek eski işin bitmesini bekler.
const cancelRun=await page.evaluate(async()=>{const balloons=Array.from({length:6},(_,i)=>({id:String(i),text:'Hey, are you okay? You look pale. Where did everybody go? We promised, remember?'}));const request=(requestId,payload)=>chrome.runtime.sendMessage({type:'engine',requestId,...payload});
let started=performance.now();const pending=request('mangaflow-cancel-test',{op:'translate',request:{balloons,glossary:{}},options:{translationMode:'opus'}});await new Promise(r=>setTimeout(r,800));await request('mangaflow-cancel-test',{op:'cancel'});const cancelled={response:await pending,ms:performance.now()-started};
started=performance.now();let done=false;const states=new Set();const next=request('mangaflow-after-cancel',{op:'translate',request:{balloons:[{id:'0',text:'Good morning, my friend!'}],glossary:{}},options:{translationMode:'opus'}}).finally(()=>done=true);while(!done){const s=await request(undefined,{op:'state'});if(s?.result)states.add(s.result);await new Promise(r=>setTimeout(r,100));}
return {cancelled,next:{response:await next,ms:performance.now()-started,states:[...states]}};});
record('Çeviri iptali yanıtı',!cancelRun.cancelled.response.ok&&/İptal/.test(cancelRun.cancelled.response.error)&&cancelRun.cancelled.ms<10000,cancelRun.cancelled);
const after=cancelRun.next,reloaded=after.states.some(s=>s.startsWith('Model yükleniyor'));record('İptalden sonra model yeniden yüklenmez',after.response.ok&&/[Gg]ünaydın/.test(after.response.result.translations[0])&&!reloaded&&after.ms<coldMs/2,{ms:after.ms,coldMs,reloaded,states:after.states,response:after.response});
const stopLimitMs=Math.max(2000,warmMs*4);record('İptal edilen çeviri kalan cümleleri bırakır',after.ms<stopLimitMs,{ms:after.ms,limitMs:stopLimitMs,warmMs,note:'Sınır aşılırsa iptal worker\'a iş bitene kadar ulaşmıyor demektir.'});
t=Date.now();const warm=await invoke('warmup',{options:{translationMode:'opus'}}),warmOcr=await invoke('warmupOcr');record('Hazır motorlarda ön yükleme',warm.ok&&warm.result==='opus'&&warmOcr.ok&&Date.now()-t<5000,{ms:Date.now()-t,warm,warmOcr});
t=Date.now();r=await invoke('ocr',{data:'data:image/png;base64,'+image(24000).toString('base64')});record('24000 piksel OCR',r.ok&&r.result.lines.some(l=>l.box.y>23000),{ms:Date.now()-t,response:r});
await sw.evaluate(async()=>chrome.storage.local.set({'mangaflow.settings':{autoTranslate:true,translationMode:'chrome'}}));const site=await context.newPage();await site.goto(url);await sw.evaluate(origin=>chrome.storage.local.set({'mangaflow.readerOrigins':[origin]}),url);let tabId=await sw.evaluate(async u=>{const tabs=await chrome.tabs.query({});return (tabs.find(t=>t.url?.startsWith(u))||tabs.at(-1)).id;},url);const msg=m=>sw.evaluate(async({tabId,m})=>chrome.tabs.sendMessage(tabId,m),{tabId,m});assert.ok((await page.evaluate(tabId=>chrome.runtime.sendMessage({type:'inject',tabId}),tabId)).ok);
await site.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length>=2,null,{timeout:180000});record('Uçtan uca ve aynı görselin iki öğesi',await site.locator('#mangaflow-root').innerText().then(t=>t.includes('Merhaba')),{text:await site.locator('#mangaflow-root').innerText()});
// Chrome yerleşik çeviri: hangi bağlamda var, varsayılan mod ve kullanılamıyorsa OPUS'a uyarılı dönüş (bu Chromium'da dil paketi indirilemez).
const chromeProbe=await page.evaluate(async()=>{const state=globalThis.Translator?await Translator.availability({sourceLanguage:'en',targetLanguage:'tr'}):'unsupported';const option=document.querySelector('#translationMode [value="chrome"]');return {popupHasApi:'Translator' in self,state,option:option?.textContent,note:document.getElementById('chromeNote')?.textContent};});
const offscreenState=await page.evaluate(()=>chrome.runtime.sendMessage({type:'chromeTranslator',op:'availability'}));const contentHasApi=await site.evaluate(()=>'Translator' in self);let chromeStatus=(await msg({type:'getStatus'})).status;
const chromeOk=chromeStatus.settings.translationMode==='chrome'&&offscreenState.ok&&!!chromeProbe.option&&(offscreenState.result==='available'?chromeStatus.lastEngine==='chrome':chromeStatus.lastEngine==='opus'&&chromeStatus.warnings.some(w=>/Chrome/.test(w)&&/OPUS-MT kullanıldı/.test(w)));
record('Chrome yerleşik çeviri varsayılanı ve OPUS geri dönüşü',chromeOk,{popup:chromeProbe,offscreen:offscreenState,pageMainWorld:contentHasApi,lastEngine:chromeStatus.lastEngine,warnings:chromeStatus.warnings,translator:chromeStatus.translator});
const geom=await site.evaluate(()=>{const text=document.querySelector('#mangaflow-root > div > div').getBoundingClientRect();const img=document.querySelector('#first').getBoundingClientRect();return {x:text.x-img.x,y:text.y-img.y,w:text.width,h:text.height};});record('Türkçe koordinatları',Math.abs(geom.x-60)<25&&Math.abs(geom.y-88)<20,geom);
await msg({type:'settingsChanged',settings:{autoTranslate:false,showOriginal:true}});record('Orijinal metne geçiş',await site.locator('#mangaflow-root').evaluate(e=>getComputedStyle(e).display)==='none',true);await msg({type:'settingsChanged',settings:{autoTranslate:false,showOriginal:false,fontScale:1.3,readingDirection:'rtl'}});assert.ok((await msg({type:'translateNow'})).ok);
await site.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length>=2,null,{timeout:30000}).catch(async error=>{console.error('Manuel',JSON.stringify((await msg({type:'getStatus'})).status));throw error;});
await site.evaluate(()=>document.querySelector('#long').scrollIntoView());await msg({type:'settingsChanged',settings:{autoTranslate:true,showOriginal:false,readingDirection:'rtl'}});await site.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length>=3,null,{timeout:45000}).catch(async error=>{console.error('Kaydırma',JSON.stringify((await msg({type:'getStatus'})).status));throw error;});record('Kaydırma ve uzun görsel hattı',true,(await msg({type:'getStatus'})).status);
await msg({type:'deactivate'});assert.ok((await page.evaluate(tabId=>chrome.runtime.sendMessage({type:'inject',tabId}),tabId)).ok);await site.evaluate(()=>document.querySelector('#first').scrollIntoView());await msg({type:'translateNow'});await site.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length>=3,null,{timeout:45000});let st=(await msg({type:'getStatus'})).status;record('OCR ve çeviri önbelleği',st.timings.some(t=>t.ocrCacheHit&&t.translationCacheHits>0),st.timings);
assert.ok((await msg({type:'clearCache'})).ok);await msg({type:'settingsChanged',settings:{autoTranslate:false}});await site.evaluate(()=>{const img=document.createElement('img');img.id='new';img.src='/changed.png';img.width=800;document.body.appendChild(img);img.scrollIntoView();});await msg({type:'settingsChanged',settings:{autoTranslate:true}});await msg({type:'translateNow'});await msg({type:'settingsChanged',settings:{autoTranslate:false}});await site.waitForTimeout(4000);st=(await msg({type:'getStatus'})).status;record('Otomatiği kapatınca eski sonuç gösterilmemesi',st.running===0&&await site.locator('#mangaflow-root > div').count()===0,{running:st.running,layers:await site.locator('#mangaflow-root > div').count()});
await msg({type:'translateNow'});await site.waitForFunction(()=>document.querySelector('#mangaflow-root').innerText.includes('Nereye'),null,{timeout:180000});await site.screenshot({path:path.join(__dirname,'browser-result.png')});record('Dinamik görsel ve gerçek Türkçe çıktı',true,await site.locator('#mangaflow-root').innerText());
await site.evaluate(() => {
  const img = document.createElement('img');
  img.id = 'caps';
  img.src = '/caps.png';
  img.width = 800;
  document.body.appendChild(img);
  img.scrollIntoView();
});
await msg({type:'translateNow'});
const caps = site.locator('#mangaflow-root > div > div[title^="OF COURSE"]').first();
await caps.waitFor({timeout:60000});
const capsText = (await caps.innerText()).trim();
st=(await msg({type:'getStatus'})).status;
record('BÜYÜK HARF, tireli, iki cümleli balon uçtan uca',/Tabii/.test(capsText)&&/Söz/.test(capsText),{source:CAPS_LINES,text:capsText,errors:st.errors});
// Gerçek OCR ile eğik satır, gerçek OPUS çevirisi ve mevcut kutunun düğmeyle yeniden biçimlenmesi.
await site.evaluate(()=>{const img=document.createElement('img');img.src='/italic.png';img.width=800;document.body.appendChild(img);img.scrollIntoView();});
await msg({type:'translateNow'});
const italicOverlay=site.locator('#mangaflow-root > div > div[title^="PLEASE WAIT FOR ME"]').first();
await italicOverlay.waitFor({timeout:60000});
const appliedStyle=await italicOverlay.evaluate(el=>getComputedStyle(el.firstElementChild).fontStyle);
const styleState=(await msg({type:'getStatus'})).status;
await italicOverlay.evaluate(el=>el.dataset.styleTest='original-layer');
for(const [enabled,expected] of [[false,'normal'],[true,appliedStyle]]) {
  await msg({type:'settingsChanged',settings:{...styleState.settings,matchTextStyle:enabled}});
  await site.waitForFunction(style=>{const el=document.querySelector('[data-style-test="original-layer"]');return el&&getComputedStyle(el.firstElementChild).fontStyle===style;},expected,{timeout:5000});
}
const afterStyle=(await msg({type:'getStatus'})).status;
record('OCR satır eğimi Türkçe balona uygulanır ve ayar katmanı yeniden çevirmeden değiştirir',appliedStyle==='italic'&&afterStyle.timings.length===styleState.timings.length,{appliedStyle,translation:await italicOverlay.innerText()});
// Aynı kutuda dolgu rengini ve seçilen fontu değiştirirken OCR/çeviri sayaçları sabit kalır.
const initialColor = await italicOverlay.evaluate(el => getComputedStyle(el.firstElementChild).color);
await msg({type:'settingsChanged',settings:{...styleState.settings,matchTextColor:false,overlayFont:'Georgia'}});
await site.waitForFunction(color => {
  const el = document.querySelector('[data-style-test="original-layer"] span');
  return el && /^"?Georgia"?,/i.test(getComputedStyle(el).fontFamily) && getComputedStyle(el).color !== color;
}, initialColor, {timeout:5000});
const changedInk = await italicOverlay.evaluate(el => {
  const css = getComputedStyle(el.firstElementChild);
  return {font:css.fontFamily,color:css.color};
});
const afterInk = (await msg({type:'getStatus'})).status;
record('Özgün mavi dolgu ve seçilen font gerçek katmana uygulanır',initialColor==='rgb(22, 62, 208)'&&changedInk.color==='rgb(17, 17, 17)'&&afterInk.timings.length===afterStyle.timings.length,{initialColor,...changedInk});
await msg({type:'settingsChanged',settings:{...styleState.settings,overlayFont:''}});
await site.evaluate(()=>{const img=document.createElement('img');img.src='/bangers.png';img.width=800;document.body.appendChild(img);img.scrollIntoView();});
await msg({type:'translateNow'});
const mangaOverlay=site.locator('#mangaflow-root > div > div[title^="SHADOWS RISE AGAIN"]').first();
await mangaOverlay.waitFor({timeout:60000});
const mangaAppearance=await mangaOverlay.evaluate(el=>({
  font:getComputedStyle(el.firstElementChild).fontFamily,
  hasBundledFace:[...document.fonts].some(f=>f.family==='MangaFlow Bangers' && f.status==='loaded'),
  text:el.firstElementChild.textContent
}));
record('Paketli Bangers otomatik seçilir ve font yüklemesi sayfa CSP’sinden bağımsızdır',
  mangaAppearance.font.includes('MangaFlow Bangers')&&mangaAppearance.hasBundledFace&&mangaAppearance.text,
  mangaAppearance);
const mangaTimings=(await msg({type:'getStatus'})).status.timings.length;
await msg({type:'settingsChanged',settings:{...styleState.settings,overlayFont:'Kalam'}});
await site.waitForFunction(()=>[...document.querySelectorAll('#mangaflow-root > div > div[title^="SHADOWS RISE AGAIN"]')].some(el=>getComputedStyle(el.firstElementChild).fontFamily.includes('MangaFlow Kalam')),null,{timeout:5000});
record('Manuel paketli font seçimi çeviriyi tekrar çalıştırmaz',(await msg({type:'getStatus'})).status.timings.length===mangaTimings,true);
await site.evaluate(async () => {
  const img = document.querySelector('#caps');
  img.src = '/changed.png';
  await img.decode();
});
await site.waitForFunction(()=>!document.querySelector('#mangaflow-root > div > div[title^="OF COURSE"]'));
record('Elle çeviri yeni kaynağı kendiliğinden işleme almıyor',await site.locator('#mangaflow-root > div > div[title^="WHERE ARE YOU"]').count()===1,true);
await msg({type:'translateNow'});
await site.waitForFunction(() => document.querySelectorAll('#mangaflow-root > div > div[title^="WHERE ARE YOU"]').length === 2
  && !document.querySelector('#mangaflow-root > div > div[title^="OF COURSE"]'), null, {timeout: 30000});
const replaced = (await msg({type:'getStatus'})).status;
record('Görsel değişince eski balon kalkar ve yinelenen görseller ayrı sayılır',
  replaced.done === replaced.total && replaced.failed === 0, {done:replaced.done,total:replaced.total});
await site.evaluate(()=>{history.pushState({},'', '/next');window.dispatchEvent(new PopStateEvent('popstate'));});await site.waitForTimeout(500);st=(await msg({type:'getStatus'})).status;record('Gezinmede görev temizliği',st.errors.length===0,{running:st.running,errors:st.errors});
const fail=await invoke('ocr',{data:'data:image/png;base64,YmFk'});record('Hatalı görsel hata yanıtı',!fail.ok,fail);const recover=await invoke('ocr',{data:'data:image/png;base64,'+image().toString('base64')});record('Hatalı görselden sonra motor devamı',recover.ok,true);
fs.writeFileSync(path.join(root,'test-failing-providers.js'),fs.readFileSync(path.join(root,'translator-providers.js'),'utf8').replace('C.OPUS.model,','"onnx-community/nonexistent-mangaflow-test",'));const brokenWorker=fs.readFileSync(wp,'utf8').replace("import { TranslatorRouter } from './translator-providers.js';","import { TranslatorRouter } from './test-failing-providers.js';");fs.writeFileSync(path.join(root,'test-failing-worker.js'),brokenWorker);const modelFailure=await page.evaluate(()=>new Promise(resolve=>{const w=new Worker(chrome.runtime.getURL('test-failing-worker.js'),{type:'module'});const timeout=setTimeout(()=>{w.terminate();resolve({error:'timeout'});},30000);w.onmessage=({data})=>{if(data.id){clearTimeout(timeout);w.terminate();resolve(data);}};w.onerror=e=>{clearTimeout(timeout);w.terminate();resolve({error:e.message});};w.postMessage({id:1,op:'translate',request:{balloons:[{id:'a',text:'Hello'}],glossary:{}},options:{translationMode:'opus'}});}));record('Model yükleme hatası',!!modelFailure.error&&modelFailure.error!=='timeout',modelFailure);
let connection={ok:false,error:'Ollama gerçek testi MANGAFLOW_TEST_OLLAMA=1 verilmeden çalıştırılmaz.'};
const selected={translationMode:'ollama',ollamaEnabled:true,ollamaEndpoint:'http://127.0.0.1:11434',ollamaModel:'translategemma:4b',allowOpusFallback:false};
if(process.env.MANGAFLOW_TEST_OLLAMA==='1'){
await sw.evaluate(()=>chrome.storage.local.set({'mangaflow.settings':{autoTranslate:false,ollamaEnabled:false}}));const disabled=await page.evaluate(()=>chrome.runtime.sendMessage({type:'ollamaProbe'}));record('Ollama kapalı bağlantı engeli',!disabled.ok&&disabled.error.includes('kapalı'),disabled);
await sw.evaluate(()=>chrome.storage.local.set({'mangaflow.settings':{autoTranslate:false,translationMode:'ollama',ollamaEnabled:true,ollamaEndpoint:'http://127.0.0.1:11434',ollamaModel:'translategemma:4b'}}));connection=await page.evaluate(()=>chrome.runtime.sendMessage({type:'ollamaProbe'}));record('Yerel Ollama gerçek bağlantı denemesi',connection.ok||connection.error.includes('Ollama'),{available:connection.ok,response:connection});
const orderedRequest={balloons:[{id:'a',text:'Jinwoo, stay behind me! We have 3 minutes.'},{id:'b',text:'I will protect the shadow army.'}],glossary:{Jinwoo:'Jinwoo','shadow army':'gölge ordusu'}};
const noFallback=await invoke('translate',{request:orderedRequest,options:selected});record('İzinsiz geri dönüş yapılmaz',connection.ok?noFallback.ok:!noFallback.ok,{available:connection.ok,ok:noFallback.ok,error:noFallback.error});
const fallback=await invoke('translate',{request:orderedRequest,options:{...selected,allowOpusFallback:true}});record('İzinli OPUS geri dönüş ve gerçek motor etiketi',fallback.ok&&(connection.ok||fallback.result.engine.id==='opus'),{engine:fallback.result?.engine,warnings:fallback.result?.warnings,error:fallback.error});

}
if(process.env.MANGAFLOW_REFERENCE){const imageData='data:image/webp;base64,'+fs.readFileSync(process.env.MANGAFLOW_REFERENCE).toString('base64');let begin=Date.now();const mangaOcr=await invoke('ocr',{data:imageData});const ocrMs=Date.now()-begin;
if(mangaOcr.ok){const vm=require('vm'),scope={console};vm.runInNewContext(fs.readFileSync(path.join(root,'translation-contract.js'),'utf8'),scope);vm.runInNewContext(fs.readFileSync(path.join(root,'overlay-renderer.js'),'utf8'),scope);vm.runInNewContext(fs.readFileSync(path.join(root,'content.js'),'utf8').replace('  start();','  globalThis.group={groupLines,dedupeBubbles};'),scope);const grouped=scope.group.dedupeBubbles(scope.group.groupLines(scope.group.dedupeBubbles(mangaOcr.result.lines)));const balloons=grouped.slice(0,6).map((b,i)=>({id:String(i),text:b.text}));const req={balloons,glossary:{}};begin=Date.now();const translation=await invoke('translate',{request:req,options:{translationMode:'opus'}});record('Kullanıcının gerçek manga görseli OCR ve OPUS',translation.ok&&balloons.length>0,{source:'Solo Leveling: Ragnarok, bölüm 1, görsel 002',dimensions:[mangaOcr.result.width,mangaOcr.result.height],ocrLines:mangaOcr.result.lines.length,groups:grouped.length,testedGroups:balloons.length,ocrMs,translationMs:Date.now()-begin,ok:translation.ok,error:translation.error});
if(connection.ok){begin=Date.now();const gemma=await invoke('translate',{request:req,options:selected});record('Gerçek manga TranslateGemma',gemma.ok,{ms:Date.now()-begin,ok:gemma.ok,error:gemma.error});}else record('Ollama gerçek çıkarım çalıştırılamadı',null,{status:'çalıştırılamadı',reason:connection.error});
}else record('Kullanıcının gerçek manga OCR',false,{error:mangaOcr.error});}
await sw.evaluate(()=>chrome.storage.local.set({'mangaflow.settings':{autoTranslate:false,translationMode:'opus',ollamaEnabled:false}}));
record('Kısa oturum sonu',true,{duration:'Uzun süreli bellek testi yerine geçmez',status:(await msg({type:'getStatus'})).status});
})().catch(e=>{record('Test yürütme',false,e.message);process.exitCode=1;}).finally(async()=>{if(context)await context.close();if(server)server.close();});






