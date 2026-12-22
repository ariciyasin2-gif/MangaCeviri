const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert/strict');
const scope={URL,console};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../translation-contract.js'),'utf8'),scope);const C=scope.MangaFlowTranslation;
const tests=[];async function test(name,fn){await fn();tests.push({name,status:'geçti'});console.log('PASS',name);}
(async()=>{
const request={balloons:[{id:'a',text:'Jinwoo, stay behind me! We have 3 minutes.'},{id:'b',text:'I will protect the shadow army.'}],glossary:{Jinwoo:'Jinwoo','shadow army':'gölge ordusu'}};
await test('Görsel 24 MB sınırı indirme bitmeden uygulanır',async()=>{
 const small=new Response(new Uint8Array([1,2,3]));assert.deepEqual([...await C.readLimited(small,10)],[1,2,3]);
 let pulled=0,cancelled=false;
 const endless=new Response(new ReadableStream({pull(c){pulled++;c.enqueue(new Uint8Array(4));},cancel(){cancelled=true;}}));
 await assert.rejects(()=>C.readLimited(endless,10),e=>e.tooLarge&&/sınırını aşıyor/.test(e.message));
 assert.ok(cancelled);assert.ok(pulled<=4);
 const declared=new Response(new Uint8Array(4),{headers:{'content-length':'999'}});
 await assert.rejects(()=>C.readLimited(declared,10),e=>e.tooLarge);
 assert.equal(C.IMAGE_LIMIT,24*1024*1024);
});
await test('Sözlükte kaydedilemeyecek satır açıklanır, geçerli sözlük sessiz kalır',()=>{
 assert.equal(C.glossaryProblem('Jinwoo = Jinwoo\nshadow army = gölge ordusu\n\n'),'');
 assert.equal(C.glossaryProblem(''),'');
 assert.match(C.glossaryProblem('Suho ='),/boş/);
 assert.match(C.glossaryProblem('a = '+'x'.repeat(81)),/80 karakter/);
 assert.match(C.glossaryProblem('Suho = Suho\nsuho = Suho'),/birden fazla/);
 assert.match(C.glossaryProblem(Array.from({length:65},(_,i)=>'t'+i+' = t'+i).join('\n')),/64 terim.*65/);
 const ok=Array.from({length:64},(_,i)=>'t'+i+' = t'+i).join('\n');
 assert.equal(C.glossaryProblem(ok),'');assert.equal(Object.keys(C.glossary(ok)).length,64);
});
await test('Ollama adresi yalnızca loopback HTTP kökü olabilir',()=>{for(const address of ['https://remote.example','http://192.168.1.1:11434','http://127.0.0.1.evil.example','http://name:secret@localhost:11434','http://127.0.0.1:11434/api'])assert.throws(()=>C.options({ollamaEndpoint:address}));assert.equal(C.options({}).ollamaEnabled,false);assert.equal(C.options({}).allowOpusFallback,false);});
await test('Kaldırılan motorların eski ayarları OPUS-MT\'ye taşınır',()=>{const old={ollamaEnabled:true,ollamaModel:'qwen2.5:1.5b'};assert.equal(C.options({translationMode:'webgpu'}).translationMode,'opus');const o=C.options({...old,translationMode:'ollama'});assert.equal(o.translationMode,'opus');assert.equal(o.ollamaEnabled,false);assert.equal(C.options({...old,translationMode:'chrome'}).translationMode,'chrome');const g=C.options({translationMode:'ollama',ollamaEnabled:true,ollamaModel:C.GEMMA_MODEL});assert.equal(g.translationMode,'ollama');assert.equal(g.ollamaEnabled,true);});
await test('İş parçacığı yalnızca yalıtılmış sayfada artar',()=>{const w=(isolated,cores)=>C.wasmThreads({crossOriginIsolated:isolated,navigator:{hardwareConcurrency:cores}});assert.equal(w(false,16),1);assert.equal(w(true,2),1);assert.equal(w(true,8),2);assert.equal(w(true,32),4);});
await test('Ortak ayar API’si biçimi korur ve bozuk yazı tipini temizler',()=>{assert.equal(C.DEFAULT_SETTINGS.translationMode,'opus');assert.equal(C.normalizeOverlayFont('  Manga Sans  '),'Manga Sans');assert.equal(C.normalizeOverlayFont('bad\nfont'),'');assert.equal(C.sanitizeSettings({fontScale:9,profile:'unknown',storyContext:true}).fontScale,1.6);assert.equal(C.sanitizeSettings({profile:'unknown'}).profile,'balanced');});
await test('Doğru Türkçe kabul edilir',()=>assert.equal(C.validate(['Jinwoo, arkamda kal! 3 dakikamız var.','gölge ordusu benim korumam altında olacak.'],request).length,2));
await test('Kısa çevrilmemiş replikler, uydurma sayı ve yinelenen sayı reddedilir',()=>{
  assert.throws(()=>C.validate(['Run!'],{balloons:[{id:'x',text:'Run!'}]}),/çevrilmeden/);
  assert.throws(()=>C.validate(['Bekle 3, 3 dakika.'],{balloons:[{id:'x',text:'Wait 3 minutes.'}]}),/sayı/);
  assert.throws(()=>C.validate(['3 dakika kaldı.'],{balloons:[{id:'x',text:'We have 3 minutes 3 seconds.'}]}),/sayı/);
  assert.equal(C.validate(['3 dakika kaldı, 3 saniye.'],{balloons:[{id:'x',text:'We have 3 minutes 3 seconds.'}]}).length,1);
});
await test('Ek balon, sıra değişimi, sayı uydurma ve ad kaybı reddedilir',()=>{const a='Jinwoo, arkamda kal! 3 dakikamız var.',b='gölge ordusu korunacak.';for(const bad of [[a,b,'Yeni olay.'],[b,a],['Jinwoo, 99 dakikamız var.',b],['Arkamda kal! 3 dakikamız var.',b],'metin'])assert.throws(()=>C.validate(bad,request));});
await test('Önbellek motor, sürüm ve sözlüğe göre ayrılır',()=>{const key=C.cacheIdentity(C.OPUS,request);assert.notEqual(key,C.cacheIdentity(C.CHROME,request));assert.notEqual(key,C.cacheIdentity({...C.OPUS,version:'new'},request));assert.notEqual(key,C.cacheIdentity(C.OPUS,{...request,glossary:{Jinwoo:'Başka'}}));});
const {OllamaClient}=await import('../ollama-client.js');let calls=0;
await test('Ollama kapalıyken hiçbir HTTP çağrısı yapılmaz',async()=>{const client=new OllamaClient(async()=>{calls++;throw Error('Unexpected');});await assert.rejects(()=>client.describe({}),/kapalı/);assert.equal(calls,0);});
await test('Varsayılan fetch global alıcıyı korur (Chrome Illegal invocation regresyonu)',async()=>{const original=globalThis.fetch;try{globalThis.fetch=function(){assert.equal(this,globalThis);return Promise.resolve(Response.json({models:[{name:'translategemma:4b',digest:'a'.repeat(64)}]}));};const client=new OllamaClient();const engine=await client.describe({ollamaEnabled:true});assert.equal(engine.model,'translategemma:4b');}finally{globalThis.fetch=original;}});
await test('Ollama yoksa anlaşılır hata, 403 ise dar CORS yönlendirmesi',async()=>{const o={ollamaEnabled:true};await assert.rejects(()=>new OllamaClient(async()=>{throw Error('ECONNREFUSED');}).describe(o),/Ollama bağlantısı/);await assert.rejects(()=>new OllamaClient(async()=>new Response('',{status:403})).describe(o),/OLLAMA_ORIGINS/);});
await test('TranslateGemma toplu isteği, bozuk satırın tek başına yenilenmesi ve model özeti (protokol testi)',async()=>{const digest='a'.repeat(64),o={translationMode:'ollama',ollamaEnabled:true},sent=[];const client=new OllamaClient(async(url,init)=>{if(url.endsWith('/api/tags'))return Response.json({models:[{name:'translategemma:4b',digest}]});const body=JSON.parse(init.body);sent.push(body);return Response.json({done:true,message:{content:sent.length===1?'Jinwoo, arkamda kal! 3 dakikamız var.\nOrdu korunacak.':'gölge ordusu korunacak.'},load_duration:1000000});});const engine=await client.describe(o);assert.ok(engine.version.startsWith(digest));const r=await client.translate(request,o,undefined,engine);assert.equal(r.translations.length,2);assert.equal(sent[0].stream,true);assert.equal(sent[0].options.temperature,0);assert.ok(sent.length>=2,'geçersiz satır yeniden istenir');await assert.rejects(()=>client.translate(request,o,undefined,{version:'b'.repeat(64)}),/sürümü değişti/);});
await test('BÜYÜK HARF manga metni cümle düzenine çevrilir, OCR artıkları temizlenir',()=>{
assert.equal(C.prepareSource('HEY, ARE YOU OKAY? YOU LOOK PALE.'),'Hey, are you okay? You look pale.');
assert.equal(C.prepareSource("| CAN'T BELIEVE l CAME BACK. G0 AWAY ~"),"I can't believe I came back. Go away");
assert.equal(C.prepareSource('THAT IS IMPOSSIBLE . . . NOBODY SURVIVED'),'That is impossible... nobody survived');
assert.equal(C.prepareSource("I- I DON'T KNOW. WAIT- WHAT?"),"I- I don't know. Wait- what?");assert.equal(C.prepareSource('MR. KIM IS HERE. OK?'),'Mr. Kim is here. OK?');
assert.equal(C.prepareSource('STAY BEHIND ME, JINWOO!',{Jinwoo:'Jinwoo'}),'Stay behind me, Jinwoo!');
assert.equal(C.prepareSource('Normal text, Bob. OK?'),'Normal text, Bob. OK?');});
await test('Balon cümlelere ayrılır; üç nokta cümleyi bölmez',()=>{
assert.deepEqual([...C.splitSentences('Hey, are you okay? You look pale.')],['Hey, are you okay?','You look pale.']);
assert.deepEqual([...C.splitSentences('Wait... is that blood?! No way!')],['Wait... is that blood?!','No way!']);
assert.deepEqual([...C.splitSentences('"Stop!" he said')],['"Stop!"','he said']);
assert.deepEqual([...C.splitSentences('What? !')],['What? !']);assert.deepEqual([...C.splitSentences('Mr. Kim is here. Dr. Lee too.')],['Mr. Kim is here.','Dr. Lee too.']);
assert.deepEqual([...C.splitSentences('Wait, no. Stop!')],['Wait, no.','Stop!']);assert.deepEqual([...C.splitSentences('He is No. 1 here.')],['He is No. 1 here.']);assert.equal(C.prepareSource('I SAID NO. LEAVE.'),'I said no. Leave.');});
await test('OCR birleşmeleri, kısaltmalar ve rütbe harfleri korunur',()=>{
assert.equal(C.prepareSource('ALLI WANTED WAS...'),'All I wanted was...');assert.equal(C.prepareSource('TAXI DRIVER'),'Taxi driver');
assert.equal(C.prepareSource('HAS THE VP UNDERGONE A CHANGE?'),'Has the VP undergone a change?');
assert.equal(C.prepareSource("THEY SAY THERE'S A LEVEL A HERE."),"They say there's a level A here.");
assert.equal(C.prepareSource('AN S-RANK HUNTER. ALRIGHT!'),'An S-rank hunter. All right!');assert.equal(C.prepareSource('IT IS FINE.'),'It is fine.');});
await test('Balonlara bölünmüş cümle birleştirilir ve Türkçesi paylaştırılır',()=>{
assert.equal(C.continuationGroups(['IS IT JUST ME,','OR HAS THE VP UNDERGONE A MIRACULOUS','TRANSFORMATION LATELY?','HUH','WHAT?']).map(g=>g.join('+')).join(' '),'0+1+2 3 4');
assert.equal(C.continues('ALL I WANTED WAS...','...A SIMPLE LIFE'),true);assert.equal(C.continues('WAIT...','WHAT IS THAT?'),false);assert.equal(C.continues('HUH','WHAT?'),false);
assert.equal(C.joinSources(['ALL I WANTED WAS...','...A SIMPLE, CAREFREE LIFE...']),'ALL I WANTED WAS A SIMPLE, CAREFREE LIFE...');
const parts=C.splitTranslation('Bana mı öyle geliyor, yoksa başkan yardımcısı son zamanlarda mucizevi bir dönüşüm mü geçirdi?',['IS IT JUST ME,','OR HAS THE VP UNDERGONE A MIRACULOUS','TRANSFORMATION LATELY?']);
assert.equal(parts.length,3);assert.equal(parts[0],'Bana mı öyle geliyor,');assert.equal(parts.join(' '),'Bana mı öyle geliyor, yoksa başkan yardımcısı son zamanlarda mucizevi bir dönüşüm mü geçirdi?');
assert.equal(C.splitTranslation('Tamam.',['A B C,','D E F']).join('|'),'Tamam.|…');});
const {ClaudeClient,engineFor}=await import('../claude-client.js');
await test('Claude isteği anahtarı başlıkta, kırpıntıları görsel olarak gönderir ve yanıtı doğrular',async()=>{let url,init;const client=new ClaudeClient(async(u,i)=>{url=u;init=i;const body=JSON.parse(i.body);return Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({translations:[{id:'b',text:'gölge ordusunu koruyacağım.'},{id:'a',text:'Jinwoo, arkamda kal! 3 dakikamız var.'}]})}],usage:{input_tokens:900,output_tokens:60}});});
  const r=await client.translate('sk-ant-test','claude-haiku-5-5',request,{a:'QUJD',b:'not base64!'});const body=JSON.parse(init.body);
  assert.equal(url,'https://api.anthropic.com/v1/messages');assert.equal(init.headers['x-api-key'],'sk-ant-test');assert.equal(init.credentials,'omit');assert.equal(body.model,'claude-haiku-5-5');assert.equal(body.output_config.effort,'low');assert.equal(body.output_config.format.type,'json_schema');assert.ok(!('temperature' in body));
  const images=body.messages[0].content.filter(c=>c.type==='image');assert.equal(images.length,1,'geçersiz kırpıntı gönderilmez');assert.equal(images[0].source.data,'QUJD');
  const meta=JSON.parse(body.messages[0].content[0].text);assert.equal(meta.balloons[0].ocr_text,request.balloons[0].text);assert.ok(!init.body.includes('sk-ant-test'),'anahtar gövdede yok');
  assert.deepEqual(r.translations,['Jinwoo, arkamda kal! 3 dakikamız var.','gölge ordusunu koruyacağım.']);assert.deepEqual(r.engine,engineFor('claude-haiku-5-5'));});
