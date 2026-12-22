const { chromium } = require('playwright');
const { createCanvas } = require('@napi-rs/canvas');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { guard, closeServer } = require('./test-guard.cjs');

const watch = guard('test:toggle', 6);

const ENABLED = 'mangaflow.enabled';
const SETTINGS = 'mangaflow.settings';
const LOCAL_SITE = 'http://127.0.0.1/*';
const source = path.resolve(__dirname, '..');

function makeImage(pathname) {
  const canvas = createCanvas(800, 600), draw = canvas.getContext('2d');
  draw.fillStyle = 'white';
  draw.fillRect(0, 0, 800, 600);
  draw.fillStyle = 'black';
  draw.font = 'bold 38px Arial';
  draw.fillText('HELLO, MY FRIEND!', 80, 125);
  // Each path gets different bytes to force fresh OCR for the pending task.
  draw.fillText(pathname, 80, 220);
  return canvas.toBuffer('image/png');
}

// Replace only the offscreen model handlers in the temporary extension. The test
// exercises the real popup, service worker, tab scripts, storage and overlays.
const fakeOffscreen = `
const pendingImage = 'data:image/png;base64,${makeImage('/pending.png').toString('base64')}';
const multiBatchImages = new Set(${JSON.stringify(['/comics/scroll/chapter/1.png','/comics/mix/chapter/1.png']
  .map(name=>'data:image/png;base64,'+makeImage(name).toString('base64')))});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== 'engine') return false;
  const contract = globalThis.MangaFlowTranslation;
  if (message.op === 'ocr') {
    if (message.data === pendingImage) {
      void chrome.runtime.sendMessage({type: 'fixtureOcrStarted'}).catch(() => {});
      return true;
    }
    const lines=multiBatchImages.has(message.data) ? Array.from({length:34},(_,i)=>({
      text:'HELLO, MY FRIEND!', confidence:98,
      box:{x:15+(i%5)*150,y:20+Math.floor(i/5)*80,w:130,h:14}
    })) : [
      {text: 'HELLO, MY FRIEND!', confidence: 98, box: {x: 80, y: 80, w: 340, h: 44}}
    ];
    reply({ok: true, result: {width: 800, height: 600, lines}});
    return false;
  }
  if (message.op === 'translate') {
    reply({ok: true, result: {engine: contract.OPUS, warnings: [], metrics: {},
      translations: message.request.balloons.map(() => 'Merhaba dostum!')}});
  } else if (message.op === 'describe') {
    reply({ok: true, result: {engine: contract.OPUS, warnings: []}});
  } else {
    reply({ok: true, result: message.op === 'state' ? 'Test motoru hazır' : true});
  }
  return false;
});
`;

