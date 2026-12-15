// Offscreen motor kuyruğunun süre bütçesi: Chrome servis çalışanında tek isteği 5 dakikada keser, bu yüzden
// kuyrukta bekleme dahil her istek 4,5 dakikada biter. Gerçek OCR modeli yüklenmez; saat ve OCR sahtedir.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../offscreen.js',import.meta.url),'utf8').replace(/^import \{([^}]+)\} from '\.\/ocr-paddle\.js';/m,'const {$1}=globalThis.paddle;');
function load(){
  let now=0,listener;const timers=[],sent=[],intervals=new Set();
  const paddle={recognizePaddle:async(_d,signal)=>new Promise((resolve,reject)=>{paddle.finish=resolve;signal.addEventListener('abort',()=>reject(new DOMException('İptal edildi','AbortError')));}),
    warmupPaddle:async()=>{},cancelPaddle:()=>{paddle.cancelled=true;},interrupted:(p)=>p};
  const ctx={paddle,performance:{now:()=>now},setTimeout:(f,ms)=>{timers.push({f,ms});return timers.length;},clearTimeout:()=>{},
    setInterval:(f,ms)=>{const id={f,ms};intervals.add(id);return id;},clearInterval:id=>intervals.delete(id),AbortController,DOMException,crypto,navigator:{deviceMemory:4},console,Promise,Error,Map,Set,Math,
    chrome:{runtime:{onMessage:{addListener:f=>listener=f},sendMessage:async m=>{sent.push(m);return {ok:true};}}}};
  vm.runInNewContext(source,ctx);
  const ask=m=>new Promise(resolve=>listener({target:'engine',...m},{},resolve));
  return {ask,paddle,timers,sent,intervals,setNow:t=>now=t};
}
const tick=()=>new Promise(r=>setImmediate(r));
test('Kuyrukta 4 dakikadan fazla bekleyen OCR çalışmaz, meşgul döner ve yeniden denenir',async()=>{
  const h=load();
  const first=h.ask({op:'ocr',data:'a',requestId:'1'}),second=h.ask({op:'ocr',data:'b',requestId:'2'});
  await tick();assert.equal(h.intervals.size,1,'iş sürerken servis çalışanı uyanık tutulur');
  h.setNow(250000);h.paddle.finish([]);
  const done=await first;assert.equal(done.ok,true);assert.equal(done.result.length,0);
  const r=await second;assert.equal(r.ok,false);assert.equal(r.busy,true);assert.match(r.error,/yeniden denenecek/);
  await tick();assert.equal(h.intervals.size,0,'iş bitince uyanık tutma durur');
});
test('Bekleme sonrası kalan süre OCR süresini kısaltır; bu yüzden zaman aşımı kalıcı hata sayılmaz',async()=>{
  const h=load();
  const first=h.ask({op:'ocr',data:'a',requestId:'1'}),second=h.ask({op:'ocr',data:'b',requestId:'2'});
  await tick();assert.equal(h.timers.at(-1).ms,270000);
  h.setNow(200000);h.paddle.finish([]);await first;await tick();
  assert.equal(h.timers.at(-1).ms,70000);
  h.timers.at(-1).f();
  const r=await second;assert.equal(r.busy,true);assert.match(r.error,/zaman aşımına/);assert.ok(h.paddle.cancelled);
});
