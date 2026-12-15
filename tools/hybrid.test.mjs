import test from 'node:test';
import assert from 'node:assert/strict';
import {OllamaClient} from '../ollama-client.js';
import '../hybrid-translator.js';
const C=globalThis.MangaFlowTranslation;
const {HybridTranslator,identity}=globalThis.MangaFlowHybrid;
const opts=C.options({translationMode:'hybrid',ollamaEnabled:true});
const model={id:'ollama',model:C.GEMMA_MODEL,version:'test'};
const expected=identity(model);
const req={balloons:[{id:'a',text:'Where is the key?'},{id:'b',text:'I left it with him yesterday.'},{id:'c',text:'Run!'}]};
const base=['Anahtar nerede?','Dün onunla bıraktım.','Kaç!'];
const make=(refine,describeGemma=async()=>model)=>new HybridTranslator({
  opus:async request=>({translations:request.balloons.map(b=>base['abc'.indexOf(b.id)]),engine:C.OPUS,warnings:[]}),
  refine,describeGemma
});
test('Hibrit onay olmadan Ollama bağlantısı kurmaz',async()=>{
  let calls=0;
  const h=make(()=>calls++,()=>calls++);
  await assert.rejects(()=>h.describe({...opts,ollamaEnabled:false}),/açın/);
  await assert.rejects(()=>h.translate(req,{...opts,ollamaEnabled:false},expected),/kapalı/);
  assert.equal(calls,0);
});
test('Kısa replik için Gemma üretim çağrısı yok',async()=>{
  let calls=0;
  const h=make(()=>calls++);
  const result=await h.translate({balloons:[req.balloons[2]]},opts,expected);
  assert.equal(calls,0);
  assert.deepEqual(result.translations,['Kaç!']);
});
test('Önce OPUS gösterilir, sadece riskli balon güncellenir, okuma sırası korunur',async()=>{
  let draft;
  const h=make(async (request,engine,context)=>{
    assert.deepEqual(draft,base);
    assert.deepEqual(request.balloons,[req.balloons[1]]);
    assert.deepEqual(context,['Where is the key?']);
    assert.equal(engine,model);
    return {translations:['Dün onu ona bıraktım.']};
  });
  const r=await h.translate(req,opts,expected,undefined,v=>{draft=v;});
  assert.deepEqual(r.translations,['Anahtar nerede?','Dün onu ona bıraktım.','Kaç!']);
  assert.equal(r.metrics.revised,1);
});
test('Önceki sayfanın son satırı bağlamdır, ek sayı reddedilir',async()=>{
  const one={balloons:[req.balloons[1]],previous:[{en:'Where is my bag?',tr:'Çantam nerede?'}]};
  const h=make(async (r,e,c)=>{assert.deepEqual(c,[one.previous[0].en]);return {translations:['Ona 3 tane bıraktım.']};});
  assert.deepEqual((await h.translate(one,opts,expected)).translations,[base[1]]);
  assert.notEqual(await C.storageIdentity(expected,one),await C.storageIdentity(expected,{...one,previous:[]}));
  assert.notEqual(await C.storageIdentity(expected,one),await C.storageIdentity(identity({...model,version:'new'}),one));
});
test('Hatalı çıktı geçerli satırların üstüne yazılmaz, taşıma hatası izinsiz gizlenmez',async()=>{
  for(const text of [null,'','Anahtar nerede?','Onu bıraktım.','Give it to him!', 'Give it to ona!','Ona ver.\nOnu ona bırak.']){
    const h=make(async()=>({translations:[text]}));
    assert.deepEqual((await h.translate(req,opts,expected)).translations,base);
  }
  const h=make(async()=>{throw Error('yerel hata');});
  await assert.rejects(()=>h.translate(req,opts,expected),/yerel hata/);
  const r=await h.translate(req,{...opts,allowOpusFallback:true},expected);
  assert.equal(r.engine.id,'opus');
  assert.match(r.warnings[0],/yerel hata/);
});
test('Kaydırmada iptal edilen yanıt kullanılmaz',async()=>{
  const ac=new AbortController();
  const h=make(async()=>{ac.abort();return {translations:['Ona bıraktım.']};});
  await assert.rejects(()=>h.translate(req,{...opts,allowOpusFallback:true},expected,ac.signal),{name:'AbortError'});
});
test('Aynı metin ve bağlam tek üretim gerektirir, farklı bağlam yeniden işlenir',async()=>{
  let calls=0;
  const client=new OllamaClient(async(url,init)=>{
    if(url.endsWith('/api/tags'))return Response.json({models:[{name:C.GEMMA_MODEL,digest:'e'.repeat(64)}]});
    calls++;
    const message=JSON.parse(init.body).messages[0].content;
    assert.ok(message.endsWith(req.balloons[1].text));
    return Response.json({done:true,message:{content:'Ona bıraktım.'}});
  });
  const engine=await client.describe(opts);
  for(const prev of ['Is it safe?','Is it safe?','Where is it?']){
    const r=await client.refine({balloons:[req.balloons[1]]},opts,null,engine,prev);
    assert.deepEqual(r.translations,['Ona bıraktım.']);
  }
  assert.equal(calls,2);
});

