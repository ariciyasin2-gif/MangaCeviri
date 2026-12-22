// Protokol testleri; gerçek anahtar ve ücretli API çağrısı kullanılmaz.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {ClaudeClient} from '../claude-client.js';
const model='claude-haiku-5-5';
const request={balloons:[{id:'1',text:'Where are you going?'}],glossary:{}};
const response=translations=>Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({translations})}],usage:{input_tokens:20,output_tokens:8}});

test('Claude kimliği, Türkçe çıktı ve görüntü eki protokolü korunur',async()=>{
 let sent;
 const c=new ClaudeClient(async(_url,init)=>{sent=JSON.parse(init.body);return response([{id:'1',text:'Nereye gidiyorsun?'}]);});
 const r=await c.translate('test-credential',model,request,{'1':'YWJj'});
 assert.equal(r.engine.id,'claude');assert.equal(r.translations[0],'Nereye gidiyorsun?');
 assert.equal(sent.model,model);assert.ok(sent.messages[0].content.some(c=>c.type==='image'&&c.source.data==='YWJj'));
});

test('Claude sınaması boş/geçersiz çeviriyi başarı olarak sunmaz',async()=>{
 const c=new ClaudeClient(async()=>response([]));
 await assert.rejects(()=>c.probe('test-credential',model),/çeviri|balon|yanıt|JSON/i);
});

test('Desteklenmeyen output_config en fazla bir kez, aynı hatalı parametre olmadan denenir',async()=>{
 const calls=[];
 const c=new ClaudeClient(async(_url,init)=>{const b=JSON.parse(init.body);calls.push(b);return b.output_config?Response.json({error:{type:'invalid_request_error',message:'output_config: unsupported field effort'}},{status:400}):response([{id:'1',text:'Nereye gidiyorsun?'}]);});
 const r=await c.translate('test-credential',model,request);
 assert.equal(r.translations[0],'Nereye gidiyorsun?');assert.equal(calls.length,2);assert.equal(calls[1].output_config,undefined);
});

test('Claude bilinmeyen veya tekrarlanan balon kimliğini reddeder',async()=>{
 for(const rows of [[{id:'wrong',text:'Nereye gidiyorsun?'}],[{id:'1',text:'Nereye gidiyorsun?'},{id:'1',text:'Nereye gidiyorsun?'}]]){
  const c=new ClaudeClient(async()=>response(rows));
  await assert.rejects(()=>c.translate('test-credential',model,request),/kimlik/);
 }
});

function translator(fallback){
 const context={console,URL,performance,AbortController,DOMException,crypto,setTimeout,clearTimeout,MangaFlowOverlay:{OverlayRenderer:class {},HOST_ID:'test'}};
 const calls=[];
 context.chrome={runtime:{sendMessage:async m=>{calls.push(m.type);if(m.type==='claudeStatus')return {ok:true,result:{ready:false,reason:'Claude API anahtarı girilmedi'}};if(m.type==='claudeTranslate')return {ok:false,error:'Claude API anahtarı geçersiz (401)'};return {ok:true,result:{translations:['Nereye gidiyorsun?'],engine:{id:'opus'},warnings:[]}};}}};
 vm.runInNewContext(fs.readFileSync(new URL('../translation-contract.js',import.meta.url),'utf8'),context);
 vm.runInNewContext(fs.readFileSync(new URL('../content.js',import.meta.url),'utf8').replace('  start();','  globalThis.RealTranslatorTest=RealTranslator;'),context);
 return {calls,t:new context.RealTranslatorTest({translationMode:'claude',allowOpusFallback:fallback})};
}
test('Claude hatasında OPUS yalnızca kullanıcı geri dönüşe izin verirse çağrılır',async()=>{
 const no=translator(false);await assert.rejects(()=>no.t.translate(request,undefined,{id:'claude',model}),/Claude/);assert.ok(!no.calls.includes('engine'));
 const yes=translator(true);const r=await yes.t.translate(request,undefined,{id:'claude',model});assert.equal(r.engine.id,'opus');assert.ok(r.warnings.some(w=>/Claude/.test(w)));
});
test('Claude bağlantı eksikliği geri dönüş izni yokken görünür hata olur',async()=>{
 const no=translator(false);await assert.rejects(()=>no.t.describe(),/Claude/);assert.ok(!no.calls.includes('engine'));
});
test('Claude kapalıyken izinsiz OPUS ön yüklemesi yapılmaz',async()=>{
 const no=translator(false);await assert.rejects(()=>no.t.warmup(),/Claude/);assert.ok(!no.calls.includes('engine'));
});