async function prepareExtension(directory) {
  const ignored = new Set(['.git', 'node_modules', 'tools', 'dist', '.cache', 'models', 'vendor']);
  await fs.cp(source, directory, {recursive: true, filter: file => !path.relative(source, file).split(path.sep).some(part => ignored.has(part))});
  const manifestFile = path.join(directory, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  // Normal registration intentionally excludes loopback. Register the same tab
  // scripts on the private test server through this fixture's manifest.
  manifest.host_permissions = [LOCAL_SITE, 'https://api.anthropic.com/*'];
  // Only this disposable extension intercepts the Claude transport. No paid requests.
  const worker = path.join(directory, 'service-worker.js');
  const workerCode = await fs.readFile(worker, 'utf8');
  assert.ok(workerCode.includes('new ClaudeClient(undefined,'));
  await fs.writeFile(worker,workerCode.replace('new ClaudeClient(undefined,',`new ClaudeClient(async (_,opts)=>{
    const body=JSON.parse(opts.body), input=JSON.parse(body.messages[0].content[0].text);
    (globalThis.fixtureCalls??=[]).push(input);
    if(globalThis.fixtureHold){
      globalThis.fixtureHold=false;
      await new Promise((resolve,reject)=>{
        const abort=()=>{globalThis.fixtureAborted=true;reject(opts.signal.reason);};
        opts.signal.addEventListener('abort',abort,{once:true});
        globalThis.fixtureRelease=()=>{
          opts.signal.removeEventListener('abort',abort);
          delete globalThis.fixtureRelease;
          resolve();
        };
      });
    }
    if(opts.headers['x-api-key']==='fixture-invalid')
      return Response.json({type:'error',error:{type:'authentication_error',message:'fixture invalid'}},{status:401});
    if(globalThis.fixtureFail)return Response.json({type:'error',error:{type:'api_error',message:'fixture failure'}},{status:500});
    const omitFirst=globalThis.fixtureOmitFirst;
    globalThis.fixtureOmitFirst=false;
    const translations=input.balloons.slice(omitFirst ? 1 : 0).map(b=>({id:b.id,text:'Merhaba dostum!'}));
    return Response.json({content:[{type:'text',text:JSON.stringify({translations})}]});
  },`));
  manifest.content_scripts = [];
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await fs.writeFile(path.join(directory, 'offscreen.js'), fakeOffscreen);
}

async function startSite() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname.endsWith('.png')) {
      response.setHeader('Content-Type', 'image/png');
      response.end(makeImage(url.pathname));
      return;
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><html><body><img src="${url.pathname}.png" width="800" height="600"></body></html>`);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return server;
}

const expectTranslation = page => page.getByText('Merhaba dostum!', {exact: true}).waitFor({timeout: 15000});
const expectNoOverlay = page => page.locator('#mangaflow-root').waitFor({state: 'detached', timeout: 15000});

async function waitForToggle(popup, enabled) {
  await popup.waitForFunction(value => {
    const button = document.getElementById('globalToggle');
    return button && !button.disabled && button.getAttribute('aria-pressed') === String(value);
  }, enabled);
}

async function offscreenCount(popup) {
  return popup.evaluate(async () => (await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT']})).length);
}

async function main() {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mangaflow-global-toggle-'));
  let browser, server;
  try {
    const extension = path.join(work, 'extension');
    await prepareExtension(extension);
    server = await startSite();
    const site = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launchPersistentContext(path.join(work, 'profile'), {
      channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    browser.on('weberror', error => console.error('Sayfa hatası:', error.error().message));
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const popup = await browser.newPage();
    await popup.goto(new URL('popup/popup.html', worker.url()).href);
    await waitForToggle(popup, true);
    const beforeOptIn = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    assert.deepEqual(beforeOptIn, []);
    const unlisted = await browser.newPage();
    await unlisted.goto(site + '/not-enabled');
    await expectNoOverlay(unlisted);
    await unlisted.close();
    await worker.evaluate(origin => chrome.storage.local.set({'mangaflow.readerOrigins':[origin]}), site);
    const registered = await worker.evaluate(async()=>{
      for(let i=0;i<100;i++){
        const scripts=await chrome.scripting.getRegisteredContentScripts();
        if(scripts.some(s=>s.id==='mangaflow-sites')) return scripts;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw Error('Okuma sitesi kaydı oluşmadı.');
    });
    assert.deepEqual(registered.flatMap(s => s.matches), ['http://127.0.0.1/*']);
    console.log('PASS Eski geniş izin tek başına sayfayı etkinleştirmez; yalnızca açıkça kaydedilen okuma kökeni otomatikleşir.');
    const secondSite = await startSite();
    try {
      const outside = await browser.newPage();
      await outside.goto('http://127.0.0.1:'+secondSite.address().port+'/wrong-port');
      await outside.waitForTimeout(1000);
      assert.equal(await outside.locator('#mangaflow-root').count(),0);
      await outside.close();
      console.log('PASS Aynı sunucunun izin verilmeyen portunda çeviri başlamaz.');
    } finally { await closeServer(secondSite); }
    const openTab = async pathname => {
      const tab = await browser.newPage();
      await tab.goto(site + pathname);
      return tab;
    };
    const first = await openTab('/first');
    const second = await openTab('/second');
    await Promise.all([expectTranslation(first), expectTranslation(second)]).catch(async error => {
      const debug = await worker.evaluate(async urls => {
        const tabs = (await chrome.tabs.query({})).filter(tab => urls.includes(tab.url));
        return Promise.all(tabs.map(tab => chrome.tabs.sendMessage(tab.id, {type: 'getStatus'}).catch(error => error.message)));
      }, [first.url(), second.url()]);
      console.error('Sekme durumları:', JSON.stringify(debug));
      throw error;
    });
    assert.equal(await offscreenCount(popup), 1);
    console.log('PASS Varsayılan açık; iki farklı sekmenin çevirisi görünür.');

    const denied = await worker.evaluate(async url => {
      const tab = (await chrome.tabs.query({})).find(entry => entry.url === url);
      const [response] = await chrome.scripting.executeScript({target: {tabId: tab.id},
        func: () => chrome.runtime.sendMessage({type: 'setGlobalEnabled', enabled: false})});
      return response.result;
    }, first.url());
    assert.equal(denied?.ok, false);
    assert.notEqual(await popup.evaluate(async key => (await chrome.storage.local.get(key))[key], ENABLED), false);
    console.log('PASS Bir sayfada çalışan içerik betiği genel anahtarı değiştiremez.');

    await popup.evaluate(() => chrome.runtime.onMessage.addListener(message => {
      if (message.type === 'fixtureOcrStarted') window.fixtureOcrStarted = true;
    }));
    const pending = await openTab('/pending');
    await popup.waitForFunction(() => window.fixtureOcrStarted === true);
    await popup.locator('#globalToggle').click();
    await waitForToggle(popup, false);
    await Promise.all([expectNoOverlay(first), expectNoOverlay(second), expectNoOverlay(pending)]);
    assert.equal(await offscreenCount(popup), 0);
    console.log('PASS Genel kapatma iki sekmenin kutularını kaldırır ve süren OCR belgesini kapatır.');

    await popup.reload();
    await waitForToggle(popup, false);
    const whileDisabled = await openTab('/opened-while-disabled');
    await expectNoOverlay(whileDisabled);
    assert.equal(await popup.evaluate(async key => (await chrome.storage.local.get(key))[key], ENABLED), false);
    const blockedRequest = await popup.evaluate(() => chrome.runtime.sendMessage({type: 'engine', op: 'warmupOcr'}));
    assert.equal(blockedRequest.ok, false);
    assert.match(blockedRequest.error, /kapalı/i);
    assert.equal(await offscreenCount(popup), 0);
    console.log('PASS Kapalı durum menü yenilemesinde ve yeni sekmede korunur; motor isteği engellenir.');

    await pending.locator('img').evaluate(img => { img.src = '/resumed.png'; });
    await popup.locator('#globalToggle').click();
    await waitForToggle(popup, true);
    await Promise.all([first, second, pending, whileDisabled].map(expectTranslation));
    assert.equal(await offscreenCount(popup), 1);
    console.log('PASS Yeniden açınca önceden açık sekmeler ve kapalıyken açılan sekme çeviriye döner.');
    // Açık kalan sekmeler de Claude'a geçince istek gönderir; geç gelen istek aşağıdaki "son istek" denetimlerini şaşırtır.
    await Promise.all([first, second, pending, whileDisabled].map(tab => tab.close()));
    await worker.evaluate(()=>chrome.storage.local.set({
      'mangaflow.settings':{translationMode:'claude',chapterMemory:true,memoryDepth:6,autoTranslate:true},
      'mangaflow.claudeKey':'fixture'
    }));
    const reader = await openTab('/comics/alpha/chapter/1');
    await expectTranslation(reader);
    const calls = () => worker.evaluate(()=>globalThis.fixtureCalls);
    const tabId = await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,reader.url());
    const send = message => worker.evaluate(({tabId,message})=>chrome.tabs.sendMessage(tabId,message),{tabId,message});
    const append = async (name, count) => {
      await reader.evaluate(name=>{
        const img = new Image(800,600);
        img.src = '/' + name + '.png';
        document.body.append(img);
        img.scrollIntoView();
      },name);
      await reader.waitForFunction(n=>document.querySelectorAll('#mangaflow-root > div').length===n,count,{timeout:15000});
    };
    assert.equal((await calls())[0].previous_dialogue,undefined);
    await reader.evaluate(()=>history.replaceState({},'',location.pathname+'?page=2#panel9'));
    await append('two',2);
    assert.equal((await calls()).at(-1).previous_dialogue[0].tr,'Merhaba dostum!');
    assert.equal((await send({type:'chapterPreview'})).pairs.length,2);
    await send({type:'clearChapter'});
    await append('three',3);
    assert.equal((await calls()).at(-1).previous_dialogue,undefined);
    console.log('PASS Geçmiş Claude isteğine taşındı. Sayfa konumu ve elle temizleme doğrulandı.');
    // Same document, new chapter without removing old images.
    await reader.evaluate(()=>history.pushState({},'','/comics/alpha/chapter/2'));
    await append('four',4);
    assert.equal((await calls()).at(-1).previous_dialogue,undefined);
    const {series}= (await send({type:'getStatus'})).status;
    assert.equal(series.label,'alpha');
    assert.equal((await send({type:'getStatus'})).status.total,1);

    assert.ok((await send({type:'saveSeries',key:series.key,glossary:{Jinwoo:'Jinwoo'}})).ok);
    await reader.close();
    const same = await openTab('/comics/alpha/chapter/3');
    await expectTranslation(same);
    assert.equal((await calls()).at(-1).glossary.Jinwoo,'Jinwoo',
      'Seri sözlüğü son istekte yok. İsteklerin sözlükleri: '+JSON.stringify((await calls()).map(call=>call.glossary)));
    const other = await openTab('/comics/beta/chapter/1');
    await expectTranslation(other);
    assert.equal((await calls()).at(-1).glossary.Jinwoo,undefined);
    assert.equal((await calls()).at(-1).previous_dialogue,undefined);
    console.log('PASS Seri sözlüğü sonraki bölüme aktarıldı. Diğer seri ve yeni bölümün konuşmaları ayrı kaldı.');

    const otherTab = await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,other.url());
    const sendOther = message => worker.evaluate(({tabId,message})=>chrome.tabs.sendMessage(tabId,message),{tabId:otherTab,message});
    const count = async () => (await calls()).length;
    const settle = async ms => { await other.mouse.wheel(0,40); await other.waitForTimeout(ms); await other.mouse.wheel(0,-40); };
    let before = await count();
    assert.ok((await sendOther({type:'clearCache'})).ok);
    await settle(2500);
    assert.equal(await count(), before, 'Önbellek temizliği Claude isteğini kendiliğinden yeniden başlattı.');
    assert.ok((await sendOther({type:'getStatus'})).status.warnings.some(w=>/Önbellek temizlendi/.test(w)));
    await sendOther({type:'translateNow'});
    await expectTranslation(other);
    assert.equal(await count(), before + 1);
    console.log('PASS Claude modunda önbellek temizliği ücretli isteği kendiliğinden tekrarlamaz; elle çeviri yeniden başlatır.');

    await worker.evaluate(()=>{ globalThis.fixtureFail = true; });
    before = await count();
    await other.evaluate(()=>{ const img = new Image(800,600); img.src = '/fails.png'; document.body.append(img); img.scrollIntoView(); });
    await other.waitForFunction(()=>true);
    for (let i = 0; i < 100 && await count() === before; i++) await other.waitForTimeout(100);
    assert.equal(await count(), before + 1);
    await settle(600);
    await other.evaluate(()=>document.querySelector('img[src="/fails.png"]').remove());
    await settle(500);
    await other.evaluate(()=>{const img=new Image(800,600);img.src='/fails.png';document.body.append(img);img.scrollIntoView();});
    await settle(7500);
    assert.equal(await count(), before + 1, 'Başarısız Claude isteği kendiliğinden yeniden gönderildi.');
    assert.ok((await sendOther({type:'getStatus'})).status.warnings.some(w=>/Claude çevirisi tamamlanamadı/.test(w)));
    console.log('PASS Başarısız Claude isteği otomatik olarak yeniden gönderilmez.');

    await worker.evaluate(()=>{ globalThis.fixtureFail=false; });
    const channel = async page => {
      const id=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,page.url());
      return message=>worker.evaluate(({id,message})=>chrome.tabs.sendMessage(id,message),{id,message});
    };
    const waitFor = async (page, predicate) => {
      for (let i=0;i<150;i++) {
        if (await predicate()) return;
        await page.waitForTimeout(100);
      }
      throw Error('Beklenen test durumu oluşmadı.');
    };
    const setSettings = patch => worker.evaluate(async ({key,patch})=>{
      const stored=await chrome.storage.local.get(key);
      await chrome.storage.local.set({[key]:{...stored[key],...patch}});
    },{key:SETTINGS,patch});
    // Eski sürümün yazdığı yere yazar; servis çalışanı ilk okumada anahtarı eklentiye özel depoya taşır.
    const setKey = key => worker.evaluate(key=>chrome.storage.local.set({
      'mangaflow.claudeKey':key,
      ...(key==='fixture-valid' ? {'mangaflow.claudeKeyVerified':crypto.randomUUID()} : {})
    }),key);
    const holdNext = () => worker.evaluate(()=>{globalThis.fixtureHold=true;globalThis.fixtureAborted=false;});
    const waitForHold = page => waitFor(page,()=>worker.evaluate(()=>!!globalThis.fixtureRelease));
    const releaseHeld = () => worker.evaluate(()=>globalThis.fixtureRelease());
    const showImage = (page, name) => page.evaluate(name=>{
      const img=new Image(800,600);
      img.src='/'+name+'.png';
      document.body.append(img);
      img.scrollIntoView();
    },name);

    const paused=await openTab('/comics/paused/chapter/1');
    await expectTranslation(paused);
    const sendPaused=await channel(paused);
    assert.ok((await sendPaused({type:'clearCache'})).ok);

    // Anahtar eklentiye özel IndexedDB deposundadır (claude-key-store.js); eski chrome.storage.local yeri de temizlenir.
    await worker.evaluate(()=>new Promise((resolve,reject)=>{
      const open=indexedDB.open('mangaceviri-secrets',1);
      open.onupgradeneeded=()=>open.result.createObjectStore('kv');
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result,tx=db.transaction('kv','readwrite');
        tx.objectStore('kv').delete('claudeKey');
        tx.oncomplete=()=>{db.close();resolve();};
        tx.onerror=()=>{db.close();reject(tx.error);};
      };
    }).then(()=>chrome.storage.local.remove(['mangaflow.claudeKey','mangaflow.claudeKeyVerified'])));
    const missing=await openTab('/comics/missing-key/chapter/1');
    const sendMissing=await channel(missing);
    await waitFor(missing,async()=>{try{return (await sendMissing({type:'getStatus'})).status.failed===1;}catch{return false;}});
    before=await count();
    await setKey('fixture-valid');
    await expectTranslation(missing);
    assert.equal(await count(),before+1);
    const stillPaused=(await sendPaused({type:'getStatus'})).status;
    assert.equal(stillPaused.done,0);
    assert.ok(stillPaused.warnings.some(w=>w.includes('Önbellek temizlendi')));
    assert.equal((await sendOther({type:'getStatus'})).status.failed,1);
    await missing.close();

    await setKey('fixture-invalid');
    const invalid=await openTab('/comics/invalid-key/chapter/1');
    const sendInvalid=await channel(invalid);
    await waitFor(invalid,async()=>{try{return (await sendInvalid({type:'getStatus'})).status.failed===1;}catch{return false;}});
    assert.ok((await sendInvalid({type:'getStatus'})).status.warnings.some(w=>w.includes('anahtarı geçersiz')));
    await setKey('fixture-valid');
    await expectTranslation(invalid);
    await invalid.close();

    await holdNext();
    const sameKeyTab=await openTab('/comics/same-key/chapter/1');
    await waitForHold(sameKeyTab);
    await worker.evaluate(()=>chrome.storage.local.set({'mangaflow.claudeKeyVerified':crypto.randomUUID()}));
    await sameKeyTab.waitForTimeout(250);
    assert.equal(await worker.evaluate(()=>globalThis.fixtureAborted),false);
    await releaseHeld();
    await expectTranslation(sameKeyTab);
    await sameKeyTab.close();
    console.log('PASS Aynı anahtar yeniden sınandığında devam eden istek korunur.');

    await setKey('fixture-invalid');
    await holdNext();
    const stale=await openTab('/comics/stale-key/chapter/1');
    await waitForHold(stale);
    before=await count();
    await setKey('fixture-valid');
    await waitFor(stale,()=>worker.evaluate(()=>globalThis.fixtureAborted));
    await releaseHeld();
    const sendStale=await channel(stale);
    await waitFor(stale,async()=>(await sendStale({type:'getStatus'})).status.failed===1);
    assert.equal(await count(),before,'İptal edilen ücretli istek kendiliğinden tekrarlanmamalı');
    await sendStale({type:'translateNow'});
    await expectTranslation(stale);
    assert.equal(await count(),before+1);
    await stale.close();
    console.log('PASS Doğrulanan anahtar eksik ve eski geçersiz anahtar engellerini kaldırır. Diğer hata ve önbellek beklemeleri korunur.');

    await holdNext();
    before=await count();
    const scroll=await openTab('/comics/scroll/chapter/1');
    const sendScroll=await channel(scroll);
    await waitForHold(scroll);
    assert.equal((await calls()).at(-1).balloons.length,32);
    const source=await scroll.locator('img').getAttribute('src');
    await scroll.evaluate(()=>{
      const spacer=document.createElement('div');
      spacer.style.height='10000px';
      document.body.append(spacer);
      window.scrollTo(0,10000);
    });
    await scroll.waitForTimeout(350);
    assert.equal(await worker.evaluate(()=>globalThis.fixtureAborted),false);
    await scroll.locator('img').evaluate(img=>img.remove());
    await waitFor(scroll,async()=>(await sendScroll({type:'getStatus'})).status.total===0);
    assert.equal(await worker.evaluate(()=>globalThis.fixtureAborted),false);
    await releaseHeld();
    await waitFor(scroll,async()=>(await sendScroll({type:'getStatus'})).status.running===0);
    assert.equal(await count(),before+1,'Ekrandan çıkan görsel sonraki paketi başlattı.');
    await scroll.evaluate(src=>{
      const img=new Image(800,600);
      img.src=src;
      document.body.prepend(img);
      img.scrollIntoView();
    },source);
    await waitFor(scroll,async()=>(await sendScroll({type:'getStatus'})).status.done===1);
    assert.deepEqual((await calls()).slice(before).map(call=>call.balloons.length),[32,2],
      'Sanal okuyucuda görsel dönünce yalnız gönderilmemiş paket işlenmeliydi.');
    await scroll.close();
    console.log('PASS Kaydırma ve DOM kaldırma başlamış Claude isteğini iptal etmez. Sonraki paket görsel geri dönene kadar bekler.');

    await worker.evaluate(()=>{globalThis.fixtureOmitFirst=true;});
    before=await count();
    const mixed=await openTab('/comics/mix/chapter/1');
    const sendMixed=await channel(mixed);
    await waitFor(mixed,async()=>{try{return (await sendMixed({type:'getStatus'})).status.partial===1;}catch{return false;}});
    const mixedSource=await mixed.locator('img').getAttribute('src');
    const missingBalloon=(await calls())[before].balloons[0].id;
    assert.deepEqual((await calls()).slice(before).map(call=>call.balloons.length),[32,2]);
    await setKey('fixture-valid');
    await mixed.waitForTimeout(350);
    assert.equal((await sendMixed({type:'getStatus'})).status.partial,1);
    assert.equal(await count(),before+2);
    await mixed.evaluate(()=>{
      const img=new Image(800,600);
      img.src='/mixed-context.png';
      document.body.prepend(img);
      img.scrollIntoView();
    });
    await waitFor(mixed,async()=>(await sendMixed({type:'getStatus'})).status.done===1);
    before=await count();
    assert.ok((await sendMixed({type:'translateNow'})).ok);
    await waitFor(mixed,async()=>(await sendMixed({type:'getStatus'})).status.done===2);
    const retry=(await calls()).slice(before);
    assert.equal(retry.length,1);
    assert.deepEqual(retry[0].balloons.map(b=>b.id),[missingBalloon]);
    assert.equal(retry[0].previous_dialogue.length,1);
    await mixed.locator('img').last().evaluate(img=>img.remove());
    await waitFor(mixed,async()=>(await sendMixed({type:'getStatus'})).status.total===1);
    await mixed.evaluate(src=>{
      const img=new Image(800,600);
      img.src=src;
      document.body.append(img);
      img.scrollIntoView();
    },mixedSource);
    await waitFor(mixed,async()=>(await sendMixed({type:'getStatus'})).status.done===2);
    assert.equal(await count(),before+1);
    await mixed.close();
    console.log('PASS Anahtar sınaması kısmi beklemeyi kaldırmaz. Elle tamamlanan karışık bağlamlı görsel DOM dönüşünde yeniden ücretlenmez.');

    await setSettings({chapterMemory:true,memoryDepth:12});
    const memoryPage=await openTab('/comics/live-memory/chapter/1');
    await expectTranslation(memoryPage);
    const sendMemory=await channel(memoryPage);
    const waitDone = done => waitFor(memoryPage,async()=>(await sendMemory({type:'getStatus'})).status.done===done);
    for (let i=2;i<=5;i++) {
      await showImage(memoryPage,'memory-page-'+i);
      await waitDone(i);
    }
    assert.equal((await calls()).at(-1).previous_dialogue.length,4);
    before=await count();
    await setSettings({memoryDepth:3});
    await waitFor(memoryPage,async()=>(await sendMemory({type:'getStatus'})).status.settings.memoryDepth===3);
    assert.equal(await count(),before);
    await showImage(memoryPage,'memory-depth-three');
    await waitDone(6);
    assert.equal((await calls()).at(-1).previous_dialogue.length,3);

    await holdNext();
    await showImage(memoryPage,'memory-old-job');
    await waitForHold(memoryPage);
    before=await count();
    await setSettings({chapterMemory:false});
    await waitFor(memoryPage,async()=>!(await sendMemory({type:'getStatus'})).status.settings.chapterMemory);
    await releaseHeld();
    await waitDone(7);
    assert.equal(await count(),before);
    await showImage(memoryPage,'memory-off');
    await waitDone(8);
    assert.equal((await calls()).at(-1).previous_dialogue,undefined);

    await setSettings({chapterMemory:true});
    await waitFor(memoryPage,async()=>(await sendMemory({type:'getStatus'})).status.settings.chapterMemory);
    await showImage(memoryPage,'memory-on');
    await waitDone(9);
    assert.equal((await calls()).at(-1).previous_dialogue,undefined);
    await showImage(memoryPage,'memory-next');
    await waitDone(10);
    assert.equal((await calls()).at(-1).previous_dialogue.length,1);
    console.log('PASS Derinlik ve açma/kapatma sonraki Claude isteğine yansır. Eski iş yeniden ücretlenmez veya önceki bölümü geri getirmez.');
  } catch (error) {
    watch.failed(error);
    process.exitCode = 1;
  } finally {
    try {
      await browser?.close();
    } finally {
      if (server) await closeServer(server);
      // Only the temporary fixture created by this run may be removed.
      const temp = await fs.realpath(os.tmpdir()), resolved = await fs.realpath(work);
      if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('mangaflow-global-toggle-')) {
        await fs.rm(resolved, {recursive: true, force: true, maxRetries: 3});
      }
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
