// Offscreen motor kuyruğunun süre bütçesi: Chrome servis çalışanında tek isteği 5 dakikada keser, bu yüzden
// kuyrukta bekleme dahil her istek 4,5 dakikada biter. Gerçek OCR modeli yüklenmez; saat ve OCR sahtedir.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../offscreen.js',import.meta.url),'utf8').replace(/^import \{([^}]+)\} from '\.\/ocr-paddle\.js';/m,'const {$1}=globalThis.paddle;');
function load({memory=4,onMessage=async()=>({ok:true})}={}){
  let now=0,listener;const timers=[],sent=[],intervals=new Set();
  const paddle={recognizePaddle:async(_d,signal)=>new Promise((resolve,reject)=>{paddle.finish=resolve;signal.addEventListener('abort',()=>reject(new DOMException('İptal edildi','AbortError')));}),
    warmupPaddle:async()=>{},cancelPaddle:()=>{paddle.cancelled=true;},interrupted:(p,signal)=>signal?Promise.race([p,new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('İptal edildi','AbortError'))))]):p};
  const workers=[];class Worker{constructor(){this.sent=[];this.ended=false;workers.push(this);}postMessage(m){this.sent.push(m);}terminate(){this.ended=true;}}
  const ctx={paddle,performance:{now:()=>now},setTimeout:(f,ms)=>{timers.push({f,ms});return timers.length;},clearTimeout:()=>{},
    setInterval:(f,ms)=>{const id={f,ms};intervals.add(id);return id;},clearInterval:id=>intervals.delete(id),AbortController,DOMException,crypto,Worker,URL,navigator:{deviceMemory:memory},console,Promise,Error,Map,Set,Math,
    chrome:{runtime:{onMessage:{addListener:f=>listener=f},sendMessage:async m=>{sent.push(m);return onMessage(m);}}}};
  vm.runInNewContext(source,ctx);
  const ask=m=>new Promise(resolve=>listener({target:'engine',...m},{},resolve));
  return {ask,workers,paddle,timers,sent,intervals,setNow:t=>now=t};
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
test('Sırada iptal edilen işler hemen yanıtlanır ve 8 işlik kuyruğu doldurmaz',async()=>{
  const h=load();
  const first=h.ask({op:'ocr',data:'a',requestId:'0'}),queued=Array.from({length:7},(_,i)=>h.ask({op:'ocr',data:'b',requestId:'q'+i}));
  await tick();
  assert.equal((await h.ask({op:'ocr',data:'c',requestId:'full'})).busy,true);
  for(let i=0;i<7;i++)await h.ask({op:'cancel',requestId:'q'+i});
  for(const r of await Promise.all(queued)){assert.equal(r.ok,false);assert.match(r.error,/İptal/);assert.ok(!r.busy);}
  const visible=h.ask({op:'ocr',data:'d',requestId:'visible'});await tick();
  h.paddle.finish(['ilk']);assert.equal((await first).ok,true);await tick();
  h.paddle.finish(['görünen']);const r=await visible;assert.equal(r.ok,true);assert.equal(r.result[0],'görünen');
  await tick();assert.equal(h.intervals.size,0);
});
test('Kuyrukta beklemeden zaman aşımına uğrayan OCR meşgul sayılmaz, kendiliğinden yinelenmez',async()=>{
  const h=load(),only=h.ask({op:'ocr',data:'a',requestId:'1'});
  await tick();h.timers.at(-1).f();
  const r=await only;assert.equal(r.ok,false);assert.equal(r.busy,false);assert.match(r.error,/zaman aşımına/);
});
test('Hibrit inceleme zaman aşımına uğrayınca boştaki OPUS worker kapatılmaz; takılan OPUS çevirisinde kapatılır',async()=>{
  const h=load({memory:16,onMessage:m=>m.type==='hybridRpc'?new Promise(()=>{}):Promise.resolve({ok:true})});
  const request={balloons:[{id:'a',text:'Hello.'}],glossary:{}};
  const first=h.ask({op:'translate',request,options:{},requestId:'1'});await tick();
  const w=h.workers[0];w.onmessage({data:{id:w.sent[0].id,ok:true,result:'tamam'}});assert.equal((await first).ok,true);
  const review=h.ask({op:'hybridReview',request,options:{},requestId:'2'});await tick();
  h.timers.at(-1).f();assert.equal((await review).ok,false);assert.equal(w.ended,false);
  const stuck=h.ask({op:'translate',request,options:{},requestId:'3'});await tick();
  h.timers.at(-1).f();assert.equal((await stuck).ok,false);assert.equal(w.ended,true);
});