test('Harcama sayacı ücretli yanıtın kullanımını bildirir; kesilen yanıt da sayılır',async()=>{
 const seen=[];
 const ok=new ClaudeClient(async()=>response([{id:'1',text:'Nereye gidiyorsun?'}]),(m,u)=>seen.push([m,u]));
 await ok.translate('test-credential',model,request);
 assert.deepEqual(seen,[[model,{input_tokens:20,output_tokens:8}]]);
 const cut=new ClaudeClient(async()=>Response.json({stop_reason:'max_tokens',content:[],usage:{input_tokens:5,output_tokens:9}}),(m,u)=>seen.push([m,u]));
 await assert.rejects(()=>cut.translate('test-credential',model,request),/kesildi/);
 assert.equal(seen.length,2);assert.equal(seen[1][1].output_tokens,9);
 const failed=new ClaudeClient(async()=>Response.json({error:{message:'invalid x-api-key'}},{status:401}),()=>seen.push('401'));
 await assert.rejects(()=>failed.translate('test-credential',model,request));
 assert.equal(seen.length,2);
 const broken=new ClaudeClient(async()=>response([{id:'1',text:'Nereye gidiyorsun?'}]),()=>{throw Error('sayaç bozuk');});
 assert.equal((await broken.translate('test-credential',model,request)).translations[0],'Nereye gidiyorsun?');
});

test('Harcama sayacı liste fiyatıyla toplar ve fiyatsız modeli ayrı sayar',async()=>{
 const {addUsage,usageCost,usageSummary,emptyUsage}=await import('../claude-usage.js');
 assert.equal(usageCost('claude-haiku-5-5',{input_tokens:1e6,output_tokens:1e6}),0.6);
 assert.equal(usageCost('claude-opus-5-5',{input_tokens:1e6,output_tokens:0}),4);
 assert.ok(Math.abs(usageCost('claude-sonnet-5-5',{input_tokens:0,output_tokens:0,cache_creation_input_tokens:1e6,cache_read_input_tokens:1e6})-2.7)<1e-9);
 assert.equal(usageCost('bilinmeyen-model',{input_tokens:10}),null);
 let total=addUsage(undefined,'claude-haiku-5-5',{input_tokens:30000,output_tokens:4000},1000);
 total=addUsage(total,'bilinmeyen-model',{input_tokens:10,output_tokens:2},2000);
 assert.equal(total.since,1000);assert.equal(total.requests,2);assert.equal(total.inputTokens,30010);assert.equal(total.outputTokens,4002);assert.equal(total.unpriced,1);
 assert.ok(Math.abs(total.cost-0.005)<1e-12);
 assert.equal(addUsage({since:'bozuk'},'claude-haiku-5-5',{input_tokens:-5,output_tokens:'x'},7).requests,1);
 assert.match(usageSummary(total),/2 istek, 30\.010 giriş ve 4\.002 çıkış tokenı\. Yaklaşık 0,005 \$ \(1 istek fiyatsız modelde\)\./);
 assert.equal(usageSummary(emptyUsage()),'Henüz ücretli Claude isteği yok.');
 assert.match(usageSummary({since:Date.now(),requests:2,cost:'bozuk'}),/2 istek, 0 giriş ve 0 çıkış tokenı\. Yaklaşık 0 \$/);
});

// Akış parçaları satır ve UTF-8 karakter ortasından bölünür; gerçek ağda da böyle gelebilir.
const chunked=(text,type)=>{const bytes=new TextEncoder().encode(text);return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.slice(i,i+7));c.close();}}),{headers:{'content-type':type}});};
const sse=events=>chunked(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),'text/event-stream; charset=utf-8');
test('Claude akışlı yanıtı birleştirilir, kullanım bildirilir ve kesik akış hata sayılır',async()=>{
 const text=JSON.stringify({translations:[{id:'1',text:'Nereye gidiyorsun? Çabuk ol!'}]});
 const events=[{type:'message_start',message:{usage:{input_tokens:30,output_tokens:1}}},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},
  ...text.match(/.{1,9}/gs).map(t=>({type:'content_block_delta',index:0,delta:{type:'text_delta',text:t}})),{type:'content_block_stop',index:0},
  {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:14}},{type:'message_stop'}];
 const seen=[];let sent;
 const ok=new ClaudeClient(async(_u,init)=>{sent=JSON.parse(init.body);return sse(events);},(m,u)=>seen.push(u));
 const r=await ok.translate('test-credential',model,request);
 assert.equal(sent.stream,true);assert.equal(r.translations[0],'Nereye gidiyorsun? Çabuk ol!');
 assert.deepEqual(seen,[{input_tokens:30,output_tokens:14}]);assert.equal(r.metrics.outputTokens,14);
 const cut=new ClaudeClient(async()=>sse([...events.slice(0,-2),{type:'message_delta',delta:{stop_reason:'max_tokens'},usage:{output_tokens:8000}}]),(m,u)=>seen.push(u));
 await assert.rejects(()=>cut.translate('test-credential',model,request),/kesildi/);assert.equal(seen.at(-1).output_tokens,8000);
 const dropped=new ClaudeClient(async()=>sse(events.slice(0,4)),(m,u)=>seen.push(u));
 await assert.rejects(()=>dropped.translate('test-credential',model,request),/yarıda kesildi/);assert.equal(seen.length,3);
 const failed=new ClaudeClient(async()=>sse([events[0],{type:'error',error:{type:'overloaded_error',message:'Overloaded'}}]),(m,u)=>seen.push(u));
 await assert.rejects(()=>failed.translate('test-credential',model,request),/yoğun/);assert.equal(seen.length,4);
});

