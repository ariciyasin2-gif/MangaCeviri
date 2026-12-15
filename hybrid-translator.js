(function(root) {
  'use strict';
  const C = root.MangaFlowTranslation;
  const REVISION = 'select-v7';
  // Sayfa başına tek Gemma isteği. ollama-client.js içindeki HYBRID_LINES ve HYBRID_CHARS ile aynı kalmalı.
  const REVIEW_LINES = 6, REVIEW_CHARS = 1200;
  // Yalnızca tek anlamlı, tam ve olumlu geçmiş zaman kalıpları. İsim, zaman veya niteleyici eklenmişse modele bırak.
  const transfer = {
    'gave:to':'verdim', 'handed:to':'teslim ettim', 'sent:to':'gönderdim',
    'passed:to':'uzattım', 'returned:to':'geri verdim', 'showed:to':'gösterdim',
    'left:with':'bıraktım', 'entrusted:to':'emanet ettim', 'delivered:to':'teslim ettim',
    'brought:to':'getirdim', 'lent:to':'ödünç verdim'
  };
  const phrases = new Map([
    ["i'm all ears","Dinliyorum"],["long time no see","Uzun zamandır görüşmüyoruz"],
    ["you're pulling my leg","Benimle dalga geçiyorsun"],["give me a break","Yapma artık"],
    ["you've got to be kidding me","Şaka yapıyor olmalısın"],["over my dead body","Ancak cesedimi çiğneyerek"],
    ["not on my watch","Ben buradayken olmaz"],["what a relief","Çok şükür"],
    ["it's none of your business","Seni ilgilendirmez"],["that's easier said than done","Söylemesi kolay"],
    ["it can't be helped","Yapacak bir şey yok"],["it's up to you","Karar senin"],
    ["don't get me wrong","Beni yanlış anlama"],["don't mention it","Lafı bile olmaz"],
    ["i owe you one","Sana bir iyilik borçluyum"],["it's a piece of cake","Çocuk oyuncağı"]
  ]);
  function localLine(balloon,dict,history=[]) {
    const s=balloon.text.trim().replace(/[’‘]/g,"'").toLowerCase();
    if(C.terms(balloon.text,dict).length) return null;
    const m=s.match(/^i (\w+) (it|them) (to|with) (him|her|them)([.!]?)$/);
    if(m) {
      const verb=transfer[m[1]+':'+m[3]];
      if(verb && !(m[2]==='them' && m[4]==='them')) {
        return (m[2]==='it'?'Onu ':'Onları ')+(m[4]==='them'?'onlara ':'ona ')+verb+(m[5]||'.');
      }
    }
    // Önceki balon birebir anlamı destekliyorsa deyim kısayoluna başvurma.
    const recent=history.join(' ');
    if ((/piece of cake/.test(s) && /\b(?:cake|eat|dessert|slice|bake|birthday)\b/i.test(recent))
      || (/give me a break/.test(s) && /\b(?:rest|tired|work|shift|minute|pause)\b/i.test(recent))
      || (/pulling my leg/.test(s) && /\b(?:foot|leg|ankle|hurt|pain|grab)\b/i.test(recent))
      || (/don.t mention it/.test(s) && /\b(?:secret|tell|promise|hide)\b/i.test(recent))) return null;
    const exact=phrases.get(s.replace(/[.!]$/,''));
    return exact ? exact+(s.endsWith('!')?'!':'.') : null;
  }
  const pronoun=/\b(it|this|that|him|her|them|they)\b/i;
  function needsPrior(request) {
    const dict=C.protectedGlossary(request);
    return request.balloons.some(balloon=>/piece of cake|give me a break|pulling my leg|don.t mention it/i.test(balloon.text)||pronoun.test(balloon.text)&&!localLine(balloon,dict));
  }
  const check = signal => { if (signal?.aborted) throw new DOMException('İptal edildi','AbortError'); };
  function identity(gemma) {
    return {id:'hybrid', model:C.OPUS.model+' + '+gemma.model,
      version:[REVISION,C.OPUS.version,gemma.version].join('|'), gemma};
  }

  // Anlam bozan OPUS hataları için ölçütler. Yalnızca hangi satırın Gemma'ya gideceğini seçer; çeviriyi kendisi değiştirmez.
  const NEGATIVE_EN=/\b(?:not|no|never|nobody|nothing|nowhere|none|neither|nor|cannot)\b|n't\b/i;
  // Türkçe olumsuzluk: değil/yok/hiç/asla/hayır, -me/-ma ile kurulan fiiller (gelmedim, yapmayacağım, gitmiyor, olmaz, yapma).
  const NEGATIVE_TR=/(?:^|[^\p{L}])(?:değil|yok|hiç|hiçbir|asla|hayır|olmaz|sakın|kimse|ne de)(?=[^\p{L}]|$)|\p{L}{2,}m[ae](?:d|y|z|m|n|s|l|k|ğ|ş|[.!?,…]|$|\s)|\p{L}{2,}m[ıiuü]yor|\p{L}{2,}(?:[ae]m[ae]|[ae]m[ıiuü])|\p{L}{2,}m[ae]z/iu;
  // "No" tek başına ünlem olabilir ("No, wait!"); onun dışındaki olumsuzluk anlamı tersine çevirir.
  const negated=s=>NEGATIVE_EN.test(s.replace(/^\W*no\b(?=\s*[,!.?]|$)/i,'').replaceAll('’',"'"));
  const keepsNegation=t=>NEGATIVE_TR.test(t);
  // OPUS'un kelime kelime çevirdiği deyim ve öbek fiiller.
  const IDIOM=/\b(?:get away with|give up|gave up|giving up|look forward|come on|figure (?:it )?out|screw(?:ed)? up|pull(?:ed)? (?:it )?off|break(?:s)? down|make it|made it|no way|what the hell|about to|kidding|mess(?:ing)? with|count on|hang in there|cut it out|knock it off|back off|bring it on|let (?:it|me) go|got this|take care|my bad|for real|in charge|run out|ran out|show off|put up with|catch up|hold on|right away|at all|after all|by the way)\b/i;
  // Aynı kelime art arda üç kez ya da aynı iki kelimelik öbek iki kez (kaynakta yokken): OPUS'un takılıp kaldığı çıktı.
  const looped=(tr,s)=>{
    const w=(tr.toLocaleLowerCase('tr').match(/\p{L}+/gu)||[]), src=s.toLowerCase();
    for(let i=2;i<w.length;i++)if(w[i]===w[i-1]&&w[i]===w[i-2]&&!/(\b\w+\b)[\s,!.]+\1[\s,!.]+\1/i.test(src))return true;
    const pairs=new Set();
    for(let i=1;i<w.length;i++){const p=w[i-1]+' '+w[i];if(w[i-1]!==w[i]&&pairs.has(p)&&w.length>=6&&!/(\b\w+\s+\w+\b).*\1/i.test(src))return true;pairs.add(p);}
    return false;
  };

  // OPUS zor bir cümleyi zaten doğru çevirmiş olabilir. Uzunluk tek başına seçim nedeni değildir.
  function risk(b, tr, dict) {
    const s=b.text, words=s.match(/[a-z]+(?:'[a-z]+)?/gi)||[];
    if (s.length>400 || words.length<2) return 0;
    if (C.issue(tr,b,dict) || tr.toLowerCase()===s.toLowerCase()) return 5;
    if (negated(s) && !keepsNegation(tr)) return 5;
    if (looped(tr,s)) return 5;
    if (C.englishLeft(tr,s,dict).length) return 4;
    if (words.length>=6 && (tr.length<s.length*.39 || tr.length>s.length*2.5)) return 4;
    if (/\b(?:it|that|this|them)\s+(?:to|with|for|from)\s+(?:him|her|them|us|me|you)\b/i.test(s)) {
      const recipient=s.match(/\bto\s+(him|her|them)\b/i);
      if(recipient && (recipient[1].toLowerCase()==='them'?/\bonlara\b/i:/\bona\b/i).test(tr))return 0;
      return 4;
    }
    if (/\?\s*$/.test(s) && !/\?/.test(tr)) return 3;
    if (IDIOM.test(s)) return 3;
    if (/\b(?:would|could|should|might|must)(?:n't)? have\b|\b(?:if only|as if|even though|unless|no matter|would rather|what if|had better|used to)\b/i.test(s)) return 3;
    if (words.length>=14 && /\b(if|but|because|though|when|while|until|before|after|despite)\b/i.test(s)) return 2;
    return 0;
  }

  function acceptable(candidate,b,dict,old,context) {
    if(C.issue(candidate,b,dict) || /[\r\n]/.test(candidate)) return false;
    const t=candidate.trim().toLowerCase();
    const english=t.match(/\b(?:the|you|they|him|her|your|with|should|could|this|that|it|to|for|me|my|of|from|would|have|them|are|was|will)\b/gi)||[];
    if (english.length>=2) return false;
    if(t===b.text.trim().toLowerCase() || t===old?.trim().toLowerCase()) return false;
    if(Array.isArray(context) && context.some(line=>String(line).trim().toLowerCase()===t))return false;
    if(C.splitSentences(candidate).length>C.splitSentences(b.text).length) return false;
    // Kaynak olumsuzsa düzeltme de olumsuz kalmalı; Gemma'nın anlamı tersine çeviren çıktısı OPUS'un yerine geçmez.
    if (negated(b.text) && !keepsNegation(candidate)) return false;
    if (looped(candidate,b.text)) return false;
    // Sansür veya serbest özet yerine kaynakta olmayan zaman/olay eklerini reddet.
    if (/(?:^|\s)yarın(?:\s|$|[.,!?])/i.test(t) && !/\btomorrow\b/i.test(b.text)) return false;
    if (/(?:^|\s)dün(?:\s|$|[.,!?])/i.test(t) && !/\byesterday\b/i.test(b.text)) return false;
    if (/\b(?:sonra|ardından)\b/i.test(t) && !/\b(?:after|then|later|next)\b/i.test(b.text)) return false;
    if(/\byesterday\b/i.test(b.text) && !/(?:^|\s)dün(?:\s|$|[.,!?])/i.test(t))return false;
    if(t.length > b.text.length*2.3+10 || t.length < b.text.length*.28) return false;
    if (/\b(?:it|that|this|them)\s+(?:to|with|for|from)\s+(?:him|her|them)\b/i.test(b.text)
      && !/\b(?:ona|ondan|onda|onunla|onlara|onlarda|onlardan|onlarla|onun)\b/i.test(t)) return false;
    return true;
  }

  class HybridTranslator {
    constructor({opus, describeGemma, refine}) {
      this.opus=opus;
      this.describeGemma=describeGemma;
      this.refine=refine;
      this.reviewCache=new Map();
      this.opusCache=new Map();
    }
    clear() {
      this.reviewCache.clear();
      this.opusCache.clear();
    }
    clearCache() { this.clear(); }
    remember(map,key,value) {
      if(map.size>=256)map.delete(map.keys().next().value);
      map.set(key,value);
    }
    async describe(options,signal) {
      check(signal);
      if(!options.ollamaEnabled)throw Error('Hibrit mod için yerel Ollama bağlantısını açın.');
      try {
        const gemma=await this.describeGemma(options,signal);
        check(signal);
        return {engine:identity(gemma), warnings:[]};
      } catch(e) {
        check(signal);
        if(!options.allowOpusFallback)throw e;
        return {engine:C.OPUS,warnings:['Hibrit modda TranslateGemma hazır değil. İzninizle OPUS-MT kullanılıyor. '+e.message]};
      }
    }
    async translate(raw,options,expected,signal,onDraft) {
      check(signal);
      if(!options.ollamaEnabled || options.translationMode!=='hybrid')throw Error('Hibrit mod kapalı.');
      const start=performance.now(), request=C.normalizeRequest(raw), {balloons,glossary}=request;
      if(expected.id==='opus')return this.opus({balloons,glossary},signal);
      const dict=C.protectedGlossary(request);
      const keys=balloons.map(b=>JSON.stringify([C.OPUS.version,C.PROMPT_VERSION,b.text,C.terms(b.text,dict)]));
      const fixed=balloons.map((b,i)=>localLine(b,dict,[...(request.previous||[]).map(r=>r.en), ...balloons.slice(Math.max(0,i-3),i).map(x=>x.text)].slice(-3)));
      const values=fixed.map((line,i)=>line||this.opusCache.get(keys[i]));
      const pending=new Map();
      for(const [i,b] of balloons.entries())if(!values[i])pending.set(keys[i],b);
      const misses=[...pending.values()];
      const computed=new Map(), pendingKeys=[...pending.keys()],warnings=[];
      const local=fixed.filter(Boolean).length;
      const metrics={opus:misses.length,local,reused:balloons.length-local-misses.length,selected:0,revised:0,requests:0,reviewHits:0,context:0};
      const snapshot=()=>values.map((v,i)=>v||computed.get(keys[i])||null);
      const show=rows=>{
        check(signal);
        metrics.firstMs??=Math.round(performance.now()-start);
        onDraft?.(rows);
        check(signal);
      };
      // Aynı görselin bütün OPUS parçalarını bitirip ekranda göster. Gemma'ya bundan sonra geç.
      if(misses.length && values.some(Boolean))show(snapshot());
      for(let from=0;from<misses.length;from+=6) {
        const part=misses.slice(from,from+6);
        const fast=await this.opus({balloons:part,glossary},signal);
        check(signal);
        const lines=C.settle(fast.translations,{balloons:part,glossary});
        for(const w of fast.warnings||[])if(!warnings.includes(w))warnings.push(w);
        for(const [i,tr] of lines.entries()) {
          const key=pendingKeys[from+i];
          computed.set(key,tr);
          if(!C.issue(tr,part[i],dict))this.remember(this.opusCache,key,tr);
        }
        if(from+part.length<misses.length)show(snapshot());
      }
      const translations=C.settle(snapshot(),request);
      metrics.firstMs??=Math.round(performance.now()-start);
      // En riskli satırlar, sayfa sınırına sığdığı kadar tek istekte incelenir. Okuma sırası korunur.
      const picks=[];
      let chars=0;
      const ranked=balloons.map((b,i)=>({i,score:fixed[i]?0:risk(b,translations[i],dict)}))
        .filter(p=>p.score).sort((a,b)=>b.score-a.score||a.i-b.i);
      for(const p of ranked) {
        const size=balloons[p.i].text.replace(/\s+/g,' ').length+(picks.length?1:0);
        if(picks.length>=REVIEW_LINES || chars+size>REVIEW_CHARS) continue;
        picks.push(p);
        chars+=size;
      }
      picks.sort((a,b)=>a.i-b.i);
      metrics.selected=picks.length;
      let fallback=false;
      // Son üç İngilizce replik; mevcut sayfadan ve request.previous'tan beslenir.
      const contextFor=first=>{
        const target=balloons[first];
        const current=balloons.slice(Math.max(0,first-3),first).map(b=>b.text);
        const history=(request.previous||[]).slice(-3).map(row=>row.en);
        return [...history,...current].filter((line,i,all)=>typeof line==='string'&&line.trim()&&line.trim()!==target.text&&all.indexOf(line)===i).slice(-3).map(line=>line.trim());
      };
      const review=async group=>{
        const context=contextFor(group[0].i);
        const selected=group.map(p=>balloons[p.i]);
        const key=JSON.stringify([expected.version,selected.map(b=>b.text),Object.entries(dict),context]);
        const cached=this.reviewCache.get(key);
        let output;
        try {
          output=cached||await this.refine({balloons:selected,glossary},expected.gemma,context.length?context:null,signal);
          check(signal);
          if(output.translations?.length!==group.length)throw Error('TranslateGemma balon sayısı değişti.');
        } catch(e) {
          check(signal);
          // Çok satırlı yanıtta satırlar birleşirse yalnızca bu durumda ikiye bölüp yeniden dene.
          if(group.length>1 && /satır sayısı|balon sayısı/.test(e?.message||'')) {
            const half=Math.ceil(group.length/2);
            await review(group.slice(0,half));
            await review(group.slice(half));
            return;
          }
          throw e;
        }
        for(const [k,{i}] of group.entries()) {
          const tr=output.translations[k];
          if(acceptable(tr,balloons[i],dict,translations[i],context)) {
            translations[i]=tr.trim();
            metrics.revised++;
          }
        }
        if(!cached && output.translations.every((tr,i)=>!C.issue(tr,selected[i],dict)))this.remember(this.reviewCache,key,output);
        metrics.requests+=cached?0:output.metrics?.requests||0;
        metrics.reviewHits+=cached||output.metrics?.requests===0?1:0;
        metrics.context+=output.metrics?.context||0;
      };
      if(picks.length) {
        show([...translations]);
        try {
          await review(picks);
        } catch(e) {
          check(signal);
          if(!options.allowOpusFallback)throw e;
          fallback=true;
          warnings.push('Hibrit iyileştirme yapılamadı. İzninizle OPUS-MT sonucu korundu. '+e.message);
        }
      }
      metrics.elapsedMs=Math.round(performance.now()-start);
      return {translations,engine:fallback&&!metrics.revised?C.OPUS:expected,skipCache:fallback,warnings,metrics};
    }
  }
  root.MangaFlowHybrid={HybridTranslator,identity,risk,acceptable,localLine,needsPrior};
})(globalThis);