test('Kalıp motoru sınırlı ve sözlük öncelikli, ek sözcükler kaybolmaz', async()=>{
  const {localLine,needsPrior}=globalThis.MangaFlowHybrid;
  const line=(text,dict={})=>localLine({text},dict);
  assert.equal(line('I handed it to her!'),'Onu ona teslim ettim!');
  assert.equal(line('I left it with him.'),'Onu ona bıraktım.');
  assert.equal(line('I sent them to her.'),'Onları ona gönderdim.');
  assert.equal(line('It’s up to you.'),'Karar senin.');
  assert.equal(line('I sent it to her.',{sent:'ilettim'}),null);
  for(const text of ['I never gave it to him.','I sent it to her yesterday.','I left it with her?','I gave it to Jinwoo.','I gave it to him 3 times.']) assert.equal(line(text),null);
  assert.equal(needsPrior({balloons:[{text:'I sent it to her.'}]}),false);
  const h=new HybridTranslator({opus:()=>assert.fail(),refine:()=>assert.fail()});
  const r=await h.translate({balloons:[{text:'I gave it to him.'},{text:"I'm all ears."}]},opts,expected);
  assert.equal(r.metrics.local,2);
  assert.deepEqual(r.translations,['Onu ona verdim.','Dinliyorum.']);
});
test('Uzun görselde önce tüm OPUS parçaları, sonra seçici Gemma incelemesi',async()=>{
  const events=[];
  const h=new HybridTranslator({
    opus:async ({balloons})=>{events.push('opus'+balloons.length);return {translations:balloons.map(b=>b.id==='0'?'Dün onunla bıraktım.':'Biraz bekle.')};},
    refine:async ()=>{events.push('gemma');return {translations:['Dün onu ona bıraktım.']};}
  });
  const balloons=Array.from({length:9},(_,i)=>({id:String(i),text:i?'Please wait'+'.'.repeat(i):req.balloons[1].text}));
  const r=await h.translate({balloons},opts,expected,null,rows=>events.push('shown'+rows.filter(Boolean).length));
  assert.deepEqual(events,['opus6','shown6','opus3','shown9','gemma']);
  assert.equal(r.translations[0],'Dün onu ona bıraktım.');
  assert.equal(r.translations.length,9);
});
test('Tekrarlanan balonlar, yeni kimlikler ve değişen sözlük için doğru önbellek',async()=>{
  let calls=0,reviews=0;
  const h=new HybridTranslator({
    opus:async ({balloons,glossary})=>{calls++;return {translations:balloons.map(()=>glossary.left||'Dün onunla bıraktım.')};},
    refine:async ()=>{reviews++;return {translations:['Dün onu ona bıraktım.']};}
  });
  const one={balloons:[req.balloons[1]]};
  await h.translate(one,opts,expected);
  const hit=await h.translate({balloons:[{...one.balloons[0],id:'other'}]},opts,expected);
  assert.equal(hit.metrics.reviewHits,1);
  assert.equal(calls,1);assert.equal(reviews,1);
  await h.translate({...one,previous:[{en:'Where is my coat?',tr:'Ceketim nerede?'}]},opts,expected);
  assert.equal(calls,1);assert.equal(reviews,2);
  await h.translate({...one,glossary:{left:'bıraktım'}},opts,expected);
  assert.equal(calls,2);
  h.clear();await h.translate(one,opts,expected);assert.equal(calls,3);
});
test('Aynı iki satırın bağlam ve hedef olarak kullanılması ayrı kaydedilir',async()=>{
  const c=new OllamaClient(async(url,init)=>{if(url.endsWith('/api/tags'))return Response.json({models:[{name:C.GEMMA_MODEL,digest:'f'.repeat(64)}]});const prompt=JSON.parse(init.body).messages[0].content;return Response.json({done:true,message:{content:prompt.includes('Translate each following English line into Turkish. Output exactly 2')?'Nerede?\nBurada.':'Burada.'}});});
  const e=await c.describe(opts);
  const one={balloons:[{id:'2',text:'Here.'}]},two={balloons:[{id:'1',text:'Where?'},...one.balloons]};
  await c.refine(one,opts,null,e,'Where?');
  assert.equal(c.cachedReview(two,e),null);
  assert.equal(c.cachedReview(one,e,'Where?').metrics.requests,0);
  assert.equal((await c.refine(two,opts,null,e)).translations.length,2);
});
test('İki hedefe de önceki üç İngilizce replik bağlam olur; bağlam hedef çıktısına eklenmez',async()=>{
  const balloons=[{id:'0',text:'I saw him yesterday.'},{id:'1',text:'I gave it to him yesterday.'},{id:'2',text:'I sent it to her yesterday.'}];
  let seen;
  const h=new HybridTranslator({opus:async({balloons})=>({translations:balloons.map(()=> 'Bir çeviri.') }),refine:async(r,e,c)=>{seen={count:r.balloons.length,context:c};return {translations:['Nereye gitti?','Ona verdim.']};}});
  const r=await h.translate({balloons,previous:[{en:'He was here.',tr:'Buradaydı.'}]},opts,expected);
  assert.equal(seen.count,2);assert.deepEqual(seen.context,['He was here.','I saw him yesterday.']);assert.equal(r.translations.length,3);
});
test('Önizleme sonrasında iptal gemma üretimi başlatmaz',async()=>{
  const ac=new AbortController();let reviewed=false;
  const h=make(async()=>{reviewed=true;});
  await assert.rejects(()=>h.translate(req,opts,expected,ac.signal,()=>ac.abort()),{name:'AbortError'});
  assert.equal(reviewed,false);
});
const riskyPage=n=>Array.from({length:n},(_,i)=>({id:String(i),text:['I gave it to him yesterday.','I sent it to her yesterday.','I left it with him yesterday.'][i%3]+(i%2?'':' Really.')}));
const opusPlain=async({balloons})=>({translations:balloons.map(()=> 'Bir çeviri yaptım.')});
const gemmaLines=balloons=>balloons.map(b=>/to her/.test(b.text)?'Dün onu ona gönderdim.':/with him/.test(b.text)?'Dün onu ona bıraktım.':'Dün onu ona verdim.');
test('Sayfadaki riskli satırlar tek Gemma isteğinde, okuma sırasıyla ve sınır içinde incelenir',async()=>{
  const calls=[];
  const h=new HybridTranslator({opus:opusPlain,refine:async r=>{calls.push(r.balloons.map(b=>b.id));return {translations:gemmaLines(r.balloons),metrics:{requests:1}};}});
  const r=await h.translate({balloons:riskyPage(8)},opts,expected);
  assert.equal(calls.length,1);
  assert.equal(calls[0].length,6);
  assert.deepEqual(calls[0],[...calls[0]].sort((a,b)=>a-b));
  assert.equal(r.metrics.selected,6);assert.equal(r.metrics.revised,6);assert.equal(r.metrics.requests,1);
  assert.equal(r.translations.length,8);
});
test('Satır sayısı tutmazsa grup ikiye bölünür; bağlantı hatası bölünmez',async()=>{
  let calls=0;
  const h=new HybridTranslator({opus:opusPlain,refine:async r=>{calls++;if(r.balloons.length>3)throw Error('TranslateGemma yanıtı eksik veya satır sayısı değişti.');return {translations:gemmaLines(r.balloons),metrics:{requests:1}};}});
  const r=await h.translate({balloons:riskyPage(6)},opts,expected);
  assert.equal(calls,3);assert.equal(r.metrics.revised,6);
  calls=0;
  const down=new HybridTranslator({opus:opusPlain,refine:async()=>{calls++;throw Error('Ollama bağlantısı kurulamadı.');}});
  const fb=await down.translate({balloons:riskyPage(6)},{...opts,allowOpusFallback:true},expected);
  assert.equal(calls,1);assert.equal(fb.engine.id,'opus');
});
test('Ollama istemcisi sayfa incelemesinde altı satıra kadar izin verir',async()=>{
  const c=new OllamaClient(async(url,init)=>{if(url.endsWith('/api/tags'))return Response.json({models:[{name:C.GEMMA_MODEL,digest:'9'.repeat(64)}]});const n=JSON.parse(init.body).messages[0].content.match(/Output exactly (\d+)/)[1];return Response.json({done:true,message:{content:Array.from({length:+n},(_,i)=>'Satır '+i).join('\n')}});});
  const e=await c.describe(opts),lines=n=>({balloons:Array.from({length:n},(_,i)=>({id:String(i),text:'Line number '+i+'.'}))});
  assert.equal((await c.refine(lines(6),opts,null,e)).translations.length,6);
  await assert.rejects(()=>c.refine(lines(7),opts,null,e),/sınırı/);
});

