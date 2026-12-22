const { chromium } = require('playwright');
const { createCanvas } = require('@napi-rs/canvas');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { guard, closeServer } = require('./test-guard.cjs');

const watch = guard('test:reader', 6);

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

// Aynı adres ve boyutta önce yazısız yer tutucu, sonra gerçek sayfa veren okuyucu.
function makePlaceholder() {
  const canvas = createCanvas(800, 600), draw = canvas.getContext('2d');
  draw.fillStyle = '#dddddd';
  draw.fillRect(0, 0, 800, 600);
  return canvas.toBuffer('image/png');
}
// Sınama sunucusunun değiştirilebilir davranışı: yer tutucu açık mı, görseller başka kökene açık mı.
const siteState = {placeholder: false, cors: false};

// Replace only the offscreen model handlers in the temporary extension. The test
// exercises the real popup, service worker, tab scripts, storage and overlays.
const fakeOffscreen = `
const pendingImage='not-a-real-image';
const placeholder='data:image/png;base64,${makePlaceholder().toString('base64')}';
const upper='data:image/png;base64,${makeImage('/upper.png').toString('base64')}', lower='data:image/png;base64,${makeImage('/lower.png').toString('base64')}';
const twoBalloons=new Set(${JSON.stringify(['off','on'].map(memory=>'data:image/png;base64,'+makeImage('/comics/partial-'+memory+'/chapter/1.png').toString('base64')))});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== 'engine') return false;
  const contract = globalThis.MangaFlowTranslation;
  if (message.op === 'ocr') {
    if (message.data === pendingImage) return false;
    reply({ok: true, result: {width: 800, height: 600, lines: message.data === placeholder ? [] :
      message.data === upper ? [{text: 'WE ARE GOING TO THE', confidence: 98, box: {x: 200, y: 550, w: 340, h: 44}}] :
      message.data === lower ? [{text: 'OLD CASTLE TOGETHER.', confidence: 98, box: {x: 200, y: 4, w: 340, h: 44}}] : [
      {text: 'HELLO, MY FRIEND!', confidence: 98, box: {x: 80, y: 80, w: 340, h: 44}},
      ...(twoBalloons.has(message.data) ? [{text: 'WAIT FOR ME!', confidence: 98, box: {x: 80, y: 400, w: 340, h: 44}}] : [])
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
  assert.ok(workerCode.includes('new ClaudeClient(undefined,'));
  await fs.writeFile(worker,workerCode.replace('new ClaudeClient(undefined,',`new ClaudeClient(async (_,opts)=>{
    const body=JSON.parse(opts.body), input=JSON.parse(body.messages[0].content[0].text);
    (globalThis.fixtureCalls??=[]).push(input);
    if(globalThis.fixtureHold){
      globalThis.fixtureHold=false;
      await new Promise((resolve,reject)=>{
        const abort=()=>{globalThis.fixtureAborted=true;delete globalThis.fixtureRelease;reject(opts.signal.reason);};
        opts.signal.addEventListener('abort',abort,{once:true});
        globalThis.fixtureRelease=()=>{opts.signal.removeEventListener('abort',abort);delete globalThis.fixtureRelease;resolve();};
      });
    }
    if(globalThis.fixtureFail||(globalThis.fixtureFailJoined&&input.balloons[0].id==='joined'))return Response.json({type:'error',error:{type:'api_error',message:'fixture failure'}},{status:500});
    const translations=input.balloons.slice(globalThis.fixtureOmitFirst?1:0).map(b=>({id:b.id,text:'Merhaba dostum!'}));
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
      response.setHeader('Cache-Control', 'no-store');
      if (siteState.cors) response.setHeader('Access-Control-Allow-Origin', '*');
      response.end(url.pathname === '/late.png' && siteState.placeholder ? makePlaceholder() : makeImage(url.pathname));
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

// Kutu yerleşimi, içerik betiğinin çalışmadığı boş sayfalarda gerçek Chromium düzeni ve yazı tipleriyle sınanır.
async function checkOverlayLayout(browser) {
  const renderer = await fs.readFile(path.join(source, 'overlay-renderer.js'), 'utf8');
  const open = async (body, head = '') => {
    const page = await browser.newPage();
    await page.setViewportSize({width: 1000, height: 800});
    await page.setContent(`<!doctype html><html><head><style>body{margin:0}</style>${head}</head><body>${body}</body></html>`);
    await page.addScriptTag({content: renderer});
    await page.evaluate(() => {
      window.edits = [];
      window.R = new MangaFlowOverlay.OverlayRenderer({onEdit: (img, bubble, index, value) => edits.push(value)});
      window.settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      window.place = async (selector, width, height, bubbles) => {
        const img = document.querySelector(selector);
        if (!img.src) {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          img.src = canvas.toDataURL();
          await img.decode();
        }
        R.render(img, bubbles.map(([x, y, w, h, tr, text = 'HEY'], i) => ({id: selector + i, box: {x, y, w, h}, text, tr, bg: '#ffffff', fg: '#111111', confidence: 99})));
        // Geç gelen görünürlük/boyut bildirimi, sınanan değişiklikten sonra kutuyu tesadüfen yerine taşımasın:
        // katman 400 ms boyunca hiç yeniden konumlanmayana kadar beklenir.
        if (!R.quiet) {
          const schedule = R.schedule.bind(R);
          R.schedule = () => { R.last = performance.now(); return schedule(); };
          R.quiet = true;
        }
        R.last = performance.now();
        while (!R.visible.has(img) || performance.now() - R.last < 400) await new Promise(resolve => setTimeout(resolve, 50));
        await settle();
        return img;
      };
      window.overflows = d => d.scrollWidth > d.clientWidth + 1 || d.scrollHeight > d.clientHeight + 1;
      // Kutu merkezinin çizilen görseldeki yerinden sapması (expect: rect => [x, y]).
      window.drift = (selector, index, expect) => {
        const img = document.querySelector(selector), box = R.layers.get(img).spans[index].getBoundingClientRect();
        const [x, y] = (0, eval)(expect)(img.getBoundingClientRect());
        return [box.left + box.width / 2 - x, box.top + box.height / 2 - y];
      };
    });
    return page;
  };
  const aligned = async (page, name, selector, expect, index = 0) => {
    const arg = {selector, expect, index};
    try {
      await page.waitForFunction(({selector, expect, index}) => drift(selector, index, expect).every(v => Math.abs(v) <= 1), arg, {timeout: 3000});
    } catch {
      throw Error(`${name}: kutu kaydı ${JSON.stringify(await page.evaluate(({selector, expect, index}) => drift(selector, index, expect), arg))}`);
    }
  };

  let page = await open('<img id=p style="display:block;margin:20px;width:800px;height:600px">');
  const boxes = await page.evaluate(async () => {
    const img = await place('#p', 800, 600, [
      [.1, .1, .1, .04, 'Bunu gerçekten yapabileceğimizi düşünüyor musun?', 'NO WAY!'],
      [.3, .1, .1, .05, 'Hey!', 'HEY!'],
      [.5, .1, .06, .25, 'Anlayamıyorum', 'I GET IT'],
      [0, .5, .1, .04, 'Bekle beni, hemen geliyorum!', 'WAIT!'],
      [.7, .5, .15, .04, 'Evet\nHayır', 'YES'],
      [.9, .96, .1, .04, 'Dur!', 'STOP!']
    ]);
    const p = img.getBoundingClientRect();
    return R.layers.get(img).spans.map(d => {
      const r = d.getBoundingClientRect();
      return {text: d.textContent, size: parseFloat(getComputedStyle(d).fontSize), rect: [r.left, r.top, r.right, r.bottom], clipped: overflows(d),
        inside: r.left >= p.left - 0.5 && r.top >= p.top - 0.5 && r.right <= p.right + 0.5 && r.bottom <= p.bottom + 0.5};
    });
  });
  for (const box of boxes) assert.ok(!box.clipped && box.inside, JSON.stringify(box));
  for (const i of [0, 2, 3]) assert.ok(boxes[i].size >= 10, 'Okunaksız boyut: ' + JSON.stringify(boxes[i]));
  for (const a of boxes) for (const b of boxes) {
    if (a !== b) assert.ok(a.rect[2] <= b.rect[0] || b.rect[2] <= a.rect[0] || a.rect[3] <= b.rect[1] || b.rect[3] <= a.rect[1], 'Kutular üst üste: ' + JSON.stringify([a, b]));
  }
  assert.equal(await page.evaluate(() => document.elementFromPoint(700, 500)?.id), 'p', 'Katman görsele tıklamayı yuttu');
  // Genişlik taranır: ölçülenden bir piksel geniş çıkan satır tarayıcıda alt satıra düşer ve kutudan taşar.
  const sweep = await page.evaluate(async () => {
    const out = [];
    for (let w = 0.08; w < 0.3; w += 0.004) {
      const d = R.layers.get(await place('#p', 800, 600, [[.1, .1, w, .06, 'Şimdi gerçekten gitmemiz gerekiyor, yoksa çok geç kalacağız!']])).spans[0];
      if (overflows(d)) out.push({w, size: getComputedStyle(d).fontSize, client: [d.clientWidth, d.clientHeight], scroll: [d.scrollWidth, d.scrollHeight]});
    }
    return out;
  });
  assert.deepEqual(sweep, [], 'Ölçülen metin kutuya sığmadı');
  // Ölçüm tutmasa da (ör. yazı tipi sonradan değişti) uzun kelime kutunun içinde kırılır ve metnin başı görünür kalır.
  const forced = await page.evaluate(async () => {
    const d = R.layers.get(await place('#p', 800, 600, [[.5, .1, .06, .1, 'Anlayamıyorum']])).spans[0];
    d.style.setProperty('font-size', '40px', 'important');
    return {wide: d.scrollWidth > d.clientWidth + 1, top: d.firstChild.getBoundingClientRect().top - d.getBoundingClientRect().top};
  });
  assert.ok(!forced.wide && forced.top >= -0.5, 'Taşan metin kesildi: ' + JSON.stringify(forced));
  // Düzenleme yumuşak tiresiz metinle açılır; kaydedilen düzeltmeye görünmez tire karışmaz.
  await page.evaluate(() => place('#p', 800, 600, [[.5, .1, .06, .25, 'Anlayamıyorum', 'I GET IT']]));
  const editable = page.locator('#mangaflow-root > div > div').first();
  assert.ok((await editable.textContent()).includes('­'), 'Uzun kelime hecelenmedi');
  await editable.dblclick();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => edits), ['Anlayamıyorum!']);
  await page.close();

  page = await open('<img id=p style="display:block;margin:20px;width:400px;height:300px">', '<style>div{padding:12px!important}span{font-size:30px!important}</style>');
  const hostile = await page.evaluate(async () => {
    const d = R.layers.get(await place('#p', 400, 300, [[.1, .1, .3, .06, 'Merhaba dostum!']])).spans[0];
    return {clipped: overflows(d), size: getComputedStyle(d.firstChild).fontSize};
  });
  assert.ok(!hostile.clipped, 'Sitenin !important kuralları kutuyu taşırdı: ' + JSON.stringify(hostile));
  await page.close();

  page = await open('<img id=p style="display:block;margin:30px;padding:20px 10px 5px 30px;border:7px solid #333;width:400px;height:300px">');
  await page.evaluate(() => place('#p', 400, 300, [[.45, .45, .1, .1, 'Evet']]));
  await aligned(page, 'Kenarlık ve iç boşluk', '#p', 'r => [r.left + 37 + 200, r.top + 27 + 150]');
  await page.close();

  page = await open('<div style="transform:scale(.5);transform-origin:0 0"><img id=p style="display:block;padding:20px 20px 20px 40px;border:10px solid #333;width:400px;height:300px"></div>');
  await page.evaluate(() => place('#p', 400, 300, [[.45, .45, .1, .1, 'Evet']]));
  await aligned(page, 'Ölçekli görsel', '#p', 'r => [r.left + 25 + 100, r.top + 15 + 75]');
  await page.close();

  page = await open('<img id=p style="display:block;width:600px;height:600px;object-fit:contain">');
  await page.evaluate(() => place('#p', 400, 200, [[.2, .2, .1, .1, 'Evet']]));
  const letterbox = 'r => [r.left + 150, r.top + (r.height - 300) / 2 + 75]';
  await aligned(page, 'object-fit: contain', '#p', letterbox);
  await page.evaluate(() => { document.querySelector('#p').style.height = '500px'; });
  await aligned(page, 'object-fit: contain, öğe yüksekliği değişti', '#p', letterbox);
  await page.close();

  page = await open('<img id=p style="display:block;width:300px;height:300px;object-fit:cover;object-position:0 0">');
  await page.evaluate(() => place('#p', 400, 200, [[.1, .4, .1, .2, 'Evet']]));
  await aligned(page, 'px object-position', '#p', 'r => [r.left + 90, r.top + 150]');
  await page.close();

  page = await open('<div id=shift></div><img id=p style="display:block;width:400px;height:300px">');
  await page.evaluate(() => place('#p', 400, 300, [[.45, .45, .1, .1, 'Evet']]));
  await page.evaluate(() => { document.querySelector('#shift').style.height = '37px'; });
  await aligned(page, 'Görselin üstündeki içerik büyüdü', '#p', 'r => [r.left + 200, r.top + 150]');
  await page.close();

  page = await open('<div id=slide style="transition:transform 60ms linear"><img id=p style="display:block;width:400px;height:300px"></div>');
  await page.evaluate(() => place('#p', 400, 300, [[.45, .45, .1, .1, 'Evet']]));
  // Geçiş bitmeden bakılırsa görsel henüz kaymamıştır; eski yerindeki kutu da hizalı görünür.
  const moved = await page.evaluate(() => new Promise(resolve => {
    const slide = document.querySelector('#slide');
    slide.addEventListener('transitionend', () => resolve(document.querySelector('#p').getBoundingClientRect().left), {once: true});
    slide.style.transform = 'translateX(50px)';
  }));
  assert.equal(moved, 50);
  await aligned(page, 'Kaydırma geçişi', '#p', 'r => [r.left + 200, r.top + 150]');
  await page.close();

  page = await open('<img id=p style="display:block;width:400px;height:300px">', '<style>html{position:relative;margin-top:25px}</style>');
  await page.evaluate(() => place('#p', 400, 300, [[.45, .45, .1, .1, 'Evet']]));
  await aligned(page, 'Konumlandırılmış, kenar boşluklu <html>', '#p', 'r => [r.left + 200, r.top + 150]');
  await page.close();

  const scroller = '<div id=top style="height:120px">top</div><div id=s style="height:300px;overflow:auto"><div style="height:100px"></div><img id=p style="display:block;width:400px;height:600px"><div style="height:600px"></div></div>';
  page = await open(scroller);
  await page.evaluate(() => place('#p', 400, 600, [[.45, .3, .1, .04, 'Evet']]));
  await page.evaluate(() => { document.querySelector('#s').scrollTop = 150; });
  await aligned(page, 'İç kaydırma kabı', '#p', 'r => [r.left + 200, r.top + 192]');
  await page.close();

  page = await open(scroller);
  const hits = await page.evaluate(async () => {
    document.querySelector('#s').scrollTop = 150;
    const img = await place('#p', 400, 600, [[.45, .05, .1, .04, 'Evet'], [.45, .4, .1, .04, 'Hayır']]);
    const at = d => { const r = d.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit?.closest('#mangaflow-root') ? 'overlay' : hit?.id; };
    return R.layers.get(img).spans.map(at);
  });
  assert.deepEqual(hits, ['top', 'overlay'], 'Katman kaydırma kabının dışına taştı');
  await page.close();

  // Önceki sayfanın yazıları, yerine gelen sayfanın üstünde kalmaz.
  const box = 'display:block;width:600px;height:600px';
  const ghost = (page, change) => page.evaluate(async change => {
    const img = await place('#a', 600, 600, [[.3, .1, .3, .1, 'Merhaba']]);
    (0, eval)(change);
    await new Promise(resolve => setTimeout(resolve, 700));
    const d = R.layers.get(img).spans[0], r = d.getBoundingClientRect();
    return d.checkVisibility() && r.width > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
  }, change);
  for (const [name, body, change] of [
    ['display:none ile değişen sayfa', `<img id=a style="${box}"><img id=b style="${box};display:none">`,
      'a.style.display = "none"; b.style.display = "block"'],
    ['visibility ile değişen sayfa', `<img id=a style="${box}">`, 'a.style.visibility = "hidden"'],
    ['Yana kayan sayfa', `<div id=t style="display:flex;width:1200px;transition:transform 200ms"><img id=a style="${box}"><img id=b style="${box}"></div>`,
      't.style.transform = "translateX(-1200px)"'],
    ['Üstte büyüyen içerik', `<div id=t></div><img id=a style="${box}"><div style="height:3000px"></div>`, 't.style.height = "900px"']
  ]) {
    page = await open(body);
    assert.equal(await ghost(page, change), false, name + ': eski yazı ekranda kaldı');
    await page.close();
  }

  page = await open('<div id=slide><img id=p style="display:block;width:400px;height:300px"></div>');
  await page.evaluate(() => place('#p', 400, 300, [[.45, .45, .1, .1, 'Evet']]));
  await page.evaluate(() => { document.querySelector('#slide').style.transform = 'translateX(50px)'; });
  await aligned(page, 'Geçişsiz kaydırma', '#p', 'r => [r.left + 200, r.top + 150]');
  await page.close();

  page = await open('<div id=reader><img id=p style="display:block;width:400px;height:300px"></div><button id=full onclick="reader.requestFullscreen()">Tam ekran</button>');
  await page.evaluate(() => place('#p', 400, 300, [[.4, .4, .2, .2, 'Evet']]));
  const onTop = () => page.waitForFunction(() => {
    const r = R.layers.get(document.querySelector('#p')).spans[0].getBoundingClientRect();
    return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('#mangaflow-root');
  }, null, {timeout: 3000}).catch(() => { throw Error('Tam ekranda çeviri görünmüyor'); });
  await page.click('#full');
  await page.waitForFunction(() => !!document.fullscreenElement);
  await onTop();
  await aligned(page, 'Tam ekran', '#p', 'r => [r.left + 200, r.top + 150]');
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => document.querySelector('#mangaflow-root').parentNode === document.documentElement);
  await aligned(page, 'Tam ekrandan çıkış', '#p', 'r => [r.left + 200, r.top + 150]');
  await page.close();

  page = await open('<div id=slide><img id=p style="display:block;width:400px;height:300px"></div>');
  await page.evaluate(() => place('#p', 400, 300, [[.4, .4, .2, .2, 'Evet']]));
  await page.evaluate(() => {
    R.layers.get(document.querySelector('#p')).spans[0].dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
    document.querySelector('#slide').style.transform = 'translateX(-5000px)';
  });
  await page.waitForFunction(() => !R.visible.has(document.querySelector('#p')));
  assert.equal(await page.evaluate(() => {
    const l = R.layers.get(document.querySelector('#p'));
    l.spans[0].firstChild.blur();
    return l.el.style.display;
  }), 'none', 'Düzenleme bitince kayan sayfanın yazısı açıkta kaldı');
  await page.close();

  page = await open('<img id=p style="display:block;width:600px;height:600px">');
  await page.emulateMedia({reducedMotion: 'reduce'});
  const editing = await page.evaluate(async () => {
    const img = await place('#p', 600, 600, [[.3, .1, .3, .1, 'Merhaba']]), rows = tr => [{id: '#p0', box: {x: .3, y: .1, w: .3, h: .1}, text: 'HEY', tr, issue: 'sayı', bg: '#ffffff', confidence: 99}];
    R.render(img, rows('Şüpheli'));
    const d = R.layers.get(img).spans[0], out = {transition: d.style.transition, title: d.title, dots: d.childElementCount};
    d.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
    d.firstChild.textContent = 'Elle';
    d.firstChild.blur();
    out.edited = [d.childElementCount, d.title];
    // Düzenleme sürerken yeni çeviri gelir ve görsel kaldırılır: hata oluşmaz, sahipsiz kutu kalmaz.
    d.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
    R.render(img, rows('Yeni'));
    R.remove(img);
    return {...out, left: R.host.childElementCount, layers: R.layers.size};
  });
  assert.deepEqual(editing, {transition: 'none', title: 'HEY (çift tıklayarak düzelt)\nÇeviriyi kontrol edin: sayı', dots: 2, edited: [1, 'HEY (çift tıklayarak düzelt)'], left: 0, layers: 0});
  await page.close();
}

