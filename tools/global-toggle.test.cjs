const { chromium } = require('playwright');
const { createCanvas } = require('@napi-rs/canvas');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ENABLED = 'mangaflow.enabled';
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
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== 'engine') return false;
  const contract = globalThis.MangaFlowTranslation;
  if (message.op === 'ocr') {
    if (message.data === pendingImage) {
      void chrome.runtime.sendMessage({type: 'fixtureOcrStarted'}).catch(() => {});
      return true;
    }
    reply({ok: true, result: {width: 800, height: 600, lines: [
      {text: 'HELLO, MY FRIEND!', confidence: 98, box: {x: 80, y: 80, w: 340, h: 44}}
    ]}});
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
  assert.ok(workerCode.includes('new ClaudeClient()'));
  await fs.writeFile(worker,workerCode.replace('new ClaudeClient()',`new ClaudeClient(async (_,opts)=>{
    const body=JSON.parse(opts.body), input=JSON.parse(body.messages[0].content[0].text);
    (globalThis.fixtureCalls??=[]).push(input);
    if(globalThis.fixtureFail)return Response.json({type:'error',error:{type:'api_error',message:'fixture failure'}},{status:500});
    const translations=input.balloons.map(b=>({id:b.id,text:'Merhaba dostum!'}));
    return Response.json({content:[{type:'text',text:JSON.stringify({translations})}]});
  })`));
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
    } finally { await new Promise(resolve=>secondSite.close(resolve)); }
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
    assert.equal((await calls()).at(-1).glossary.Jinwoo,'Jinwoo');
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
  } finally {
    try {
      await browser?.close();
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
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