// Anlam bozan OPUS hataları Gemma'ya öncelikle gönderilir; Gemma'nın anlamı tersine çeviren çıktısı kabul edilmez.
test('Olumsuzluğu kaybolan, takılan, soru işareti düşen ve deyim içeren satır riskli sayılır',()=>{
  const {risk}=globalThis.MangaFlowHybrid,r=(s,tr)=>risk({text:s},tr,{});
  assert.equal(r("I don't know what you're talking about.",'Neden bahsettiğini biliyorum.'),5);
  assert.equal(r("I don't know what you're talking about.",'Neden bahsettiğini bilmiyorum.'),0);
  for(const [s,tr] of [['I will never forgive you.','Seni asla affetmeyeceğim.'],["It's not your fault.",'Senin hatan değil.'],['There is nothing left.','Hiçbir şey kalmadı.'],
    ["I couldn't save her.",'Onu kurtaramadım.'],["We shouldn't be here.",'Burada olmamalıyız.'],['I am not afraid of you.','Senden korkmuyorum.'],['No, I am going with you.','Seninle geliyorum.']])
    assert.equal(r(s,tr),0,s+' → '+tr);
  assert.equal(r('Stop it right now please.','Dur dur dur hemen lütfen.'),5);
  assert.equal(r('Stop, stop, stop it!','Dur, dur, dur!'),0,'kaynaktaki tekrar korunur');
  assert.equal(r('Are you coming with us?','Bizimle geliyor musun'),3);
  assert.equal(r('Are you coming with us?','Bizimle geliyor musun?'),0);
  assert.equal(r('I gave up a long time ago.','Uzun zaman önce vazgeçtim.'),3);
});
test('Gemma düzeltmesi olumsuzluğu kaldırır veya takılırsa OPUS satırı korunur',()=>{
  const {acceptable}=globalThis.MangaFlowHybrid,b={text:"I can't let you go alone."};
  assert.equal(acceptable('Seni yalnız bırakamam.',b,{},'Yalnız gitmene izin veremem.',[]),true);
  assert.equal(acceptable('Seni yalnız bırakabilirim.',b,{},'Yalnız gitmene izin veremem.',[]),false);
  assert.equal(acceptable('Gitme gitme gitme yalnız.',{text:'Do not go there alone, please.'},{},'Oraya yalnız gitme lütfen.',[]),false);
});

test('No one olumsuzdur, No, wait! ünlemi olumsuz fiil gerektirmez',()=>{
  const {acceptable,risk}=globalThis.MangaFlowHybrid;
  const b={text:'No one can enter.'};
  assert.equal(risk(b,'Herkes girebilir.',{}),5);
  assert.equal(acceptable('Herkes girebilir.',b,{},'Kimse giremez.',[]),false);
  assert.equal(acceptable('Kimse giremez.',b,{},'Herkes girebilir.',[]),true);
  assert.equal(acceptable('Dur, bekle!',{text:'No, wait!'},{},'Hayır, bekle!',[]),true);
  assert.equal(acceptable('Ya +10 HP alırsam?',{text:'What if I get -10 HP?'},{},'Ya -10 HP alırsam?',[]),false);
});