// Claude modunda ücretli istek: başarısız, yarım ya da sonucu bilinmeyen istek yalnızca elle yeniden gönderilir.
async function checkPaidRequests({browser,worker,site}) {
  const calls=()=>worker.evaluate(()=>globalThis.fixtureCalls?.length||0);
  const fixture=values=>worker.evaluate(values=>void Object.assign(globalThis,values),values);
  const setSettings=patch=>worker.evaluate(async patch=>{
    const key='mangaflow.settings',saved=(await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({[key]:{...saved,...patch}});
  },patch);
  const until=async(message,check)=>{
    for(let i=0;i<120;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100));}
    throw Error(message);
  };
  // Kuyruk 1,5 saniyede bir beslenir; istek tekrarlanacaksa bu sürede görünür.
  const expectQuiet=async(page,before,message)=>{await page.waitForTimeout(3600);assert.equal(await calls(),before,message);};
  const open=async pathname=>{
    const page=await browser.newPage();
    await page.goto(site+pathname);
    const id=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,page.url());
    const send=message=>worker.evaluate(({id,message})=>chrome.tabs.sendMessage(id,message),{id,message});
    const status=async()=>{try{return (await send({type:'getStatus'})).status;}catch{return {};}};
    // Sayfa yenilenmeden bölüm değiştiren okuyucu: önce adres, sonra görsel değişir.
    const go=pathname=>page.evaluate(pathname=>{
      history.pushState({},'',pathname);
      document.querySelectorAll('img').forEach(img=>img.remove());
      const img=new Image(800,600);
      img.src=pathname+'.png';
      document.body.append(img);
    },pathname);
    return {page,send,status,go};
  };

  for (const chapterMemory of [false,true]) {
    const memory=chapterMemory?'on':'off';
    await setSettings({translationMode:'claude',autoTranslate:true,chapterMemory});
    for (const [kind,flag] of [['fail','fixtureFail'],['partial','fixtureOmitFirst']]) {
      const series='/comics/'+kind+'-'+memory;
      await fixture({[flag]:true});
      let before=await calls();
      const {page,send,status,go}=await open(series+'/chapter/1');
      await until(kind+': ilk istek sonuçlanmadı',async()=>{const s=await status();return s.failed===1||s.partial===1;});
      assert.equal(await calls(),before+1);
      await fixture({[flag]:false});
      await go(series+'/chapter/2');
      await until(kind+': sonraki bölüm çevrilmedi',async()=>(await status()).done===1);
      assert.equal(await calls(),before+2);
      await go(series+'/chapter/1');
      await until('Önceki bölüme dönülmedi',async()=>(await status()).total===1);
      before+=2;
      await expectQuiet(page,before,`Bölüme dönünce ücretli istek kendiliğinden yeniden gönderildi (${kind}, bölüm hafızası ${memory}).`);
      await send({type:'translateNow'});
      await until(kind+': elle yeniden deneme çalışmadı',async()=>(await status()).done===1);
      assert.equal(await calls(),before+1);
      await page.close();
    }
  }
  console.log('PASS Başarısız ya da yarım Claude sayfası bölüm değiştirip dönünce yeniden gönderilmez, elle çeviri gönderir.');

  await setSettings({chapterMemory:false,allowOpusFallback:false});
  {
    // İki balonlu, ücreti ödenmiş sayfada bir balon düzeltilir: kalan balon için yeni istek gitmemeli.
    const {page,send,status,go}=await open('/comics/partial-off/chapter/1');
    await until('Sayfa çevrilmedi',async()=>(await status()).done===1);
    const before=await calls();
    await page.locator('#mangaflow-root > div > div').first().dispatchEvent('dblclick');
    const editor=page.locator('#mangaflow-root [contenteditable=true], #mangaflow-root [contenteditable=plaintext-only]').first();
    await editor.fill('Elle yazılan');
    await editor.press('Enter');
    await go('/comics/partial-off/chapter/2');
    await until('Sonraki bölüm açılmadı',async()=>(await status()).done===1);
    const settled=await calls();
    await go('/comics/partial-off/chapter/1');
    await page.getByText('Elle yazılan',{exact:true}).waitFor({timeout:8000});
    await expectQuiet(page,settled,'Balon düzeltilince sayfanın kalanı yeniden ücretlendirildi.');
    assert.equal(await page.locator('#mangaflow-root > div > div').count(),2);
    assert.ok(settled-before<=1);
    await page.goto(site+'/comics/partial-off/chapter/1');
    await page.getByText('Elle yazılan',{exact:true}).waitFor({timeout:8000});
    await expectQuiet(page,settled,'Düzeltilmiş sayfa yenilenince yeniden ücretlendirildi.');
    assert.ok((await send({type:'clearCorrections'})).ok);
    await page.close();
    console.log('PASS Bir balonu elle düzeltmek sayfanın kalanını yeniden ücretlendirmez.');
  }
  {
    // İstek sürerken ayar değişir: sunucu işlemiş olabilir, istek kendiliğinden ikinci kez gitmemeli.
    await fixture({fixtureHold:true,fixtureAborted:false});
    const before=await calls();
    const {page,send,status}=await open('/comics/inflight/chapter/1');
    await until('İstek başlamadı',()=>worker.evaluate(()=>!!globalThis.fixtureRelease));
    await setSettings({allowOpusFallback:true});
    await until('Ayar sayfaya ulaşmadı',async()=>(await status()).settings?.allowOpusFallback===true);
    await expectQuiet(page,before+1,'Süren istek, OPUS izni değişince yeniden gönderildi.');
    await setSettings({readingDirection:'rtl'});
    await until('Ayar sayfaya ulaşmadı',async()=>(await status()).settings?.readingDirection==='rtl');
    await expectQuiet(page,before+1,'Süren istek, okuma yönü değişince yeniden gönderildi.');
    assert.equal(await worker.evaluate(()=>!!globalThis.fixtureAborted),false,'Süren ücretli istek boşuna iptal edildi.');
    await worker.evaluate(()=>globalThis.fixtureRelease());
    await until('Süren isteğin sonucu gösterilmedi',async()=>(await status()).done===1);
    assert.equal((await status()).lastEngine,'claude');
    assert.equal(await calls(),before+1);
    await setSettings({allowOpusFallback:false,readingDirection:'ltr'});
    await page.close();
    console.log('PASS Süren Claude isteği, isteği etkilemeyen ayar değişince ne iptal edilir ne yeniden gönderilir.');
  }
  {
    // Motor değişince iptal edilen isteğin sonucu bilinmez: Claude'a dönünce yalnızca elle gider.
    await fixture({fixtureHold:true,fixtureAborted:false});
    const before=await calls();
    const {page,send,status}=await open('/comics/lost/chapter/1');
    await until('İstek başlamadı',()=>worker.evaluate(()=>!!globalThis.fixtureRelease));
    await setSettings({translationMode:'opus'});
    await until('OPUS çevirmedi',async()=>(await status()).lastEngine==='opus'&&(await status()).done===1);
    await setSettings({translationMode:'claude'});
    await until('Claude moduna dönülmedi',async()=>(await status()).settings?.translationMode==='claude');
    await expectQuiet(page,before+1,'Sonucu kaybolan istek Claude moduna dönünce yeniden gönderildi.');
    assert.ok((await status()).warnings.some(w=>/Geçerli sayfayı çevir/.test(w)));
    await send({type:'translateNow'});
    await until('Elle yeniden deneme çalışmadı',async()=>(await status()).done===1);
    assert.equal(await calls(),before+2);
    await page.close();
    console.log('PASS Sonucu bilinmeyen Claude isteği yalnızca elle yeniden gönderilir.');
  }
  {
    // Seri sözlüğü olan seriden başka seriye geçip dönmek de engeli kaldırmamalı.
    await fixture({fixtureFail:true});
    const {page,send,status,go}=await open('/comics/glossary/chapter/1');
    await until('İlk istek sonuçlanmadı',async()=>(await status()).failed===1);
    const {series}=await status();
    assert.ok((await send({type:'saveSeries',key:series.key,glossary:{Friend:'Dost'}})).ok);
    await until('Sözlüklü istek sonuçlanmadı',async()=>(await status()).failed===1&&(await status()).running===0);
    await page.waitForTimeout(2000);
    await fixture({fixtureFail:false});
    await go('/comics/plain/chapter/1');
    await until('Öteki seri çevrilmedi',async()=>(await status()).done===1);
    const before=await calls();
    // Öteki bölümde verilen elle çeviri komutu, eski bölümün sayfasını yeniden göndermemeli.
    await send({type:'translateNow'});
    await go('/comics/glossary/chapter/1');
    await until('Seriye dönülmedi',async()=>(await status()).total===1&&(await status()).series.glossary.Friend==='Dost');
    await expectQuiet(page,before,'Başka seriden dönünce başarısız istek yeniden gönderildi.');
    await page.close();
    console.log('PASS Seri değişimi ve başka bölümdeki elle çeviri, başarısız Claude sayfasını yeniden göndermez.');
  }
  {
    // Süren istek sırasında bölüm değişir: istek iptal edilmez, sonucu bölüme dönünce ücretsiz gösterilir.
    await setSettings({chapterMemory:true});
    await fixture({fixtureHold:true,fixtureAborted:false});
    const before=await calls();
    const {page,status,go}=await open('/comics/leave/chapter/1');
    await until('İstek başlamadı',()=>worker.evaluate(()=>!!globalThis.fixtureRelease));
    await go('/comics/leave/chapter/2');
    await until('Sonraki bölüm çevrilmedi',async()=>(await status()).done===1);
    assert.equal(await calls(),before+2);
    assert.equal(await worker.evaluate(()=>!!globalThis.fixtureAborted),false,'Bölüm değişince süren ücretli istek iptal edildi.');
    await worker.evaluate(()=>globalThis.fixtureRelease());
    await until('Süren istek bitmedi',async()=>(await status()).running===0);
    await go('/comics/leave/chapter/1');
    await until('Dönülen bölüm gösterilmedi',async()=>(await status()).done===1);
    await expectQuiet(page,before+2,'Bölüm değişirken süren istek yeniden gönderildi.');
    await page.close();
    await setSettings({chapterMemory:false});
    console.log('PASS Bölüm değişirken süren Claude isteğinin sonucu dönünce ücretsiz gösterilir.');
  }
  {
    // OPUS izniyle tamamlanan sayfa da başarısız bir Claude isteğidir; geri dönünce yeniden ücretlenmez.
    await setSettings({allowOpusFallback:true});
    await fixture({fixtureFail:true});
    const {page,status,go}=await open('/comics/fallback/chapter/1');
    await until('OPUS devralmadı',async()=>(await status()).done===1);
    await fixture({fixtureFail:false});
    await go('/comics/fallback/chapter/2');
    await until('Sonraki bölüm çevrilmedi',async()=>(await status()).done===1&&(await status()).lastEngine==='claude');
    const before=await calls();
    await go('/comics/fallback/chapter/1');
    await until('Dönülen bölüm gösterilmedi',async()=>(await status()).done===1);
    await expectQuiet(page,before,'OPUS ile tamamlanan sayfa Claude\'a yeniden gönderildi.');
    await page.close();
    await setSettings({allowOpusFallback:false});
    console.log('PASS OPUS izniyle tamamlanan sayfa geri dönünce Claude\'a yeniden gönderilmez.');
  }
  {
    // Sayfa sınırında bölünen cümle: başarısız birleştirme, görsel yeniden eklenince yeniden ücretlenmez.
    await fixture({fixtureFailJoined:true});
    let before=await calls();
    const {page,send,status}=await open('/upper');
    const add=()=>page.evaluate(()=>{const img=new Image(800,600);img.src='/lower.png';img.style.display='block';document.querySelector('img').style.display='block';document.body.append(img);});
    await add();
    await until('Birleştirme denenmedi',async()=>(await status()).warnings?.some(w=>/cümle birleştirilemedi/.test(w)));
    assert.equal(await calls(),before+3);
    await fixture({fixtureFailJoined:false});
    await page.evaluate(()=>document.querySelectorAll('img')[1].remove());
    await until('Görsel kaldırılmadı',async()=>(await status()).total===1);
    await add();
    await until('Görsel geri gelmedi',async()=>(await status()).done===2);
    await expectQuiet(page,before+3,'Başarısız birleştirme isteği kendiliğinden yeniden gönderildi.');
    before=await calls();
    await send({type:'translateNow'});
    await until('Birleştirme elle yeniden denenmedi',async()=>await calls()===before+1);
    await page.close();
    console.log('PASS Başarısız sayfa sınırı birleştirmesi yalnızca elle yeniden gönderilir.');
  }
  {
    // Görsel sunucusu izni: yalnızca izin hatası veren görseller yeniden denenir.
    await fixture({fixtureFail:true});
    const {page,send,status}=await open('/comics/origins/chapter/1');
    await until('İlk istek sonuçlanmadı',async()=>(await status()).failed===1);
    await fixture({fixtureFail:false});
    const cdn=site.replace('127.0.0.1','localhost');
    await page.evaluate(src=>{const img=new Image(800,600);img.src=src;document.body.prepend(img);},cdn+'/cdn.png');
    await until('İzin hatası oluşmadı',async()=>(await status()).errors?.some(e=>e.message.includes('erişim izni gerekli: '+cdn)));
    const before=await calls();
    siteState.cors=true;
    const reply=await send({type:'mt:retry-image-origins',origins:[cdn]});
    assert.equal(reply?.ok,true,'mt:retry-image-origins yanıtlanmadı');
    assert.ok(!reply.status.errors.some(e=>e.message.includes('erişim izni gerekli')));
    await until('İzin verilen görsel çevrilmedi',async()=>(await status()).done===1);
    await expectQuiet(page,before+1,'Görsel izni, başarısız Claude sayfasını yeniden gönderdi.');
    assert.equal((await status()).failed,1);
    assert.equal((await send({type:'mt:retry-image-origins',origins:'x'})).ok,false);
    // Otomatik çeviri kapatılınca da aynı düğme izin verilen görseli çevirir.
    siteState.cors=false;
    await page.evaluate(src=>{const img=new Image(800,600);img.src=src;document.body.prepend(img);},cdn+'/cdn-manual.png');
    await until('İkinci izin hatası oluşmadı',async()=>(await status()).errors?.some(e=>e.message.includes('erişim izni gerekli: '+cdn)));
    await setSettings({autoTranslate:false});
    await until('Otomatik çeviri kapanmadı',async()=>(await status()).settings?.autoTranslate===false);
    siteState.cors=true;
    const manualBefore=await calls();
    await send({type:'mt:retry-image-origins',origins:[cdn]});
    await until('Otomatik çeviri kapalıyken izin verilen görsel çevrilmedi',async()=>await calls()===manualBefore+1);
    await expectQuiet(page,manualBefore+1,'İzin, ilgisiz görselleri de gönderdi.');
    await setSettings({autoTranslate:true});
    siteState.cors=false;
    await page.close();
    console.log('PASS Görsel sunucusu izni yalnızca o sunucunun görsellerini yeniden dener.');
  }
  {
    // Önbellek okunamıyorsa kayıtlı çeviri olabilir: ücretli istek kendiliğinden gönderilmez.
    await worker.evaluate(()=>{
      const proto=globalThis.MangaFlowStore.Cache.prototype,get=proto.get;
      proto.get=function(store,...rest){if(store==='tr'&&globalThis.fixtureCacheDown)throw Error('fixture cache down');return get.call(this,store,...rest);};
    });
    await fixture({fixtureCacheDown:true});
    let before=await calls();
    const {page,send,status}=await open('/comics/cache/chapter/1');
    await until('Önbellek uyarısı görünmedi',async()=>(await status()).warnings?.some(w=>/[Öö]nbelle/.test(w)));
    await expectQuiet(page,before,'Önbellek okunamazken ücretli istek gönderildi.');
    await send({type:'translateNow'});
    await until('Önbellek bozukken elle çeviri çalışmadı',async()=>(await status()).done===1);
    assert.equal(await calls(),before+1);
    await page.close();
    before=await calls();
    const healed=await open('/comics/cache-heals/chapter/1');
    await until('Önbellek uyarısı görünmedi',async()=>(await healed.status()).warnings?.some(w=>/[Öö]nbelle/.test(w)));
    await fixture({fixtureCacheDown:false});
    await until('Önbellek düzelince sayfa çevrilmedi',async()=>(await healed.status()).done===1);
    assert.equal(await calls(),before+1);
    await healed.page.close();
    await fixture({fixtureCacheDown:true});
    await setSettings({translationMode:'opus'});
    const local=await open('/comics/cache-local/chapter/1');
    await until('Önbellek bozukken yerel çeviri durdu',async()=>(await local.status()).done===1);
    await local.page.close();
    await fixture({fixtureCacheDown:false});
    console.log('PASS Önbellek okunamazsa Claude isteği kendiliğinden gitmez, yerel motor çalışmayı sürdürür.');
  }
  {
    siteState.placeholder=true;
    const {page,status}=await open('/late');
    await until('Yazısız görsel bildirilmedi',async()=>(await status()).failed===1);
    siteState.placeholder=false;
    await page.evaluate(async()=>{const img=document.querySelector('img');await fetch(img.src,{cache:'reload'});img.src=img.src;});
    await until('İçeriği değişen görsel yeniden okunmadı',async()=>(await status()).done===1);
    await page.close();
    console.log('PASS Aynı adreste yer tutucunun yerine gelen gerçek sayfa çevrilir.');
  }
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
    await checkOverlayLayout(browser);
    console.log('PASS Kutular okunaklı, kesilmeden ve görselle hizalı (kenarlık, object-fit, kaydırma kabı, kayma, geçiş).');
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const popup = await browser.newPage();
    await popup.goto(new URL('popup/popup.html', worker.url()).href);
    await waitForToggle(popup, true);
    const openTab = async pathname => {
      const tab = await browser.newPage();
      await tab.goto(site + pathname);
      return tab;
    };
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
    // Tembel yükleyici yalnızca <source> adresini değiştirir: küçük yer tutucunun yerine gelen sayfa çevrilir.
    await first.evaluate(async()=>{
      document.body.insertAdjacentHTML('beforeend','<picture><source><img id=lazy src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></picture>');
      const lazy=document.querySelector('#lazy');
      await new Promise(resolve=>setTimeout(resolve,300));
      lazy.previousElementSibling.srcset='/lazy-source.png';
      lazy.scrollIntoView();
    });
    await first.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length===2,null,{timeout:9000})
      .catch(()=>{throw Error('<source> ile gelen sayfa çevrilmedi');});
    await first.evaluate(()=>document.querySelector('picture').remove());
    await first.waitForFunction(()=>document.querySelectorAll('#mangaflow-root > div').length===1);
    // Tuş basılıyken özgün sayfa görünür; yazı alanında tuş siteye aittir.
    await first.bringToFront();
    const shown=()=>first.evaluate(()=>getComputedStyle(document.querySelector('#mangaflow-root')).display!=='none');
    await first.keyboard.down('Backquote');
    assert.equal(await shown(),false,'Basılı tutulan tuş çevirileri gizlemedi');
    await first.keyboard.up('Backquote');
    assert.equal(await shown(),true);
    await first.evaluate(()=>{const input=document.createElement('input');input.id='search';document.body.append(input);input.focus();});
    await first.keyboard.down('Backquote');
    assert.equal(await shown(),true,'Yazı alanında tuş çevirileri gizledi');
    await first.keyboard.up('Backquote');
    await first.evaluate(()=>document.querySelector('#search').remove());
    console.log('PASS <source> ile gelen sayfa çevrilir; basılı tutulan tuş özgün sayfayı gösterir.');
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
    await Promise.all([first.close(),second.close()]);
    await checkPaidRequests({browser,worker,site});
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
