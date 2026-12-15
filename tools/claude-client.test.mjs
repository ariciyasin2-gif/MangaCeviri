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
 const c=new ClaudeClient(async(_url,init)=>{const b=JSON.parse(init.body);calls.push(b);return b.output_config?Response.json({error:{message:'output_config: unsupported field effort'}},{status:400}):response([{id:'1',text:'Nereye gidiyorsun?'}]);});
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
});