await test('Claude hataları Türkçe ve anlaşılır; eksik balon atlanır; şemasız modelde bir kez yeniden denenir',async()=>{
  const fail=(status,message)=>new ClaudeClient(async()=>Response.json({type:'error',error:{message}},{status}));
  await assert.rejects(()=>fail(401,'invalid x-api-key').translate('k','claude-haiku-5-5',request),/anahtarı geçersiz/);
  await assert.rejects(()=>fail(400,'Your credit balance is too low').translate('k','claude-haiku-5-5',request),/bakiyesi yetersiz/);
  await assert.rejects(()=>fail(429,'rate').translate('k','claude-haiku-5-5',request),/429/);
  const partial=new ClaudeClient(async()=>Response.json({stop_reason:'end_turn',content:[{type:'text',text:'{"translations":[{"id":"b","text":"Gölge ordusunu koruyacağım."}]}'}]}));
  assert.deepEqual((await partial.translate('k','claude-haiku-5-5',request)).translations,[null,'Gölge ordusunu koruyacağım.'],'eksik balon null, diğeri gösterilir');
  await assert.rejects(()=>new ClaudeClient(async()=>Response.json({stop_reason:'refusal',content:[]})).translate('k','claude-haiku-5-5',request),/reddetti/);
  let n=0;const retry=new ClaudeClient(async(u,i)=>{n++;const body=JSON.parse(i.body);if(body.output_config?.format)return Response.json({type:'error',error:{type:'invalid_request_error',message:'output_config.format is not supported'}},{status:400});return Response.json({stop_reason:'end_turn',content:[{type:'text',text:'```json\n{"translations":[{"id":"probe","text":"Dinliyorum."}]}\n```'}]});});
  assert.equal(await retry.probe('k','claude-haiku-5-5'),'Dinliyorum.');assert.equal(n,2);assert.equal(await retry.probe('k','claude-haiku-5-5'),'Dinliyorum.');assert.equal(n,3,'ikinci istekte şema denenmez');
  assert.equal(C.options({translationMode:'claude'}).translationMode,'claude');assert.equal(C.options({}).claudeModel,'claude-haiku-5-5');assert.equal(C.options({claudeModel:'gpt-4'}).claudeModel,'claude-haiku-5-5');});
fs.writeFileSync(path.join(__dirname,'translation-results.json'),JSON.stringify(tests,null,2));console.log('NOT: Protokol yanıtları gerçek çeviri kalitesi testi değildir.');
})().catch(e=>{console.error(e);process.exitCode=1;});