// Süre sınırı beklemeye uygulanır: yavaş ama ilerleyen akış kesilmez, susan akış ve başlamayan yanıt kesilir.
test('Claude süre sınırı yanıtın tamamına değil beklemeye uygulanır',async()=>{
 const text=JSON.stringify({translations:[{id:'1',text:'Nereye gidiyorsun?'}]});
 const events=[{type:'message_start',message:{usage:{input_tokens:5}}},...text.match(/.{1,6}/gs).map(t=>({type:'content_block_delta',index:0,delta:{type:'text_delta',text:t}})),
  {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:9}}];
 const slow=(list,gap,hang=false)=>async(_u,init)=>new Response(new ReadableStream({async start(c){
  init.signal.addEventListener('abort',()=>{try{c.error(init.signal.reason);}catch{}});
  for(const e of list){await new Promise(r=>setTimeout(r,gap));if(init.signal.aborted)return;c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(e)+'\n\n'));}
  if(!hang)c.close();}}),{headers:{'content-type':'text/event-stream'}});
 const limits={start:80,idle:80,total:5000};
 const steady=new ClaudeClient(slow(events,30),null,limits);
 const started=Date.now(),r=await steady.translate('test-credential',model,request);
 assert.equal(r.translations[0],'Nereye gidiyorsun?');assert.ok(Date.now()-started>limits.start*2,'akış başlangıç sınırından uzun sürmeli');
 const stuck=new ClaudeClient(slow(events.slice(0,2),10,true),null,limits);
 await assert.rejects(()=>stuck.translate('test-credential',model,request),/ilerlemiyor/);
 const never=new ClaudeClient((_u,init)=>new Promise((_,no)=>init.signal.addEventListener('abort',()=>no(init.signal.reason))),null,limits);
 await assert.rejects(()=>never.translate('test-credential',model,request),/başlamadı/);
 const user=new AbortController(),cancelled=new ClaudeClient(slow(events,30,true),null,limits);
 setTimeout(()=>user.abort(),40);
 await assert.rejects(()=>cancelled.translate('test-credential',model,request,{},user.signal),{name:'AbortError'});
});

test('Anahtar değişmişse şema hatasından sonra ikinci çağrı yapılmaz',async()=>{
  let calls=0;
  const c=new ClaudeClient(async()=>{
    calls++;
    return Response.json({error:{type:'invalid_request_error',message:'unsupported output_config'}},{status:400});
  });
  await assert.rejects(c.translate('fixture',model,request,{},undefined,async()=>false),/anahtarı değişti/);
  assert.equal(calls,1);
});

test('Kaynağı output_config olmayan 400 hatasında ücretli içerik yeniden gönderilmez',async()=>{
  for(const error of [{type:'invalid_request_error',message:'messages.0.content.2.image.source: Could not process image format'},
    {type:'invalid_request_error',message:'Your credit balance is too low'},{type:'billing_error',message:'output_config'},{message:'output_config'}]){
    let calls=0;
    const c=new ClaudeClient(async()=>{calls++;return Response.json({error},{status:400});});
    await assert.rejects(c.translate('fixture',model,request));
    assert.equal(calls,1,error.message);
  }
});

test('Akış kullanımı null alanla silinmez; iptal edilen akışın giriş tokenları da sayılır',async()=>{
  const text=JSON.stringify({translations:[{id:'1',text:'Nereye gidiyorsun?'}]}),seen=[];
  const start={type:'message_start',message:{usage:{input_tokens:900,output_tokens:1}}};
  const full=new ClaudeClient(async()=>sse([start,{type:'content_block_delta',delta:{type:'text_delta',text}},
    {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{input_tokens:null,cache_read_input_tokens:null,output_tokens:12}}]),(_m,u)=>seen.push(u));
  assert.equal((await full.translate('fixture',model,request)).metrics.inputTokens,900);
  assert.deepEqual(seen.pop(),{input_tokens:900,output_tokens:12});
  const user=new AbortController();
  const hang=new ClaudeClient(async(_u,init)=>new Response(new ReadableStream({start(c){
    init.signal.addEventListener('abort',()=>c.error(init.signal.reason));
    c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(start)+'\n\n'));
  }}),{headers:{'content-type':'text/event-stream'}}),(_m,u)=>seen.push(u));
  setTimeout(()=>user.abort(),20);
  await assert.rejects(hang.translate('fixture',model,request,{},user.signal),{name:'AbortError'});
  assert.deepEqual(seen,[{input_tokens:900,output_tokens:1}]);
});
