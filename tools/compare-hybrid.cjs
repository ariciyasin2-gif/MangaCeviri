// Opt-in benchmark in an isolated, throwaway Chromium profile. No paid API.
const {chromium}=require('playwright'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const dialogues=[
  ['Wait!', 'Are you okay?', 'Stay behind me.', 'We only have 3 minutes.'],
  ['I was about to give up when I heard your voice.', 'You must be kidding me!', 'Get down!', 'Can you hear me?'],
  ['Where is the key?', 'I left it with him.', 'If we lose the gate, the entire city will fall.', 'Run!'],
  ["Don't let your guard down.", "I won't let you get away with this!", 'Thank you.', 'See you tomorrow.']
];
(async()=>{
 if(process.env.MANGAFLOW_TEST_OLLAMA!=='1')throw Error('Yerel model sınaması için MANGAFLOW_TEST_OLLAMA=1 gerekir.');
 const work=await fs.mkdtemp(path.join(os.tmpdir(),'mangaflow-hybrid-')),root=path.join(work,'extension');
 let browser,server,site;
 const endpoint='http://127.0.0.1:11548';
 try {
  const source=path.resolve(__dirname,'..');
  await fs.cp(source,root,{recursive:true,filter:file=>!path.relative(source,file).split(path.sep).some(n=>['node_modules','tools','.git','.claude','dist'].includes(n)||n.startsWith('.cache'))});
  const manifest=JSON.parse(await fs.readFile(path.join(root,'manifest.json'),'utf8'));
  manifest.host_permissions=['http://127.0.0.1/*'];
  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify(manifest));
  browser=await chromium.launchPersistentContext(path.join(work,'profile'),{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+root,'--load-extension='+root]});
  const sw=browser.serviceWorkers()[0]||await browser.waitForEvent('serviceworker');
  const page=await browser.newPage();
  await page.goto(new URL('popup/popup.html',sw.url()).href);
  const {spawn}=require('node:child_process');
  const origin=sw.url().split('/').slice(0,3).join('/');
  const listening=async()=>fetch(endpoint+'/api/tags',{signal:AbortSignal.timeout(1000)}).then(r=>r.ok).catch(()=>false);
  if(await listening())throw Error('Test portu dolu.');
  server=spawn('ollama',['serve'],{windowsHide:true,stdio:'ignore',env:{...process.env,OLLAMA_HOST:endpoint,OLLAMA_ORIGINS:origin,OLLAMA_NO_CLOUD:'1',OLLAMA_NUM_PARALLEL:'1'}});
  for(let k=0;k<40&&!await listening();k++)await new Promise(r=>setTimeout(r,250));
  assert.equal(server.exitCode,null);
  assert.ok(await listening());
  await page.addScriptTag({url:new URL('hybrid-translator.js',sw.url()).href});
  const reports=[];
  if(process.argv.includes('reader')){
    const {createCanvas}=require('@napi-rs/canvas');
    const canvas=createCanvas(900,800),ctx=canvas.getContext('2d');
    ctx.fillStyle='white'; ctx.fillRect(0,0,900,800);ctx.fillStyle='black';ctx.font='bold 42px Arial';
    ctx.fillText('WHERE IS THE KEY?',75,140);
    ctx.fillText(process.argv.includes('review')?'I LEFT IT WITH HIM YESTERDAY.':'I LEFT IT WITH HIM.',75,520);
    const image=canvas.toBuffer('image/png');
    site=require('node:http').createServer((req,res)=>{
      if(req.url==='/sample.png'){res.setHeader('Content-Type','image/png');res.end(image);}
      else {res.setHeader('Content-Type','text/html');res.end('<!DOCTYPE html><body><img src="/sample.png" width="900" height="800"></body>');}
    });
    await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));
    const url='http://127.0.0.1:'+site.address().port+'/comics/example/chapter/1';
    await sw.evaluate(ollamaEndpoint=>chrome.storage.local.set({'mangaflow.settings':{translationMode:'hybrid',ollamaEnabled:true,ollamaEndpoint,autoTranslate:true}}),endpoint);
    const tab=await browser.newPage();
    await tab.goto(url);
    await sw.evaluate(origin=>chrome.storage.local.set({'mangaflow.readerOrigins':[origin]}),new URL(url).origin);
    const tabId=await sw.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,url);
    const inject=()=>page.evaluate(tabId=>chrome.runtime.sendMessage({type:'inject',tabId}),tabId);
    const status=()=>page.evaluate(async tabId=>(await chrome.tabs.sendMessage(tabId,{type:'getStatus'})).status,tabId);
    const start=Date.now();
    assert.ok((await inject()).ok);
    try {
      await tab.locator('#mangaflow-root > div > div').first().waitFor({timeout:90000});
      const read=()=>tab.locator('#mangaflow-root').innerText();
      console.log('draft',Date.now()-start,await read());
      let r;
      do {
        await new Promise(resolve=>setTimeout(resolve,450));
        r=await status();
      } while(!r.done&&!r.failed&&Date.now()-start<150000);
      console.log('final',Date.now()-start,await read(),r.hybridStats,r.errors);
      if(process.argv.includes('review')) {
        assert.equal(r.hybridStats.selected,1);
        assert.equal(r.hybridStats.context,1);
        assert.equal(r.hybridStats.requests,1);
      } else {
        assert.equal(r.hybridStats.local,1);
        assert.match(await read(),/Onu ona bıraktım/);
      }
      assert.equal(r.lastEngine,'hybrid');
      await page.evaluate(async()=>{ if(await chrome.offscreen.hasDocument())await chrome.offscreen.closeDocument(); });
      const again=Date.now();
      await tab.reload();assert.ok((await inject()).ok);
      await tab.locator('#mangaflow-root > div > div').first().waitFor({timeout:20000});
      const latest=await status();
      assert.ok(latest.hybridStats.cached);
      assert.equal(await page.evaluate(()=>chrome.offscreen.hasDocument()),false,'Önbellek için OCR veya OPUS yeniden açıldı');
      console.log('cached',Date.now()-again,latest.hybridStats,'no model load');
    } catch(error){console.error('status',JSON.stringify(await status()));throw error;}
    return;
  }
  for(const mode of process.argv.slice(2)) {
   assert.ok(['opus','ollama','hybrid'].includes(mode));
   const options={translationMode:mode,ollamaEndpoint:endpoint,ollamaEnabled:mode!=='opus',chapterMemory:true,autoTranslate:false,allowOpusFallback:false};
   await sw.evaluate(settings=>chrome.storage.local.set({'mangaflow.settings':settings}),options);
   const t=Date.now();
   const desc=await page.evaluate(async raw=>{
    const o=MangaFlowTranslation.options(raw);
    const res=await chrome.runtime.sendMessage({type:'engine',op:'warmup',options:o.translationMode==='hybrid'?{...o,translationMode:'opus'}:o});
    if(!res.ok)throw Error(res.error);
    return res.result;
   },options);
   console.log('warmup',desc,Date.now()-t);
   let total=0;
   console.log('memory',await page.evaluate(()=>navigator.deviceMemory));
   for(const [n,lines] of dialogues.entries()){
    const start=Date.now();
    const res=await page.evaluate(async ({lines,options})=>{
     const o=MangaFlowTranslation.options(options),request={balloons:lines.map((text,i)=>({id:String(i),text})),glossary:{}};
     const invoke=async (op,payload={})=>{
      const r=await chrome.runtime.sendMessage({type:'engine',op,options:o,...payload});
      if(!r.ok)throw Error(r.error);
      return r.result;
     };
     if (o.translationMode==='hybrid'){
      const op={...o,translationMode:'opus'};
      const rpc=async(operation,payload={})=>{
        const r=await chrome.runtime.sendMessage({type:'hybridRpc',requestId:crypto.randomUUID(),operation,options:o,...payload});
        if(!r.ok)throw Error(r.error);
        return r.result;
      };
      const h=new MangaFlowHybrid.HybridTranslator({
        opus:request=>invoke('translate',{request,options:op,expected:MangaFlowTranslation.OPUS}),
        describeGemma:()=>rpc('describe'),
        refine:(request,expected,context)=>invoke('hybridReview',{request,expected,context})
      });
      const {engine}=await h.describe(o);
      return h.translate(request,o,engine);
     }
     const d=await invoke('describe');
     return invoke('translate',{request,expected:d.engine});
    },{lines,options});
    const ms=Date.now()-start;total+=ms;
    assert.equal(res.translations.length,lines.length);
    console.log(JSON.stringify({mode,n,ms,tr:res.translations,metrics:res.metrics,warnings:res.warnings}));
    reports.push({mode,n,ms,lines,...res});
    await fs.writeFile(path.join(__dirname,'hybrid-'+process.argv.slice(2).join('-')+'-results.json'),JSON.stringify(reports,null,2));
   }
   console.log('total',mode,total);
  }
 } finally {
  if(server && server.exitCode===null){
   await fetch(endpoint+'/api/generate',{method:'POST',body:JSON.stringify({model:'translategemma:4b',keep_alive:0}),signal:AbortSignal.timeout(8000)}).catch(()=>{});
   server.kill();
  }
  await browser?.close();
  site?.close();
  if(path.dirname(work)===path.resolve(os.tmpdir())&&path.basename(work).startsWith('mangaflow-hybrid-'))await fs.rm(work,{recursive:true,force:true,maxRetries:3});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
