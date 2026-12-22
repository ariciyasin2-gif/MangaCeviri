import {recognizePaddle,warmupPaddle,cancelPaddle,interrupted} from './ocr-paddle.js';
// OCR ve çeviri ayrı şeritlerde: bir görselin OCR'ı, önceki görselin çevirisiyle aynı anda yürür.
const lanes={ocr:Promise.resolve(),tr:Promise.resolve()};let waiting=0,seq=0,state='Motorlar ilk kullanımda yüklenir',activeId=null;
const pending=new Map(),jobs=new Map();let tw,idle;
// Çeviri 10 dakika kullanılmazsa OPUS modeli (~500 MB) bellekten çıkar; sonraki çeviride yeniden yüklenir.
const IDLE_UNLOAD=600000;
// Servis çalışanı bu isteği iletirken bekler; Chrome tek bir isteği 5 dakikadan uzun süren servis çalışanını kapatır.
// Bu yüzden kuyrukta bekleme dahil her isteğin toplam süresi 4,5 dakikayı geçmez. Kuyrukta çok bekleyen iş
// çalıştırılmaz, "meşgul" yanıtı döner ve içerik betiği onu birazdan yeniden dener.
const REQUEST_BUDGET=270000,MIN_RUN=30000;
// İş sürerken servis çalışanına her 20 saniyede bir mesaj gider; 30 saniyelik boşta kalma süresi sıfırlanır.
let heartbeat=null;
function beat(on){if(on&&!heartbeat)heartbeat=setInterval(()=>void chrome.runtime.sendMessage({type:'engineHeartbeat'}).catch(()=>{}),20000);if(!on&&heartbeat){clearInterval(heartbeat);heartbeat=null;}}
function scheduleUnload(){clearTimeout(idle);idle=setTimeout(()=>{if(activeId||pending.size||!tw)return;tw.terminate();tw=null;state='Çeviri motoru boşta; bellek boşaltıldı';},IDLE_UNLOAD);}
function spawn(){tw=new Worker('translation-worker.js',{type:'module'});const worker=tw;
tw.onmessage=async({data:m})=>{
if(tw!==worker)return;
if(m.rpcId){
  const requestId=pending.get(m.job)?.requestId;
  if(!requestId){
    worker.postMessage({rpcId:m.rpcId,error:'İptal edildi'});
    return;
  }
  try{
    const r=await chrome.runtime.sendMessage({type:'ollamaRpc',operation:m.operation,...m.payload,requestId});
    if(tw===worker)worker.postMessage({rpcId:m.rpcId,...(r.ok?{result:r.result}:{error:r.error})});
  }catch(e){
    if(tw===worker)worker.postMessage({rpcId:m.rpcId,error:e.message});
  }
  return;
}
if(m.progress){const p=m.progress;state='Model yükleniyor: '+(p.file||'hazırlanıyor')+' '+(p.progress?Math.round(p.progress)+'%':'');return;}
const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.result);state=m.error||'Çeviri hazır';}};
tw.onerror=e=>{
  if(tw!==worker)return;
  worker.terminate();
  tw=null;
  state='Çeviri çalışanı durdu: '+(e.message||'ayrıntı yok');
  for(const p of pending.values())p.reject(Error(state));
  pending.clear();
};}
// Normal iptal (sayfa kaydırıldı) yüklü modeli korur: worker'a yalnızca bu işi bırakmasını söyler.
// Worker'ı sonlandırmak ~500 MB modelin yeniden yüklenmesine yol açar; bu yalnızca zaman aşımında yapılır.
function cancelTranslation(requestId,hard,job){void chrome.runtime.sendMessage({type:'ollamaCancel',requestId}).catch(()=>{});
if(!hard){if(job){tw?.postMessage({op:'cancel',id:job});const p=pending.get(job);pending.delete(job);p?.reject(new DOMException('İptal edildi','AbortError'));}return;}
tw?.terminate();for(const p of pending.values())p.reject(new DOMException('İptal edildi','AbortError'));pending.clear();tw=null;}
chrome.runtime.onMessage.addListener((m,s,reply)=>{if(m.target!=='engine')return false;
if(m.op==='clearEngineCache'){
  // Diğer sekmedeki devam eden işi yarıda kesmeden OPUS belleğini de boşalt.
  const clear = lanes.tr.catch(()=>{}).then(()=>{
    clearTimeout(idle);
    tw?.terminate();
    tw = null;
    state = 'Çeviri önbelleği temizlendi';
  });
  lanes.tr = clear;
  clear.then(()=>reply({ok:true}),err=>reply({ok:false,error:err.message}));
  return true;
}
if(m.op==='state'){reply({ok:true,result:state});return false;}
if(m.op==='cancel'){jobs.get(m.requestId)?.abort();reply({ok:true});return false;}
if(!['ocr','warmupOcr','warmup','translate','describe','hybridReview'].includes(m.op)){reply({ok:false,error:'Bilinmeyen motor işlemi'});return false;}
if(waiting>=8){reply({ok:false,busy:true,error:'Motor kuyruğu dolu; daha sonra yeniden deneyin'});return false;}
const controller=new AbortController(),signal=controller.signal,id=m.requestId||crypto.randomUUID();jobs.set(id,controller);waiting++;beat(true);const arrived=performance.now();const lane=m.op==='ocr'||m.op==='warmupOcr'?'ocr':'tr';
const leave=()=>{if(jobs.get(id)===controller)jobs.delete(id);waiting--;if(!waiting)beat(false);};
// Sırada beklerken iptal edilen iş hemen yanıtlanır ve kuyruktaki yerini boşaltır; yoksa hızlı kaydırmada
// bırakılmış işler 8'lik sınırı doldurup ekrandaki görseli "meşgul" yanıtıyla geri çevirtirdi.
const dropped=()=>{leave();reply({ok:false,error:'İptal edildi'});};signal.addEventListener('abort',dropped,{once:true});
lanes[lane]=lanes[lane].catch(()=>{}).then(async()=>{if(signal.aborted)return;signal.removeEventListener('abort',dropped);let abort,deadline,timedOut=false,cut=false,job=0;try{
const limit=m.op==='ocr'?REQUEST_BUDGET:m.op==='describe'?60000:180000,left=REQUEST_BUDGET-(performance.now()-arrived);
if(left<MIN_RUN){reply({ok:false,busy:true,error:'Motor kuyruğu uzun sürdü; görsel birazdan yeniden denenecek'});return;}
// Kuyrukta beklemeden süresini dolduran iş "meşgul" sayılmaz; aynı görsel boşuna yeniden denenmez.
cut=left<limit-1000;if(lane==='tr'){activeId=id;clearTimeout(idle);}
abort=()=>{if(lane==='ocr'){if(timedOut)cancelPaddle();}else cancelTranslation(id,timedOut&&job>0,job);state='İşlem iptal edildi';};signal.addEventListener('abort',abort,{once:true});
deadline=setTimeout(()=>{timedOut=true;controller.abort();},Math.min(limit,left));
let result;if(m.op==='ocr')result=await recognizePaddle(m.data,signal,s=>state=s);else if(m.op==='warmupOcr'){await interrupted(warmupPaddle(s=>state=s),signal);result=true;}
else if(m.op==='hybridReview'){
  // Belleği boşaltmadan önce başka bir sayfada üretilmiş yerel sonucu dene.
  const call=async operation=>{
    const r=await interrupted(chrome.runtime.sendMessage({type:'hybridRpc',operation,requestId:id,
      request:m.request,expected:m.expected,context:m.context,options:m.options}),signal);
    if(!r?.ok)throw Error(r?.error||'Hibrit inceleme yapılamadı.');
    return r.result;
  };
  const cancel=()=>void chrome.runtime.sendMessage({type:'hybridCancel',requestId:id}).catch(()=>{});
  signal.addEventListener('abort',cancel,{once:true});
  try {
    if ((navigator.deviceMemory||4)<=8 && tw && !pending.size) {
      result=await call('cachedReview');
      signal.throwIfAborted();
      if(!result){
        tw.terminate();
        tw=null;
        state='Hibrit inceleme için OPUS belleği boşaltıldı';
      }
    }
    result??=await call('refine');
    state='Hibrit inceleme tamamlandı';
  } finally {signal.removeEventListener('abort',cancel);}
}
else{if(!tw)spawn();result=await interrupted(new Promise((resolve,reject)=>{job=++seq;pending.set(job,{resolve,reject,requestId:id});tw.postMessage({id:job,op:m.op,request:m.request,options:m.options,expected:m.expected});}),signal);}
if(signal.aborted)throw new DOMException('İptal edildi','AbortError');reply({ok:true,result});
}catch(e){reply({ok:false,busy:timedOut&&cut,error:timedOut?'İşlem zaman aşımına uğradı; çalışan motor durduruldu.':(m.op==='ocr'?'OCR: ':'')+(e.message||String(e))});}
finally{
  clearTimeout(deadline);
  if(abort)signal.removeEventListener('abort',abort);
  if(job)pending.delete(job);
  if(lane==='tr'){activeId=null;scheduleUnload();}
  leave();
}});return true;});
