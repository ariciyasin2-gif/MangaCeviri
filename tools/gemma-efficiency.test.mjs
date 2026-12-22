import test from 'node:test';
import assert from 'node:assert/strict';
import {OllamaClient} from '../ollama-client.js';
const opts={translationMode:'ollama',ollamaEnabled:true};
const request=text=>({balloons:[{id:'1',text}],glossary:{}});
test('Tekrar bellekten gelir; model özeti değişince eski çıktı kullanılmaz',async()=>{
 let digest='a'.repeat(64),calls=0;
 const c=new OllamaClient(async url=>url.endsWith('/api/tags')?Response.json({models:[{name:'translategemma:4b',digest}]}):(calls++,Response.json({done:true,message:{content:'Nereye gidiyorsun?'}})));
 await c.translate(request('Where are you going?'),opts);
 const r=await c.translate(request('Where are you going?'),opts);assert.equal(calls,1);assert.equal(r.metrics.memoHits,1);
 digest='b'.repeat(64);c.clearCache();await c.translate(request('Where are you going?'),opts);assert.equal(calls,2);
 await assert.rejects(()=>c.translate(request('Where are you going?'),{ollamaEnabled:false}),/kapalı/);
 const ac=new AbortController();ac.abort();await assert.rejects(()=>c.translate(request('Where are you going?'),opts,ac.signal),{name:'AbortError'});
});
test('Model özeti kısa süreli saklanır; clearCache model ve çeviri belleğini temizler',async()=>{
 let tags=0;const c=new OllamaClient(async url=>url.endsWith('/api/tags')?(tags++,Response.json({models:[{name:'translategemma:4b',digest:'c'.repeat(64)}]})):Response.json({done:true,message:{content:'Nereye gidiyorsun?'}}));
 await c.describe(opts);await c.describe(opts);assert.equal(tags,1);c.clearCache();await c.describe(opts);assert.equal(tags,2);
});
test('İki hedefte önceki üç replik yalnızca bağlamdır, Gemma yalnız hedefleri üretir',async()=>{
 const sent=[];const c=new OllamaClient(async(url,init)=>{if(url.endsWith('/api/tags'))return Response.json({models:[{name:'translategemma:4b',digest:'d'.repeat(64)}]});sent.push(JSON.parse(init.body));return Response.json({done:true,message:{content:'Nereye gitti?\nOna verdim.'}});});
 const engine=await c.describe(opts),request={balloons:[{id:'1',text:'Where did he go?'},{id:'2',text:'I gave it to him.'}]};
 const r=await c.refine(request,opts,undefined,engine,['He was here.','We saw him.','Then he left.']);
 assert.deepEqual(r.translations,['Nereye gitti?','Ona verdim.']);assert.equal(r.metrics.context,3);
 assert.match(sent[0].messages[0].content,/Earlier English dialogue for context only; do not translate it/);assert.match(sent[0].messages[0].content,/Then he left\.\n\nTranslate each following/);
});
test('Deyim yalnız tam replikte uygulanır; literal cümle ve kullanıcı sözlüğü modele gider',async()=>{
 let calls=0;
 const c=new OllamaClient(async url=>url.endsWith('/api/tags')?Response.json({models:[{name:'translategemma:4b',digest:'a'.repeat(64)}]}):(calls++,Response.json({done:true,message:{content:'Kulaklarım acıyor.'}})));
 assert.equal((await c.translate(request("I'm all ears."),opts)).translations[0],'Seni dinliyorum.');assert.equal(calls,0);
 await c.translate(request('My ears hurt.'),opts);assert.equal(calls,1);
 await c.translate({...request("I'm all ears."),glossary:{ears:'kulaklar'}},opts);assert.ok(calls>1);
});
test('Ollama akışlı yanıtı birleştirilir; done gelmeden kopan akış kesik sayılır',async()=>{
 const ndjson=lines=>{const bytes=new TextEncoder().encode(lines.map(l=>JSON.stringify(l)).join('\n')+'\n');return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=5)c.enqueue(bytes.slice(i,i+5));c.close();}}),{headers:{'content-type':'application/x-ndjson'}});};
 const parts=['Nere','ye gid','iyor','sun?'].map(content=>({done:false,message:{role:'assistant',content}}));
 const tags=()=>Response.json({models:[{name:'translategemma:4b',digest:'b'.repeat(64)}]});
 let sent;const c=new OllamaClient(async(url,init)=>url.endsWith('/api/tags')?tags():(sent=JSON.parse(init.body),ndjson([...parts,{done:true,done_reason:'stop',message:{role:'assistant',content:''},eval_duration:2e6}])));
 const r=await c.translate(request('Where are you going?'),opts);
 assert.equal(sent.stream,true);assert.equal(r.translations[0],'Nereye gidiyorsun?');assert.equal(r.metrics.evalMs,2);
 const engine=await c.describe(opts);
 const cut=new OllamaClient(async url=>url.endsWith('/api/tags')?tags():ndjson(parts));
 await assert.rejects(()=>cut.translateGemma(request('Where are you?'),opts,engine,0),/kesildi/);
 const failed=new OllamaClient(async url=>url.endsWith('/api/tags')?tags():ndjson([{error:'model yüklenemedi'}]));
 await assert.rejects(()=>failed.translateGemma(request('Where are you?'),opts,engine,0),/model yüklenemedi/);
});
test('Deyim içeren grupta kalan balonlar yine tek istekte çevrilir',async()=>{
 const sent=[];
 const c=new OllamaClient(async(url,init)=>{if(url.endsWith('/api/tags'))return Response.json({models:[{name:'translategemma:4b',digest:'e'.repeat(64)}]});sent.push(JSON.parse(init.body).messages[0].content);return Response.json({done:true,message:{content:'Nereye gidiyorsun?\nBurada bekle.'}});});
 const r=await c.translate({balloons:[{id:'1',text:'Where are you going?'},{id:'2',text:"I'm all ears."},{id:'3',text:'Wait here.'}],glossary:{}},opts);
 assert.deepEqual(r.translations,['Nereye gidiyorsun?','Seni dinliyorum.','Burada bekle.']);
 assert.equal(sent.length,1);assert.doesNotMatch(sent[0],/all ears/);assert.equal(r.metrics.idiomHits,1);
});
