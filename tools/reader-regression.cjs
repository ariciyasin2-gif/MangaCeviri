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
const pendingImage='not-a-real-image';
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== 'engine') return false;
  const contract = globalThis.MangaFlowTranslation;
  if (message.op === 'ocr') {
    if (message.data === pendingImage) return false;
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
    const translations=input.balloons.map(b=>({id:b.id,text:'Merhaba dostum!'}));
    return Response.json({content:[{type:'text',text:JSON.stringify({translations})}]});
  })`));
  manifest.content_scripts = [{matches: [LOCAL_SITE], run_at: 'document_idle',
    js: ['english-words.js', 'translation-contract.js', 'chrome-translator.js', 'manga-fonts.js', 'font-matcher.js', 'overlay-renderer.js', 'hybrid-translator.js','chapter-memory.js','content-store.js', 'content.js']}];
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

    const tabId = await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,first.url());
    const send = m => worker.evaluate(({tabId,m})=>chrome.tabs.sendMessage(tabId,m),{tabId,m});
    const state=async()=> (await send({type:'getStatus'})).status;
    const change = settings => send({type:'settingsChanged',settings});
    await change({autoTranslate:false,showOriginal:true});
    await change({autoTranslate:false,showOriginal:false,fontScale:1.3,readingDirection:'rtl'});
    const next=await send({type:'translateNow'});
    assert.equal(next.ok,true,JSON.stringify(next));
    await expectTranslation(first).catch(async e=>{console.error(await state());throw e;});
    const count=()=>first.locator('#mangaflow-root > div').count();
    const append=async path=>{
      await first.evaluate(async path=>{
        const img=new Image(800,600);
        img.src=path;
        document.body.append(img);
        await img.decode();
        img.scrollIntoView();
      },path);
    };
    await append('/added.png');
    await first.waitForTimeout(1850);
    assert.equal(await count(),1);
    assert.equal((await state()).done,1);
    await send({type:'translateNow'});
    await first.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length===2,null,{timeout:9000});
    console.log('PASS Tek seferlik komut sonradan eklenen görseli atladı, yeni komut çevirdi.');
    const layer=first.locator('#mangaflow-root > div > div').first();
    await layer.dispatchEvent('dblclick');
    const editor=first.locator('#mangaflow-root [contenteditable=true], #mangaflow-root [contenteditable=plaintext-only]').first();
    await editor.fill('Yerel düzeltme');
    await editor.press('Enter');
    await first.getByText('Yerel düzeltme',{exact:true}).waitFor({timeout:3000});
    await first.reload();
    await first.getByText('Yerel düzeltme',{exact:true}).waitFor({timeout:6000});
    assert.ok((await send({type:'clearCorrections'})).ok);
    await first.reload();
    await expectTranslation(first);
    console.log('PASS Elle düzeltme yenilemede korundu ve siteye özel silinebildi.');
    const set=translationMode=>worker.evaluate(translationMode=>chrome.storage.local.set({
      'mangaflow.settings':{translationMode,autoTranslate:true},'mangaflow.claudeKey':'fixture'
    }),translationMode);
    await set('claude');
    await second.waitForFunction(()=>document.querySelector('#mangaflow-root div[title]'));
    const checkMode=async mode=>{
      for (let i=0;i<100;i++) {
        const infos=await worker.evaluate(async site=>Promise.all((await chrome.tabs.query({})).filter(t=>t.url?.startsWith(site)).map(t=>chrome.tabs.sendMessage(t.id,{type:'getStatus'}).then(x=>x.status))),site);
        if(infos.length===2 && infos.every(s=>s.settings.translationMode===mode && s.done===1 && s.lastEngine===mode))return;
        if (i===99) throw Error(JSON.stringify(infos));
        await first.waitForTimeout(80);
      }
    };
    await checkMode('claude');
    const calls=()=>worker.evaluate(()=>globalThis.fixtureCalls?.length||0);
    const before=await calls();
    assert.ok(before>=2);
    await set('opus');
    await checkMode('opus');
    await append('/post-switch.png');
    await first.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length===2,null,{timeout:9000});
    assert.equal(await calls(),before);
    console.log('PASS İki sekmede Claude → OPUS geçişi ve sonrasında sıfır Claude isteği.');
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
