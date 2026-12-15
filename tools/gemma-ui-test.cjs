// Tamamen sahte Chrome API'si: gerçek anahtar okunmaz, dış servise istek gitmez.
const {chromium}=require('playwright'),fs=require('fs'),path=require('path'),assert=require('assert/strict');
// popup.js bir ES modülüdür ve sayfa about:blank'tır; içe aktardığı dosyalar tek klasik betikte birleştirilir.
// Anahtar deposu, anahtarı yalnızca bellekte tutan sahte bir depoyla değiştirilir (window.fakeClaudeKey).
const strip=code=>code.replace(/^import .*;$/gm,'').replace(/^export (?=const |function |class |async )/gm,'');
const fakeKeyStore=`const LEGACY_CLAUDE_KEY='mangaflow.claudeKey',CLAUDE_KEY_VERIFIED='mangaflow.claudeKeyVerified';
const claudeKeys={get:async()=>window.fakeClaudeKey,set:async key=>{window.fakeClaudeKey=key;},remove:async()=>{delete window.fakeClaudeKey;await chrome.storage.local.remove([LEGACY_CLAUDE_KEY,CLAUDE_KEY_VERIFIED]);}};
`;
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const popupScript="(()=>{'use strict';\n"+strip(read('claude-usage.js'))+fakeKeyStore+strip(read('popup.js'))+'\n})();';
new (require('vm').Script)(popupScript);
(async()=>{const browser=await chromium.launch({headless:true});try{const page=await browser.newPage({viewport:{width:460,height:1000}});
 await page.setContent(fs.readFileSync(path.join(__dirname,'../popup/popup.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link[^>]*>/g,''));
 await page.addStyleTag({path:path.join(__dirname,'../assets/popup.css')});
 await page.evaluate(()=>{
  const db={'mangaflow.settings':{autoTranslate:false,showOriginal:false,fontScale:1,profile:'balanced',readingDirection:'ltr',translationMode:'opus',ollamaEnabled:false,ollamaEndpoint:'http://127.0.0.1:11434',glossary:{},overlayFont:'Georgia'}};
  window.failProbe=false;window.failClaudeProbe=true;window.allowPermission=true;window.claudeProbeCount=0;
  window.failGlobalToggle=false;
  const changedListeners=[];
  const series = {key:'fixture',label:'Alpha',glossary:{}};
  let pairs = [{en:'Find the key!',tr:'Anahtarı bul!'}];
  const status=()=>({series,settings:structuredClone(db['mangaflow.settings']),total:0,queued:0,running:0,done:0,failed:0,errors:[],warnings:[]});
  window.chrome={
   storage:{onChanged:{addListener:listener=>changedListeners.push(listener)},local:{
    get:async keys=>{if(keys==null)return structuredClone(db);const out={};for(const k of typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys)){if(Object.hasOwn(db,k))out[k]=structuredClone(db[k]);else if(!Array.isArray(keys)&&typeof keys==='object')out[k]=keys[k];}return out;},
    set:async obj=>{Object.assign(db,structuredClone(obj));},remove:async keys=>{for(const k of typeof keys==='string'?[keys]:keys)delete db[k];}
   }},
   permissions:{request:async()=>window.allowPermission},
   tabs:{query:async()=>[{id:1}],get:async()=>({url:'https://reader.example:8443/page'}),sendMessage:async(_id,message)=>{
    if(message.type==='chapterPreview') return {ok:true,pairs};
    if(message.type==='clearChapter') pairs=[];
    if(message.type==='clearCorrections')window.clearCorrectionsCount=(window.clearCorrectionsCount||0)+1;
    if(message.type==='saveSeries') series.glossary=structuredClone(message.glossary);
    if(message.type==='settingsChanged') window.lastSettingsMessage=structuredClone(message.settings);
    return {ok:true,status:status()};
   }},
   runtime:{id:'test',sendMessage:async m=>{
    if(m.type==='setGlobalEnabled'){
     if(window.failGlobalToggle)return {ok:false,error:'Ayar kaydedilemedi.'};
     const oldValue=db['mangaflow.enabled'];
     db['mangaflow.enabled']=m.enabled;
     for(const listener of changedListeners)listener({'mangaflow.enabled':{oldValue,newValue:m.enabled}},'local');
     return {ok:true,enabled:m.enabled};
    }
    if(m.type==='inject')window.injected=true;
    if(m.type==='ollamaProbe')return {ok:!window.failProbe,error:'Ollama kapalı',result:{model:'translategemma:4b',version:'a'.repeat(64)}};
    if(m.type==='claudeProbe'){window.claudeProbeCount++;if(window.holdProbe)await new Promise(resolve=>window.releaseProbe=resolve);window.lastProbeKey=m.key;return window.failClaudeProbe?{ok:false,error:'Claude API anahtarı geçersiz (401)'}:{ok:true,result:{model:m.model||'claude-haiku-5-5',sample:'Seni dinliyorum.'}};}
    return {ok:true,result:{supported:false}};
   }}
  };
 });
 for(const f of ['translation-contract.js','chrome-translator.js'])await page.addScriptTag({path:path.join(__dirname,'..',f)});
 await page.addScriptTag({content:popupScript});
 const savedKey=()=>page.evaluate(()=>window.fakeClaudeKey);
 const keyInLocal=key=>page.evaluate(async key=>JSON.stringify(await chrome.storage.local.get(null)).includes(key),key);
 const button=page.locator('#toggleGemma');await button.waitFor();await page.waitForFunction(()=>document.querySelector('#controls').hidden===false);
 const power=page.locator('#globalToggle');
 assert.equal(await power.getAttribute('aria-pressed'),'true');
 await power.click();
 await page.waitForFunction(()=>!document.querySelector('#globalToggle').disabled&&document.querySelector('#globalToggle').getAttribute('aria-pressed')==='false');
 assert.equal(await page.locator('#controls').isHidden(),true);
 assert.equal(await page.locator('#activate').isHidden(),true);
 assert.equal(await page.evaluate(async()=>(await chrome.storage.local.get('mangaflow.enabled'))['mangaflow.enabled']),false);
 await page.evaluate(()=>window.failGlobalToggle=true);
 await power.click();
 await page.waitForFunction(()=>!document.querySelector('#globalError').hidden);
 assert.equal(await power.getAttribute('aria-pressed'),'false');
 await page.evaluate(()=>window.failGlobalToggle=false);
 await power.click();
 await page.waitForFunction(()=>!document.querySelector('#controls').hidden);
 assert.equal(await power.getAttribute('aria-pressed'),'true');
 console.log('PASS Genel aç/kapat, sayfa kontrollerinin gizlenmesi ve kaydetme hatasından sonra yeniden açma.');
 const styleMatch=page.getByRole('checkbox',{name:/Yazı stilini eşleştir/});
 assert.equal(await styleMatch.isChecked(),true);
 await styleMatch.uncheck();
 await page.waitForFunction(()=>window.lastSettingsMessage?.matchTextStyle===false);
 assert.equal(await page.evaluate(async()=>(await chrome.storage.local.get('mangaflow.settings'))['mangaflow.settings'].matchTextStyle),false);
 await styleMatch.check();
 await page.waitForFunction(()=>window.lastSettingsMessage?.matchTextStyle===true);
 console.log('PASS Yazı stili varsayılan açık, değişiklik yerelde saklanıp sayfaya iletilir.');
 const matchColor=page.getByRole('checkbox',{name:/Yazı rengini eşleştir/});
 assert.equal(await matchColor.isChecked(),true);
 await matchColor.uncheck();
 await page.waitForFunction(()=>window.lastSettingsMessage?.matchTextColor===false);
 assert.equal(await styleMatch.isChecked(),true);
 const fontChoice=page.locator('#overlayFontChoice'),font=page.locator('#overlayFont');
 assert.equal(await fontChoice.inputValue(),'custom');
 assert.equal(await font.inputValue(),'Georgia');
 await fontChoice.selectOption('Bangers');
 await page.waitForFunction(()=>window.lastSettingsMessage?.overlayFont==='Bangers');
 assert.equal(await font.isHidden(),true);
 assert.equal(await page.evaluate(async()=>(await chrome.storage.local.get('mangaflow.settings'))['mangaflow.settings'].overlayFont),'Bangers');
 await fontChoice.selectOption('custom');
 assert.equal(await font.isVisible(),true);
 await font.fill('  Comic Sans MS  ');
 await font.press('Enter');
 await page.waitForFunction(()=>window.lastSettingsMessage?.overlayFont==='Comic Sans MS');
 assert.equal(await font.inputValue(),'Comic Sans MS');
 assert.equal(await page.evaluate(async()=>(await chrome.storage.local.get('mangaflow.settings'))['mangaflow.settings'].overlayFont),'Comic Sans MS');
 await font.fill('');
 await font.press('Tab');
 await page.waitForFunction(()=>window.lastSettingsMessage?.overlayFont==='');
 assert.equal(await fontChoice.inputValue(),'');
 assert.equal(await font.isHidden(),true);
 await fontChoice.selectOption('@system');
 await page.waitForFunction(()=>window.lastSettingsMessage?.overlayFont==='@system');
 assert.equal(await fontChoice.inputValue(),'@system');
 assert.equal(await font.isHidden(),true);
 await fontChoice.selectOption('');
 await page.waitForFunction(()=>window.lastSettingsMessage?.overlayFont==='');
 await matchColor.check();
 await page.waitForFunction(()=>window.lastSettingsMessage?.matchTextColor===true);
 console.log('PASS Renk eşleştirme bağımsız. Önceki yerel font, paket fontu, sistem fontu ve otomatik seçim korunur.');
 await button.click();await page.waitForFunction(()=>document.querySelector('#toggleGemma').getAttribute('aria-pressed')==='true');assert.equal(await page.locator('#translationMode').inputValue(),'ollama');
 await button.click();await page.waitForFunction(()=>document.querySelector('#toggleGemma').getAttribute('aria-pressed')==='false');assert.equal(await page.locator('#translationMode').inputValue(),'opus');
 await page.evaluate(()=>window.failProbe=true);await button.click();await page.waitForFunction(()=>document.querySelector('#gemmaNote').textContent.includes('açılamadı'));assert.equal(await page.locator('#translationMode').inputValue(),'opus');
 console.log('PASS Gemma aç/kapat, önceki OPUS motoruna dönüş ve başarısız açılışı geri alma (sahte Chrome API).');
 const mode=page.locator('#translationMode');
 await mode.selectOption('hybrid');
 await page.waitForFunction(()=>!document.querySelector('#translationMode').disabled&&document.querySelector('#translationMode').value==='opus');
 await page.evaluate(()=>window.failProbe=false);
 await mode.selectOption('hybrid');
 await page.waitForFunction(()=>window.lastSettingsMessage?.translationMode==='hybrid'&&!document.querySelector('#translationMode').disabled);
 assert.equal(await page.locator('#hybridNote').isVisible(),true);
 assert.equal(await page.locator('#quickPreview').isVisible(),false);
 assert.equal(await page.locator('#claudeBox').isVisible(),false);
 assert.equal(await page.locator('#gemmaEnabled').isChecked(),true);
 await button.click();
 await page.waitForFunction(()=>window.lastSettingsMessage?.translationMode==='opus'&&!document.querySelector('#translationMode').disabled);
 assert.equal(await page.evaluate(()=>window.lastSettingsMessage.ollamaEnabled),false);
 console.log('PASS Hibrit seçiminde yerel izin ve model kontrolü, başarısız seçimden dönüş ve kapanış.');
 await mode.selectOption('claude');await page.waitForFunction(()=>!document.querySelector('#claudeBox').hidden);
 await page.evaluate(()=>window.failProbe=false);await button.click();await page.waitForFunction(()=>document.querySelector('#toggleGemma').getAttribute('aria-pressed')==='true');
 await button.click();await page.waitForFunction(()=>document.querySelector('#toggleGemma').getAttribute('aria-pressed')==='false');assert.equal(await mode.inputValue(),'claude');
 console.log('PASS Gemma, Claude üzerinden açılıp kapatıldığında Claude seçimi korunur.');

 const fakeKey=['sk','ant','x'.repeat(24)].join('-');
 await page.locator('#claudeKey').fill(fakeKey);await page.locator('#saveClaude').click();
 await page.waitForFunction(()=>document.querySelector('#claudeNote').textContent.includes('doğrulanamadı'));
 assert.equal(await mode.inputValue(),'claude');assert.ok(!(await page.locator('#claudeNote').innerText()).includes('Claude hazır'));
 assert.equal(await savedKey(),undefined);
 await page.evaluate(()=>{window.fakeClaudeKey='sk-ant-old-key-preserved';});
 await page.locator('#claudeKey').fill(fakeKey+'new');await page.locator('#saveClaude').click();
 await page.waitForFunction(()=>document.querySelector('#claudeNote').textContent.includes('kayıtlı anahtar korunuyor'));
 assert.equal(await savedKey(),'sk-ant-old-key-preserved');
 await page.locator('#claudeKey').fill(fakeKey);
 console.log('PASS Claude sınaması başarısız olunca yeni anahtar kaydedilmez ve OPUS sessizce seçilmez.');

 await page.evaluate(()=>window.failClaudeProbe=false);await page.locator('#saveClaude').click();await page.waitForFunction(()=>document.querySelector('#claudeNote').textContent.includes('Claude hazır'));
 assert.equal(await mode.inputValue(),'claude');await page.screenshot({path:path.join(__dirname,'gemma-ui-on.png'),fullPage:true});
 assert.equal(await savedKey(),fakeKey);assert.equal(await keyInLocal(fakeKey),false);
 assert.ok(await page.evaluate(async()=>(await chrome.storage.local.get('mangaflow.claudeKeyVerified'))['mangaflow.claudeKeyVerified']>0));
 console.log('PASS Kaydedilmiş sahte anahtarla başarılı sınama Claude motorunu seçer; anahtar chrome.storage.local içine yazılmaz.');

 await page.evaluate(()=>window.holdProbe=true);
 await page.locator('#claudeKey').fill(fakeKey+'late');
 await page.locator('#saveClaude').click();
 await page.waitForFunction(()=>!!window.releaseProbe);
 await mode.selectOption('opus');
 await page.evaluate(()=>{window.holdProbe=false;window.releaseProbe();});
 await page.waitForFunction(()=>!document.querySelector('#saveClaude').disabled);
 assert.equal(await mode.inputValue(),'opus');
 assert.equal(await savedKey(),fakeKey);
 await mode.selectOption('claude');
 console.log('PASS Geç gelen sınama sonucu OPUS seçimini veya anahtarı değiştirmedi.');
 await page.locator('summary').filter({hasText:'Bölüm hafızası'}).click();
 assert.equal(await page.locator('#chapterMemory').isChecked(),false);
 assert.equal(await page.locator('#memoryDepth').inputValue(),'6');
 await page.locator('#chapterMemory').check();
 await page.locator('#memoryDepth').selectOption('12');
 await page.waitForFunction(()=>window.lastSettingsMessage?.memoryDepth===12);
 await page.locator('#memoryView summary').click();
 await page.getByText('Anahtarı bul!',{exact:true}).waitFor();
 await page.locator('#clearChapter').click();
 await page.getByText('Henüz doğrulanmış konuşma yok.').waitFor();
 await page.locator('summary').filter({hasText:'İsimler ve terimler'}).click();
 await page.locator('#seriesGlossary').fill('Jinwoo = Jinwoo');
 await page.locator('#saveSeries').click();
 await page.getByText('Seri sözlüğü kaydedildi.').waitFor();
 assert.equal(await page.locator('#glossary').inputValue(),'');
 await page.locator('#seriesGlossary').fill('');
 await page.locator('#saveSeries').click();
 await page.getByText('Seri sözlüğü temizlendi.').waitFor();
 console.log('PASS Hafıza seçimi, derinlik, önizleme ve temizleme. Seri sözlüğü genel ayarı değiştirmedi.');
 await page.locator('#clearCorrections').click();await page.waitForFunction(()=>document.querySelector('#correctionNote').textContent.includes('silindi'));
 assert.equal(await page.evaluate(()=>window.clearCorrectionsCount),1);
 console.log('PASS Kalıcı elle düzeltmeler, bölüm ve görsel önbelleğinden ayrı komutla temizlenir.');
 await page.locator('#removeClaude').click();await page.waitForFunction(()=>document.querySelector('#translationMode').value==='opus');
 await mode.selectOption('claude');await page.waitForFunction(()=>!document.querySelector('#claudeBox').hidden);
 await page.evaluate(()=>window.allowPermission=false);await page.locator('#claudeKey').fill(fakeKey);const probesBefore=await page.evaluate(()=>window.claudeProbeCount);
 await page.locator('#saveClaude').click();await page.waitForFunction(()=>document.querySelector('#claudeNote').textContent.includes('verilmedi'));
 assert.equal(await savedKey(),undefined);
 assert.equal(await page.evaluate(()=>window.claudeProbeCount),probesBefore);
 console.log('PASS Erişim izni reddedilirse anahtar saklanmaz ve sınama yapılmaz.');
 await page.evaluate(()=>document.querySelector('#activate').click());
 await page.waitForFunction(()=>document.querySelector('#permNote').textContent.includes('İzin verilmedi'));
 assert.equal(await page.evaluate(()=>!!window.injected),false);
 assert.equal(await page.evaluate(async()=>Object.hasOwn(await chrome.storage.local.get('mangaflow.readerOrigins'),'mangaflow.readerOrigins')),false);
 console.log('PASS Site izni reddedilince eklenti çalıştırılmadı ve site kaydedilmedi.');
 const text=await page.evaluate(()=>{renderProgress({total:3,done:2,partial:1});return document.querySelector('#progressText').textContent;});
 assert.match(text,/1 kısmi/);
 assert.doesNotMatch(text,/hazır/);
 console.log('PASS Eksik çeviri menüde kısmi gösterildi.');
 }finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
