// İzinli WebP/PNG örneklerini yalnızca izole tarayıcıdaki yerel motorlara gönderir.
const {chromium}=require('playwright');
const path=require('node:path'), fs=require('node:fs/promises'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
async function run(){
  const files=process.argv.slice(2);
  if(!files.length)throw Error('En az bir yerel görsel seçin.');
  const scope={console};
  for(const name of ['english-words','translation-contract','overlay-renderer','content']){
    const src=await fs.readFile(path.join(root,name+'.js'),'utf8');
    vm.runInNewContext(src.replace('  start();','  globalThis.extract=lines=>dedupeBubbles(groupLines(dedupeBubbles(lines)));'),scope);
  }
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'mangaflow-reading-'));
  const profile=path.join(tmp,'profile');
  let browser;
  try {
    browser=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+root,'--load-extension='+root,'--disable-background-networking']});
    const sw=browser.serviceWorkers()[0]||await browser.waitForEvent('serviceworker');
    const popup=await browser.newPage();
    await popup.goto(new URL('popup/popup.html',sw.url()).href);
    const cdp=await browser.browser().newBrowserCDPSession();
    async function memory(){
      if(process.platform!=='win32')return null;
      const {processInfo}=await cdp.send('SystemInfo.getProcessInfo');
      const ids=processInfo.map(p=>Number(p.id)).filter(Number.isSafeInteger);
      const bytes=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-Process -Id '+ids.join(',')+' -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum'],{windowsHide:true,encoding:'utf8'});
      return Math.round(Number(bytes.trim())/1048576);
    }
    const invoke=async(op,body)=>{
      const r=await popup.evaluate(m=>chrome.runtime.sendMessage(m),{type:'engine',op,...body});
      if(!r?.ok)throw Error(r?.error||'Motor yanıtı alınamadı');
      return r.result;
    };
    const samples=[],start=Date.now();
    const rounds=Math.min(30,Math.max(1,Number(process.env.MF_ROUNDS)||5));
    for(let i=0;i<rounds;i++){
      let lines=0,groups=0,translations=0,missing=0,credits=0;
      for(const file of files){
        const data='data:image/'+(file.endsWith('.png')?'png':'webp')+';base64,'+(await fs.readFile(file)).toString('base64');
        const ocr=await invoke('ocr',{data});
        // Eklenti gibi: imza ve site adresi satırları çevirmene gönderilmez.
        const found=scope.extract(ocr.lines),flags=scope.MangaFlowTranslation.creditFlags(found.map(b=>b.text)),rows=found.filter((b,i)=>!flags[i]);credits+=found.length-rows.length;
        lines+=ocr.lines.length;groups+=found.length;
        for(let j=0;j<rows.length;j+=6){
          const balloons=rows.slice(j,j+6).map((b,k)=>({id:String(k),text:scope.MangaFlowTranslation.prepareSource(b.text)}));
          const tr=await invoke('translate',{request:{balloons,glossary:{}},options:{translationMode:'opus'}});
          assert.equal(tr.translations.length,balloons.length);
          translations+=tr.translations.filter(Boolean).length;
          missing+=tr.translations.filter(x=>!x).length;
        }
      }
      const sample={round:i+1,elapsedSec:Math.round((Date.now()-start)/1000),lines,groups,translations,missing,credits,workingSetMiB:await memory()};
      console.log(JSON.stringify(sample));
      samples.push(sample);
      assert.ok(translations>0,'Örnekte çevrilebilen balon bulunmadı.');
    }
    await fs.writeFile(path.join(__dirname,'reading-results.json'),JSON.stringify({files:files.length,samples},null,2));
  } finally {
    await browser?.close();
    if(path.dirname(await fs.realpath(tmp))===await fs.realpath(os.tmpdir())&&path.basename(tmp).startsWith('mangaflow-reading-'))
      await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
