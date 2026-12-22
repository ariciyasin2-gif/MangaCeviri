(function (root) {
  "use strict";
  const PROMPT_VERSION = "manga-tr-7";
  const OPUS = Object.freeze({ id: "opus", model: "onnx-community/opus-mt-tc-big-en-tr", version: "ce128ea8-q8-vocabfix1-sentences5" });
  // Chrome's built-in on-device Translator API. The provider appends the browser major version, since the model ships with Chrome.
  // The offscreen engine (translation-worker) never receives this mode; content.js maps it to OPUS when the API is unusable.
  const CHROME = Object.freeze({ id: "chrome", model: "chrome-builtin-translator/en-tr", version: "chrome-translator-v1" });
  const MODES = Object.freeze(["opus", "chrome", "ollama", "claude", "hybrid"]);
  const CLAUDE_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
  const DEFAULT_SETTINGS = { autoTranslate:true, showOriginal:false, fontScale:1, matchTextStyle:true, matchTextColor:true, overlayFont:"", profile:"balanced", readingDirection:"ltr", translationMode:"opus", ollamaEnabled:false, ollamaEndpoint:"http://127.0.0.1:11434", allowOpusFallback:false, claudeModel:"claude-haiku-5-5", glossary:{}, debugMock:false };
  function normalizeOverlayFont(value) { if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value)) return ""; const name=value.trim(); return name.length<=80?name:""; }
  function sanitizeSettings(raw) {
    const s={...DEFAULT_SETTINGS,...raw??{}};
    s.fontScale=Math.min(1.6,Math.max(0.6,Number(s.fontScale)||1)); s.matchTextStyle=s.matchTextStyle!==false; s.matchTextColor=s.matchTextColor!==false; s.overlayFont=normalizeOverlayFont(s.overlayFont);
    if(s.profile!=="fast"&&s.profile!=="balanced")s.profile="balanced";
    s.autoTranslate=!!s.autoTranslate; s.showOriginal=!!s.showOriginal; s.debugMock=!!s.debugMock; delete s.ocrEngine; delete s.storyContext;
    return {...s,...options(s),...memoryOptions(s)};
  }
  /** ONNX iş parçacığı sayısı. OCR ve çeviri aynı anda çalıştığından çekirdekler paylaşılır; izolasyon yoksa SharedArrayBuffer da yoktur. */
  function wasmThreads(scope = root) {
    const cores = scope.navigator?.hardwareConcurrency || 1;
    return scope.crossOriginIsolated && cores >= 4 ? Math.max(2, Math.min(4, Math.floor(cores / 4))) : 1;
  }
  // Ollama ile çalışan çeviri modeli; JSON/sistem istemi yerine kendi tek mesajlık istem biçimini kullanır.
  const GEMMA_MODEL = "translategemma:4b";
  // Kısa istem bilerek: işlemcide sürenin çoğu istemi okumaya gidiyor (resmî 84 token'lık istem ~7,8 sn, bu ~4,6 sn / balon).
  function gemmaPrompt(text) {
    return "Translate this English (en) manga text into natural Turkish (tr). Preserve names, meaning, tense, negation, and each number as many times as in the original. Add no events or details. Return only the translation:\n\n" + text;
  }
  function glossary(raw) {
    const entries = typeof raw === "string" ? raw.split(/\r?\n/).filter(line => line.trim()).map(line => { const i = line.indexOf("="); return i < 0 ? [line.trim(), line.trim()] : [line.slice(0, i).trim(), line.slice(i + 1).trim()]; }) : Object.entries(raw || {});
    const out = Object.create(null);
    for (const [a, b] of entries.slice(0, 64)) if (a && b && a.length <= 80 && String(b).length <= 80 && !/[\r\n]/.test(a + b)) out[a] = String(b);
    return out;
  }
  /** Adresin kökeni izin kalıbına çevrilebilir mi? "https://*" ve "https://*.com" geçerli URL sayılır ama kalıpta bütün siteler demektir. */
  function literalHost(url) {
    return /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/i.test(url?.hostname || "");
  }
  // Yanıt gövdesini en fazla `limit` bayta kadar okur. Content-Length yoksa ya da yanlışsa sınır aşıldığı anda indirmeyi keser;
  // böylece çok büyük bir görsel belleğe tamamen inmeden reddedilir.
  const IMAGE_LIMIT = 24 * 1024 * 1024;
  // Sunucunun Content-Type başlığı veri adresine olduğu gibi yazılmaz: parametreler ve görsel olmayan türler atılır.
  // Bilinmeyen türde "image/png" kullanılır; tarayıcı görselin türünü baytlarından zaten tanır.
  function imageMime(type) {
    const t = String(type || "").split(";")[0].trim().toLowerCase();
    return /^image\/[a-z0-9.+-]{1,64}$/.test(t) ? t : "image/png";
  }
  async function readLimited(response, limit = IMAGE_LIMIT) {
    const tooLarge = () => Object.assign(Error(`Görsel ${Math.round(limit / 1048576)} MB sınırını aşıyor`), {tooLarge: true});
    if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel().catch(() => {}); throw tooLarge(); }
    if (!response.body) { const bytes = new Uint8Array(await response.arrayBuffer()); if (bytes.length > limit) throw tooLarge(); return bytes; }
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel().catch(() => {}); throw tooLarge(); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  }
  // glossary() geçersiz satırları sessizce atlar. Menü kaydetmeden önce ilk sorunlu satırı burada açıklar; sorun yoksa boş döner.
  function glossaryProblem(raw) {
    const lines = String(raw || "").split(/\r?\n/).map(line => line.trim()).filter(Boolean), seen = new Set();
    if (lines.length > 64) return `En fazla 64 terim girilebilir; şu an ${lines.length} satır var.`;
    for (const line of lines) {
      const i = line.indexOf("="), a = (i < 0 ? line : line.slice(0, i)).trim(), b = (i < 0 ? line : line.slice(i + 1)).trim();
      const shown = line.length > 40 ? line.slice(0, 40) + "…" : line;
      if (!a || !b) return `“${shown}” satırında kaynak ya da hedef boş.`;
      if (a.length > 80 || b.length > 80) return `“${shown}” satırı çok uzun. Kaynak ve hedef en fazla 80 karakter olabilir.`;
      if (seen.has(a.toLowerCase())) return `“${a}” birden fazla kez yazılmış. Her terimi bir kez girin.`;
      seen.add(a.toLowerCase());
    }
    return "";
  }
  function options(raw = {}) {
    // Kaldırılan motorların (Qwen) eski kayıtlı ayarları OPUS-MT'ye döner.
    const removed = ["ollama","hybrid"].includes(raw.translationMode) && raw.ollamaModel && raw.ollamaModel !== GEMMA_MODEL;
    const mode = MODES.includes(raw.translationMode) && !removed ? raw.translationMode : "opus";
    const endpoint = new URL(raw.ollamaEndpoint || "http://127.0.0.1:11434");
    if (endpoint.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/") throw Error("Ollama adresi yalnızca yerel bilgisayarın HTTP kök adresi olabilir.");
    return { translationMode: mode, ollamaEnabled: raw.ollamaEnabled === true && !removed, ollamaEndpoint: endpoint.origin, ollamaModel: GEMMA_MODEL, allowOpusFallback: raw.allowOpusFallback === true, claudeModel: CLAUDE_MODELS.includes(raw.claudeModel) ? raw.claudeModel : CLAUDE_MODELS[0], quickPreview: raw.quickPreview !== false, glossary: glossary(raw.glossary) };
  }
  function memoryOptions(raw) {
    return { chapterMemory: raw?.chapterMemory === true, memoryDepth: [3,6,12].includes(raw?.memoryDepth) ? raw.memoryDepth : 6 };
  }
  function dialogue(raw, depth = 12) {
    const pairs = [];
    let remaining = 1800;
    if (!Array.isArray(raw)) return pairs;
    for (const row of raw.slice(-Math.min(depth, 12)).reverse()) {
      if (typeof row?.en !== 'string' || typeof row?.tr !== 'string') continue;
      const en = row.en.trim(), tr = row.tr.trim();
      if (!en || !tr || en.length > 400 || tr.length > 400) continue;
      remaining -= en.length + tr.length;
      if (remaining < 0) break;
      pairs.unshift({ en, tr });
    }
    return pairs;
  }
  function normalizeRequest(raw) {
    if (!Array.isArray(raw?.balloons) || !raw.balloons.length || raw.balloons.length > 256) throw Error("Çeviri isteğinde 1–256 konuşma balonu olmalıdır.");
    const seen = new Set(); let chars = 0;
    const balloons = raw.balloons.map((b, i) => { const id = String(b.id ?? i), text = String(b.text || "").trim(); if (!text || text.length > 2500 || id.length > 100 || seen.has(id)) throw Error("Konuşma balonu kimliği veya metni geçersiz."); seen.add(id); chars += text.length; return { id, text }; });
    if (chars > 32000) throw Error("Çeviri isteği çok uzun; görseli daha küçük parçalarda işleyin.");
    const previous = dialogue(raw.previous);
    return { balloons, glossary: glossary(raw.glossary), ...(previous.length ? {previous} : {}) };
  }
  function terms(text, dictionary) {
    return Object.entries(dictionary).filter(([source]) => termRegex([source]).test(text));
  }
  /** Terimleri yalnızca tam kelime olarak bulur ("Art", "start" içinde eşleşmez). Uzun terimler önce verilmelidir. */
  function termRegex(sources) {
    return new RegExp("(?<![\\p{L}\\p{N}])(?:" + sources.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?![\\p{L}\\p{N}])", "giu");
  }
  /** İngilizce sayının kabul edilen yazımları: "1,000" → 1,000 / 1.000 / 1000; "3.5" → 3.5 / 3,5. */
  // 5-10 aralığındaki tire ile -10 HP işaretini birbirinden ayır.
  function signedNumbers(text) {
    // OCR aralığın tiresinden önce, değer işaretinden sonra boşluk bırakabilir.
    const normalized = text.replace(/(\d)\s+-\s*(?=\d)/gu,'$1-').replace(/([+−-])\s+(?=\d)/gu,'$1');
    return Array.from(normalized.matchAll(/(?:(?:(?<![\p{L}\d])|(?<=\b(?:HP|MP|XP|SP|ATK|DEF|EXP|STR|AGI|INT|LV|CAN|MANA)))([+−-]))?(\d+(?:[.,]\d+)*)/giu),
      ([, sign, value]) => ({sign: sign === '−' ? '-' : sign || '', value}));
  }
  function numberForms(n) {
    const forms = new Set([n]);
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(n)) return forms;
    const [whole, fraction] = n.replace(/,/g, "").split("."), grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ".");
    for (const w of [whole, grouped]) forms.add(fraction ? w + "," + fraction : w);
    if (fraction) forms.add(whole + "." + fraction);
    return forms;
  }
  // Türkçede karşılığı olan büyük harfli kelimeler kişi adı değildir; korunmaz, çevrilir. (Kullanıcının sözlüğü her zaman önceliklidir.)
  const TRANSLATED_NAMES = new Set(("Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March July September October November December Christmas Halloween Easter " +
    "London Rome Athens Moscow Venice Vienna Prague Cairo Jerusalem Seoul Beijing Shanghai Brussels Geneva Lisbon Warsaw Naples " +
    "England Britain Scotland Ireland France Germany Italy Spain Portugal Greece Russia Ukraine Poland Sweden Norway Denmark Finland Switzerland Austria Hungary Belgium Netherlands Turkey Egypt India China Japan Korea Thailand Mongolia America Canada Mexico Brazil Europe Asia Africa Australia Earth " +
    "English British Scottish Irish French German Italian Spanish Portuguese Greek Russian Ukrainian Polish Swedish Turkish Egyptian Indian Chinese Japanese Korean American Canadian Mexican Brazilian European Asian African Australian").split(" "));
  // Hem ay hem kişi adı olabilenler yalnızca tarih kalıbında ("in May", "April 5") ay sayılır.
  function isTranslatedName(name, prefix, suffix) {
    if (name.split(/[- ]/).some(w => TRANSLATED_NAMES.has(w)) || name === "United States" || name === "United Kingdom") return true;
    return /^(?:April|May|June|August)$/.test(name) && (/(?:^|\s)(?:in|last|next|this|since|until|till|by|of|early|late|mid)$/i.test(prefix) || /^\s+\d/.test(suffix));
  }
  function protectedGlossary(request) {
    const out = { ...request.glossary };
    // Preserve speaker labels and explicit names, not every word in uppercase OCR.
    const common = new Set("The This That What Where When Why Who How Hello Please Thank Thanks Take Stay Come Go Yes No Don't Wait Look Let's I'm I'll You're It's But And Are Do We You He She They My Your Our His Her Master Father Mother Hunter System Level".split(" "));
    for (const b of request.balloons) for (const match of b.text.matchAll(/\b[A-Z][a-z]{2,}(?:[- ][A-Z][a-z]{2,})?\b/g)) {
      let name = match[0], start = match.index;
      // Cümle başındaki fiil adın parçası değildir: "Give Jinwoo the potion" içinde ad yalnızca "Jinwoo"dur.
      const verb = name.match(/^([A-Z][a-z]+) (?=[A-Z])/);
      if (verb && !BEFORE_NOUN.test(verb[0]) && SENTENCE_START.test(b.text.slice(0, start)) && (ENGLISH.has(verb[1].toLowerCase()) || CALL_VERBS.has(verb[1].toLowerCase()))) { start += verb[0].length; name = name.slice(verb[0].length); }
      const prefix = b.text.slice(0, start).trim(), suffix = b.text.slice(start + name.length);
      if (name.includes(' ') && BEFORE_NOUN.test(name.slice(0,name.indexOf(' ')+1))) continue;
      const call = !prefix && /^[!?]+$/.test(suffix.trim()) && /^[A-Z][a-z]{3,}$/.test(name)
        && !knownWord(name.toLowerCase()) && !ENGLISH_ENDING.test(name.toLowerCase());
      const likelyName = call || name.includes(' ') || /^\s*[:,]/.test(suffix) || (prefix && !/[.!?]$/.test(prefix));
      // Cümle başındaki söz ve ünlem ("Okay,", "Seriously,", "Huh,") ad değildir; korunursa çevrilmeden kalır ("Okay, gidelim!").
      const lower = name.toLowerCase(), discourse = SENTENCE_START.test(prefix) && (ENGLISH.has(lower) || NOT_NAMES.has(lower) || SOUND.test(lower)
        // "Soldiers, attack!": seslenilen sıradan kelime çevrilir; hem ad hem kelime olabilenler ("Rose,") korunur.
        || (!name.includes(' ') && !NAME_WORDS.has(lower) && knownWord(lower) && !!englishWords));
      if (likelyName && !discourse && !isTranslatedName(name, prefix, suffix) && !suffix.startsWith("'") && !name.split(/[- ]/).every(w => common.has(w)) && !Object.keys(out).some(k => k.toLowerCase() === name.toLowerCase())) out[name] = name;
    }
    return out;
  }
  const CALL_VERBS = new Set("call save protect find follow ask bring meet show send trust forgive catch grab watch beat free release attack join thank warn carry escort guard dear poor".split(" "));
  const NAME_WORDS = new Set(("rose grace lily daisy jasmine iris violet ivy hope faith joy amber ruby pearl crystal dawn summer autumn angel jack mark frank grant dean duke art bill bob will ray rob nick pat sue gene drew chase hunter " +
    "victor earl miles max rich sky robin jay martin bishop ash raven phoenix viper leo olive penny ginger candy holly heather hazel melody harmony destiny justice king prince star luna nova storm wolf fox baron kay lee kim ali sun moon jade opal").split(" "));
  // Türkçe çıktıda kalmaması gereken yaygın İngilizce kelimeler. Türkçede de kelime veya ünlem olanlar
  // (on, can, son, her, his, not, it, be, bin, ok, of, as, at, an, in, is, has, hey) ve ad olabilenler (Will, May, Go, So, Do) bilerek yok.
  const ENGLISH = new Set(("the you your yours yourself they them their we our she him hers its my me myself this these those that what where when why who which whose how there here " +
    "are was were been being does did have would could should must might let let's get give take make know think want need see tell come going gonna wanna gotta wait run help kill die leave stay hurry listen shut believe " +
    "and but or if because with without from about into for to just only also very really seriously actually honestly probably maybe never always again still already even ever than then now too well right " +
    "okay alright yeah yep nope please sorry thanks thank hello goodbye welcome anyway whatever exactly together something nothing everything anything someone anyone everyone somebody nobody everybody " +
    "guys dude mom dad mommy daddy damn dammit hell shit fuck fucking crap geez jeez gosh translation " +
    "don't doesn't didn't isn't aren't wasn't weren't can't won't wouldn't couldn't shouldn't haven't hasn't i'm i'll i've i'd you're you'll you've you'd it's that's what's there's here's he's she's we're we'll we've they're they'll they've who's where's ain't").split(" "));
  // Türkçede de aynen yazılan ünlemler ve ünlüsüz ses taklitleri: "Hey!", "Ah...", "Hmm", "Haha", "Tch", "Zzz".
  const SOUND = /^(?:a+h+|o+h+|e+h+|h+e+y+|a*(?:h+a+)+h*|e*(?:h+e+)+h*|h+m+|m+|[bcdfghjklmnpqrstvwxz]+)$/;
  // Türkçede de aynı yazılan kelimeler: motor bunları aynen döndürürse çeviri doğrudur ("Goblin!", "Senpai...").
  const SAME_WORDS = new Set("goblin golem kobold kraken elf titan minotaur basilisk leviathan ninja samurai katana senpai sensei yokai manhwa manga ramen kimchi soju tteokbokki sushi pizza robot radar harem mana".split(" "));
  const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu, SENTENCE_START = /(?:^|[.!?…:;"(\-–—])["'(\s]*$/u;
  const lowerWord = w => w.toLocaleLowerCase("en").replace(/’/g, "'");
  /** Çıktıda kalan İngilizce kelimeler. Sözlük/ad terimindeki, kaynakta tırnak içindeki veya cümle ortasında büyük harfle yazılmış (özel ad: "Down sendromu") kelimeler sayılmaz. */
  function englishLeft(text, source, dictionary) {
    const allowed = new Set(Object.values(dictionary || {}).flatMap(v => (String(v).match(WORD) || []).map(lowerWord)));
    for (const q of source.matchAll(/"([^"]+)"|(?<![\p{L}\p{N}])'([^']+)'(?![\p{L}\p{N}])/gu)) for (const w of (q[1] ?? q[2]).match(WORD) || []) allowed.add(lowerWord(w));
    const letters = source.match(/\p{L}/gu) || [], shouting = (source.match(/\p{Lu}/gu) || []).length > letters.length * 0.7;
    if (!shouting) for (const m of source.matchAll(WORD)) if (/^\p{Lu}/u.test(m[0]) && !/^I(?:$|')/.test(m[0]) && !SENTENCE_START.test(source.slice(0, m.index))) allowed.add(lowerWord(m[0]));
    // Büyük harfli Türkçede "I" noktasızdır ("HIM" = hım); böyle kelimeler İngilizce sayılmaz.
    return (text.match(WORD) || []).filter(w => !(w.length > 1 && w.includes("I") && w === w.toLocaleUpperCase("en"))).map(lowerWord).filter(w => ENGLISH.has(w) && !allowed.has(w));
  }
  // Sözlük terimi Türkçe ek alabilir: "gölge ordusu" → "gölge ordusunu", "gölge ordumuz", "gölge orduları"; "Avcı" → "Avcı'ya".
  // Ünlüyle başlayan ekten önce son ünsüz yumuşar ("kitap" → "kitabı", "Kılıç" → "Kılıcı", "renk" → "rengi") veya dar ünlü düşer ("şehir" → "şehri").
  const SOFT = { p: "b", ç: "c", t: "d", k: "ğ", g: "ğ" }, HARD = { b: "p", c: "ç", d: "t", ğ: "k" };
  // Terimden sonra gelebilecek tek ek (çoğul, iyelik, hâl, ek-fiil, yapım ve fiil çekimi); en uzunu 5 harftir.
  const SUFFIX = /^(?:l[ae]r|[ysnş]?[ıiuü]|[yn]?[ae]|(?:y?l|c|ç|y?s|m)[ae]|n?[dt][ae]n?|n?[ıiuü]n|[ıiuü]?[mn](?:[ıiuü]z)?|l[ıiuü][kğ]?|s[ıiuü][zn]|[cç][ıiuü][kğ]?|y?[dt][ıiuü][rkmn]?|y?m[ıiuü]ş|ki|y?ken|y?[ıiuü][mz]|l[ae]ş|[ıiuü]?yor|m[ae][kz]|y?[ae]c[ae][kğ]|[ae]r|[ıiuü][rplkğ]|y?[ae]n)$/, SUFFIX_MAX = 5, ENDING_MAX = 24;
  /** Terimden sonraki harfler yalnızca art arda eklerden mi oluşuyor? Ekler birbirinin parçası olabildiği için ("ını" = "ı"+"nı" = "ın"+"ı")
   *  tek bir "(…)+" ifadesi üstel sürede çalışırdı; burada ulaşılabilen konumlar soldan sağa bir kez işaretlenir. */
  function isEnding(run) {
    if (run.length > ENDING_MAX) return false;
    const reached = [true];
    for (let i = 0; i < run.length; i++) if (reached[i])
      for (let end = i + 1; end <= Math.min(run.length, i + SUFFIX_MAX); end++) if (!reached[end] && SUFFIX.test(run.slice(i, end))) reached[end] = true;
    return !!reached[run.length];
  }
  /** Terim sözcük başında ve ardından yalnızca Türkçe ek gelerek geçiyor mu? "Han", "şahane" ya da "hangi" içinde sayılmaz. */
  function atWord(t, g) {
    const letter = /[\p{L}\p{N}]/u, startsWord = letter.test(g[0]), endsWord = letter.test(g.at(-1));
    for (let i = t.indexOf(g); g && i >= 0; i = t.indexOf(g, i + 1)) {
      if (startsWord && i && letter.test(t[i - 1])) continue;
      if (!endsWord) return true;
      const run = t.slice(i + g.length, i + g.length + ENDING_MAX + 1).match(/^[\p{L}\p{N}]*/u)[0];
      if (!isEnding(run)) continue;
      // Çok kısa terimde ek ünlü uyumuna da uymalı: "Han" → "hana" evet, "hane" hayır ("rol" → "rolü" gibi l ile bitenler hariç).
      const own = g.match(/[aeıioöuü](?=[^aeıioöuü]*$)/)?.[0], next = run.match(/[aeıioöuü]/)?.[0], back = v => "aıou".includes(v);
      if (g.length <= 3 && !g.endsWith("l") && own && next && back(own) !== back(next)) continue;
      return true;
    }
    return false;
  }
  function hasTerm(text, term) {
    const t = String(text || "").toLocaleLowerCase("tr").replace(/’/g, "'"), g = String(term || "").toLocaleLowerCase("tr").replace(/’/g, "'").trim();
    if (!g || atWord(t, g)) return true;
    const cut = g.lastIndexOf(" ") + 1, head = g.slice(0, cut), last = g.slice(cut), forms = [];
    // Tek heceli tek kelime yumuşamaz ("at" → "atı", "adı" değil); "nk" ("renk" → "rengi") ve çok kelimeli terim ("Kara Taç" → "Kara Tacı") yumuşar.
    const multi = head || (last.match(/[aeıioöuü]/g) || []).length > 1;
    const soft = w => /nk$/.test(w) ? w.slice(0, -1) + "g" : multi && SOFT[w.at(-1)] ? w.slice(0, -1) + SOFT[w.at(-1)] : null;
    const drop = last.match(/^(.*[aeıioöuü][^aeıioöuü])[ıiuü]([^aeıioöuü])$/u);
    for (const [w, own] of [[last, true], [drop && drop[1] + drop[2], false]]) if (w) { if (!own) forms.push([w, true]); const s = soft(w); if (s) forms.push([s, true]); }
    // Tamlamada iyelik eki düşer veya değişir; yalnızca çok kelimeli terimde ("Ali" → "al" gevşekliği olmasın).
    const root = head && (last.match(/^(.+?[aeıioöuü])s[ıiuü]$/u) || last.match(/^(.+[^aeıioöuü])[ıiuü]$/u))?.[1];
    if (root?.length >= 3) { forms.push([root, false]); const hard = /ng$/.test(root) ? root.slice(0, -1) + "k" : HARD[root.at(-1)] && root.slice(0, -1) + HARD[root.at(-1)]; if (hard) forms.push([hard, false]); }
    return forms.some(([w, vowel]) => new RegExp("(?<![\\p{L}\\p{N}])" + (head + w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (vowel ? "[aeıioöuü]" : ""), "u").test(t));
  }
  /** Balonun tamamı bir ya da iki addan mı oluşuyor ("Jinwoo...", "Kaiser")? Ad, sözlükte olmayan ve İngilizce ekle bitmeyen kelimedir.
   *  Yalnızca motor metni aynen döndürdüğünde sorulur: ad çevrilmez, bu yüzden balon eksik sayılmaz. */
  function loneName(text) {
    const words = text.match(/[\p{L}\p{N}]+/gu) || [];
    return words.length <= 2 && words.every(w => /^\p{Lu}\p{Ll}{2,}$/u.test(w) && !knownWord(w.toLowerCase()) && !ENGLISH_ENDING.test(w.toLowerCase()));
  }
  /** Tek balonun çevirisini denetler: null = sorunsuz; hard = gösterilemez (boş, aşırı uzun, çevrilmemiş); diğerleri gösterilir ama işaretlenir. */
  function issue(raw, input, dictionary) {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text || text.length > Math.max(160, input.text.length * 5) || /```|<\/?(?:script|think)>|https?:\/\//i.test(text)) return { hard: true, message: "boş, aşırı uzun veya açıklama içeren çıktı." };
    const sourceWords = (input.text.match(/[\p{L}\p{N}]+/gu) || []).map(w=>w.toLocaleLowerCase("en")), outputWords = (text.match(/[\p{L}\p{N}]+/gu) || []).map(w=>w.toLocaleLowerCase("en"));
    // Kısa İngilizce replikler (OK, Run!, Wait?) da başarıyla çevrilmemiş sayılır; noktalama farkını yok say.
    // Bir özel ad, sözlükte aynı yazılan terim ya da istatistik etiketi aynen kalabilir.
    const literal = input.text.replace(/[.!?…]+$/,'').trim();
    const allowedLiteral = (terms(literal,dictionary).some(([k,v])=> k.toLowerCase()===literal.toLowerCase() && v.toLowerCase()===literal.toLowerCase())
      || /^(?:HP|MP|XP|EXP|SP|ATK|DEF|STR|INT|AGI|VIT|LVL?)\b[\s:=+\d/.,%-]*$/i.test(literal));
    // Yalnızca ortak ünlem ve korunan ad/terimden oluşan replik ("Hey, Jinwoo!", "Hmm...") aynen kalabilir.
    const kept = new Set(Object.values(dictionary || {}).flatMap(v => (String(v).match(/[\p{L}\p{N}]+/gu) || []).map(w => w.toLocaleLowerCase("en"))));
    if (!allowedLiteral && /[A-Za-z]/.test(input.text) && sourceWords.length && sourceWords.length === outputWords.length && sourceWords.every((w,i)=>w===outputWords[i]) && !sourceWords.every(w=>SOUND.test(w)||SAME_WORDS.has(w)||kept.has(w)) && !loneName(input.text)) return { hard: true, message: sourceWords.length<=4 ? "Kısa İngilizce replik çevrilmeden döndü." : "İngilizce metin çevrilmeden döndü." };
    // Yarım çeviri: kısa replikte kaynaktan kopyalanmış tek İngilizce kelime ("Seriously mi?", "Tamam, let's go!") ya da
    // çıktının yarısı İngilizce kelime. Türkçeyle aynı yazılan kelimeler (ne, on, son, can, her, fire) listede yok.
    if (!allowedLiteral) {
      const left = englishLeft(text, input.text, dictionary), source = (input.text.match(WORD) || []).map(lowerWord);
      if (source.length <= 6 && left.some(w => source.includes(w))) return { hard: true, message: "Kısa İngilizce replik yarım çevrildi." };
      if (left.length >= 2 && left.length * 2 >= (text.match(WORD) || []).length) return { hard: true, message: "İngilizce metin çevrilmeden döndü." };
    }
    const sourceNumbers = signedNumbers(input.text), translatedNumbers = signedNumbers(text);
    const originalNumbers = sourceNumbers.map(({sign,value}) =>
      new Set([...numberForms(value)].map(form => sign + form)));
    const outputNumbers = translatedNumbers.map(({sign,value}) => sign + value);
    // Sayı işareti tersine dönen bir balon, uyarıyla bile olsa doğru gibi gösterilmemeli.
    if (sourceNumbers.some(n=>n.sign) || translatedNumbers.some(n=>n.sign)) {
      const signs = rows => rows.filter(n=>n.sign).map(n=>n.sign).sort().join('');
      if (signs(sourceNumbers) !== signs(translatedNumbers))
        return {hard:true, message:'Sayı işareti değişti.'};
    }
    const unmatched = [...outputNumbers];
    for (const forms of originalNumbers) { const i = unmatched.findIndex(n => forms.has(n)); if (i >= 0) unmatched.splice(i, 1); else return { hard: sourceNumbers.some(n=>n.sign), message: "sayı kayboldu veya tekrarı korunmadı." }; }
    if (unmatched.length) return { hard: false, message: "sayı eklendi veya gereksiz tekrarlandı." };
    for (const [, target] of terms(input.text, dictionary)) if (!hasTerm(text, target)) return { hard: false, message: "bir karakter adı veya sözlük terimi korunmadı." };
    return null;
  }
  /** Hoşgörülü doğrulama: tek sorunlu balon diğerlerini düşürmez. Gösterilemeyen çeviri null olur (balon özgün hâliyle kalır). */
  function settle(texts, request) {
    request = normalizeRequest(request);
    if (!Array.isArray(texts) || texts.length !== request.balloons.length) throw Error("Çeviri doğrulanamadı: balon sayısı değişti.");
    const dictionary = protectedGlossary(request);
    return texts.map((text, i) => issue(text, request.balloons[i], dictionary)?.hard ? null : text.trim());
  }
  /** Katı doğrulama: herhangi bir balonda sorun varsa hata verir. */
  function validate(texts, request) {
    request = normalizeRequest(request);
    if (!Array.isArray(texts) || texts.length !== request.balloons.length) throw Error("Çeviri doğrulanamadı: balon sayısı değişti.");
    const dictionary = protectedGlossary(request);
    return texts.map((text, i) => {
      const found = issue(text, request.balloons[i], dictionary);
      if (found) throw Error("Çeviri doğrulanamadı: " + found.message);
      return text.trim();
    });
  }
  // OPUS bazen tek cümleyi iki üç kez yazar ("Dış tanrılar. Dış tanrılar.") veya kaynakta olmayan
  // kısa bir replik ekler ("... düşündüm. - Evet."). Kelimeler Türkçe ekler nedeniyle ilk 5 harfle karşılaştırılır.
  function stems(text) {
    return new Set(text.toLocaleLowerCase("tr").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).map(w => w.slice(0, 5)));
  }
  function similar(a, b) {
    const x = stems(a), y = stems(b);
    if (!x.size || !y.size) return false;
    let shared = 0;
    for (const w of x) if (y.has(w)) shared++;
    return shared / (x.size + y.size - shared) >= 0.5 || (shared === Math.min(x.size, y.size) && shared >= 2);
  }
  function trimRepeats(source, text) {
    if (typeof text !== "string") return text;
    const sourceDash = /\s-|-\s|[–—]/.test(source);
    const parts = [];
    for (const piece of text.trim().split(/(?<=[.!?…])\s+|\s+(?=-\s)/)) {
      const dashed = /^-\s/.test(piece), clean = piece.replace(/^(?:-\s*)+/, "").trim();
      if (!clean) continue;
      if (parts.some(p => similar(p, clean))) continue;
      if (dashed && !sourceDash && parts.length && clean.split(/\s+/).length <= 3) continue;
      parts.push(dashed && sourceDash ? "- " + clean : clean);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim() || text.trim();
  }
  // Çeviri grubu imzaları ve site adresleri ("PR leafsky", "TL: Kaiser", "Asura.gg/discord Asurascans.com") konuşma değildir:
  // çevirmene gönderilmez, özgün hâliyle kalır ve sayfayı "eksik" saydırmaz.
  // Kısaltmalı görevden sonra tek ad gelir ("PR leafsky"); kelimeyle yazılan görev iki nokta veya "by" ister ("Raw meat", "Cleaning up" konuşmadır).
  const CREDIT_ROLE = /^(?:TLC?|PR|QC|RD|TS|CL|RP)$|^(?:(?:TLC?|PR|QC|RD|TS|CL|RP)\s*[:\-–—]?|(?:Raws?|(?:Translat|Proofread|Typesett|Clean|Redraw|Edit|Scann)(?:ed|er|ing|ion)s?)\s*(?::|\s+by))\s*[\p{L}\p{N}_.'-]+$/iu;
  const SITE = /(?:\b[\w-]{2,}\.(?:com|net|org|gg|io|co|me|to|tv|xyz|moe|site|info|club|fun|lol|online)\b(?:\/[\w./-]*)?|\b(?:discord|patreon|ko-fi)\b)/gi;
  function isCredit(text) {
    const t = String(text || "").replace(/[|¦]/g, " ").replace(/\s+/g, " ").trim();
    if (!t || t.length > 80) return false;
    if (CREDIT_ROLE.test(t)) return true;
    const sites = t.match(SITE);
    if (!sites) return false;
    // Adresler çıkarılınca en fazla üç kısa kelime kalıyorsa ("Join us at") imzadır; uzun cümle konuşmadır.
    const rest = t.replace(SITE, " ").match(/\p{L}{2,}/gu) || [];
    return rest.length <= 3;
  }
  /** Bir görseldeki balonlar için imza işaretleri. En az iki görev satırı ("PR …", "QC") bulunan imza sayfasında, görevin altında
   *  tek başına yazılan takma adlar ("Oaks", "Rue") da imzadır; sözlükteki bir kelime ("Run", "Kneel") yine konuşma sayılır. */
  function creditFlags(texts) {
    const clean = texts.map(t => String(t || "").replace(/[|¦]/g, " ").replace(/\s+/g, " ").trim()), flags = clean.map(isCredit);
    if (clean.filter(t => CREDIT_ROLE.test(t)).length < 2 || flags.filter(Boolean).length < 3) return flags;
    return clean.map((t, i) => flags[i] || (/^\p{Lu}[\p{L}\p{N}_-]{2,19}$/u.test(t) && !listedWord(t.toLowerCase())));
  }
  // Manga/webtoon metninde sık geçen, küçük harfe çevrilmemesi gereken kısaltmalar (gerçek kelimelerle çakışanlar bilerek yok: IT, US, ER).
  const ACRONYMS = ["VP", "CEO", "CFO", "COO", "CTO", "HR", "PR", "TV", "ID", "ICU", "FBI", "CIA", "NYPD", "USA", "UK", "EU", "UN", "VIP", "DNA", "NPC", "HP", "MP", "EXP", "PVP", "RPG", "CCTV", "SNS", "MVP", "DM", "CPR", "GPS", "IQ", "ASAP", "MC", "PD", "PE", "DJ", "ATM", "SUV"];
  // "I" bu kelimelere OCR'da sıkça yapışır: "ALLI", "ANDI", "BUTI". Birleşik halleri İngilizce kelime değildir.
  const I_HOSTS = "all|and|but|so|if|when|what|that|because|before|after|until|where|how|why|then|now|than|could|should|would|did|was|were|had|have|wish|think|know|guess|hope|maybe|unless|since|while|once|even";
  // Tümü büyük harfli balonda ad, küçük harfe indirilince model onu da küçük yazar ("jinwoo") veya kelime sanır.
  // Sözlükte (english-words.js) olmayan, kökü de olmayan ve ünlem olmayan kelime ad sayılır. Liste yüklenmemişse hiçbir şey değişmez.
  let englishWords;
  // Modelin sözlüğünde bütün olarak bulunmayan ama mangada sık geçen kelimeler. Eksik oldukları için ad sanılıyor ve
  // çevrilmeden kalıyorlardı ("YOU BRAT!" → "Sen Brat!"). Türkçede de aynen yazılanlar SAME_WORDS içindedir.
  const MANGA_WORDS = "achoo aggro agony ahem ahoy alas alchemy anyhow appease archery archmage armory assassinate astonish atone aura axe backstab bandaid bandit banshee barge basilisk bathe beastman begone behead behemoth belittle berate berserk bewitch bicker blacksmith blasphemy blimey blindfold bloodline bloodlust bloodthirsty blunder boohoo brat bravo broadsword buff bullseye butler butt cannibal carnage cauldron centaur cheapskate checkmate cheeky chieftain chimera chopsticks chore chubby classmate cleave clench cocky comatose concubine condolence congrats conqueror cooldown crappy craven crit crossbow crybaby cuddle curry cutie cutlass cyclops dainty dart daydream daze deadbeat debuff decapitate decoy delinquent delusional demonic derange descendant dimwit dismember disown dodge doppelganger dork downfall draconic drat drool drunkard duchess duh duke dumbass dusk earl eavesdrop eerie egad elemental elf elixir elven elves empress enchant encore enrage ensnare entangle entourage eureka extort eyeball eyelash fang fart feign fiance fiancee fidget fiend fireball flail flinch fluke foresight freaky freeloader frenzy fret gadzooks gallop gargoyle gauntlet gawk ghoul giggle gimmick gloat gloomy glutton gluttony gnoll gobble goblin golem goodnight goofy goon gotcha grapple greatsword gremlin griffin griffon grimoire groan grouch grouchy grovel grudge grumble grumpy grunt gulp gutsy halberd hallelujah hangover harem harpy haughty hazy headbutt heartbreak heathen heiress hellfire hellhound henchman henchmen heretic hermit heroine hex hiccup hideout hiya hoarse hobgoblin hogwash holla homunculus hoodie hooligan hooray horrid horrify howl hurrah hurray huzzah idiotic imbecile immobile impale impend impersonate imposter impostor impudent incubus inferno infuriate inhuman inhumane innkeeper inquisitor insolence insolent irk irksome jab jeepers joust kaboom katana kiddo kimchi knave knockout kobold kraken kudos lackey lair lass leaderboard leech leviathan levitate lizardman lizardmen loathe longbow longsword lunchbox mace mage magus maim malice manhwa manor manslaughter manticore marquess marquis mastermind matriarch meager meddle meh melee mercenary midget midterm minion minotaur misfit mithril moan mutt nag nay necromancer necromancy nemesis nerdy nerf nevermind newbie nibble nincompoop nitwit nobleman nonchalant noob nosy nudge nuisance nuke nutcase nymph oaf obliterate obsess ogre okey onion oof oopsie oopsy orb orc ordeal outcast outlaw outnumber overdo overkill overpower pajamas paladin pant paralyze parry passerby peck pedestal peep perv petrify phew phoenix pickpocket pillage pimple pinnacle popsicle pounce pout powerhouse priestess prithee prodigy prowess prowl puke pummel puny putrid quack quiver rabble rabid ramen rampage ransack rapier rascal rawr rebirth recoil regress regressor regroup reincarnate relic reminisce rend renegade respawn retort revenant revere riffraff roach rowdy ruffian runaway rune ruse sadistic saintess sassy scabbard scapegoat scepter scissors scoff scoundrel scowl scram screech scythe senpai sensei shabby shack shapeshifter shenanigans shifty shiver shockwave shoo shriek shrivel shroud shucks shudder sidekick sigil simpleton siren skewer skillset sleazy sleepover sleepy sleepyhead slick slime slither slob slouch smartass smirk smite smitten smug sneaky sneer snicker snitch snob snobby snoop snore snort snot snotty snuggle sob soju somersault sorceress spank spar spearman specter spectre speedrun spellbook spooky squabble squat squeal squire squirm stammer starve stench stifle stinky stoic stomachache stomp stun stupefy subdue subjugate succubus suffocate sulk sulky sunder swindle swordmaster swordsman swordsmanship swordsmen swordsmith takeout talisman tangerine tantrum tarnish teapot templar tentacle terrify thrash throb throwaway thunderbolt tickle tiptoe titan toad tomboy toothache touche trample trance transcendent transmigrate transmigrator treachery trickery trickster troublemaker truant trudge tteokbokki twerp twit uncanny uncouth undead underdog unequip unhand unseal unsheathe upperclassman uproar usurp vagrant valiant valor vandal vanguard vassal vermin vex vigilante vigor viper vixen voila vortex vulture wail warden warhammer warlock warlord washroom watchdog watermelon weary weasel weirdo wench werewolf whee whelp whew whimper whine whiny whirlwind whoops wimp wimpy wince wisp witchcraft witty womanizer woozy wraith wretch wristwatch wuss wyvern yahoo yawn yearn yeehaw yelp yikes yippee yokai yoohoo youngster yuck yummy zealot zounds";
  const NOT_NAMES = new Set(("dont cant wont isnt arent wasnt werent didnt doesnt hasnt havent hadnt couldnt shouldnt wouldnt mustnt aint " +
    "im ive youre youve youll youd hes shes theyre theyve theyll weve thats whats wheres whos lets " +
    "ugh tsk hmph hmm hm huh geez jeez nope yep yup lemme gimme gotta gonna wanna kinda sorta dunno ya yah nah heh hehe haha ahaha ahh ohh uhh umm eh ehh aw aww ow oww whoa wow tch kuh ack argh gah bah pfft psst shh sheesh yikes oops welp").split(" "));
  /** Kelime (eki ayrılmadan) sözlükte mi? Sözlük yüklenmemişse her kelime sözlükte sayılır. */
  function listedWord(w) {
    englishWords ??= typeof globalThis.MangaFlowEnglishWords === "string" ? new Set((globalThis.MangaFlowEnglishWords + " " + MANGA_WORDS).split(" ")) : null;
    return !englishWords || NOT_NAMES.has(w) || englishWords.has(w);
  }
  function knownWord(w) {
    if (listedWord(w)) return true;
    // Uzatılmış ünlemler ("aaargh", "noooo") ve harfsiz ses taklitleri ad değildir.
    if (/(\p{L})\1\1/u.test(w) || !/[aeiouy]/.test(w)) return true;
    const stems = [w.replace(/'s$/, ""), w.replace(/(?:es|s|ed|d|ing|er|ers|est|ly|ness|ful|less)$/, ""), w.replace(/(?:ies|ied|ier|iest)$/, "y"), w.replace(/ves$/, "f"), w.replace(/(\p{L})\1(?:ed|ing|er|est)$/u, "$1")];
    return stems.some(x => x !== w && x.length >= 2 && (englishWords.has(x) || englishWords.has(x + "e")));
  }
  // Ad, tanımlık veya iyelikten sonra gelmez ("the necromancer" kelimedir) ve İngilizce yapım ekiyle bitmez ("shimmering", "readable").
  const BEFORE_NOUN = /(?:^|[^\p{L}'])(?:the|a|an|this|that|these|those|my|your|his|her|our|their|its|some|any|every|each|no|another|such|which|whose|what|very|too|so|more|most|less|least|be|been|being|two|three|four|five|six|seven|eight|nine|ten|many|few|several|both|all)\s+$/iu;
  const ENGLISH_ENDING = /(?:ing|ings|ed|tion|tions|sion|sions|ness|ment|ments|able|ible|ous|ive|ives|ity|ities|ize|ized|ise|ised|ly|ful|less|ism|ist|ists|ical|ology|graphy|ward|wards|wise)$/;
  function titleNames(t) {
    return t.replace(/(?<![\p{L}\p{N}])[a-z]{3,}(?![\p{L}\p{N}])/gu, (w, at) => knownWord(w) || ENGLISH_ENDING.test(w) || BEFORE_NOUN.test(t.slice(Math.max(0, at - 12), at)) ? w : w[0].toUpperCase() + w.slice(1));
  }
  // Ends a sentence unless it is an ellipsis ("..." usually continues the same thought in manga).
  function splitSentences(text) {
    const out = []; let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (!".!?".includes(text[i])) continue;
      let j = i; while (j < text.length && ".!?".includes(text[j])) j++;
      const run = text.slice(i, j); let k = j;
      while (k < text.length && "\"')]".includes(text[k])) k++;
      // "No." is an abbreviation only before a number ("No. 1"); otherwise it is the common reply "No." ("Wait, no. Stop!").
      const before = text.slice(start, i), abbreviation = run === "." && (/(?:^|[\s"'(])(?:mr|mrs|ms|dr|st|sr|jr|lt|sgt|capt|prof|vs)$/i.test(before) || (/(?:^|[\s"'(])no$/i.test(before) && /^\s*\d/.test(text.slice(j))));
      if (!run.includes("..") && !abbreviation && (k === text.length || /\s/.test(text[k]))) { out.push(text.slice(start, k).trim()); start = k; }
      i = j - 1;
    }
    if (text.slice(start).trim()) out.push(text.slice(start).trim());
    // Fragments without real words ("!", "?!") stay with the previous sentence.
    return out.filter(Boolean).reduce((acc, s) => { if (acc.length && (s.match(/\p{L}/gu) || []).length < 2) acc[acc.length - 1] += " " + s; else acc.push(s); return acc; }, []);
  }
  // Manga lettering is ALL CAPS and OCR adds artefacts; translation models handle normal sentence case far better.
  function prepareSource(raw, dictionary = {}) {
    let t = String(raw || "").replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/…/g, "...");
    // Satır sonu tiresi content.js joinLines içinde birleştirilir; burada "I- I", "WAIT- WHAT?" gibi kekelemeler korunur.
    t = t.replace(/(^|\s)[|¦](?=\s|'|$)/g, "$1I").replace(/(?<=\p{Lu})[|¦](?=\p{Lu})/gu, "I");
    t = t.replace(/(?<=\p{Lu})0(?!\p{N})|(?<!\p{N})0(?=\p{Lu})/gu, "O");
    t = t.replace(/[~_=*#<>{}[\]^`\\|¦©®«»]+/g, " ");
    t = t.replace(/\.\s*\.(?:\s*\.)+/g, "...").replace(/\s+([,.!?;:])/g, "$1").replace(/\s+/g, " ").trim();
    const letters = (t.match(/\p{L}/gu) || []).length, upper = (t.match(/\p{Lu}/gu) || []).length;
    if (letters >= 3 && upper / letters > 0.7) {
      t = t.toLocaleLowerCase("en").replace(/(?<![\p{L}\p{N}])ok(?![\p{L}\p{N}])/gu, "OK").replace(/(?<![\p{L}\p{N}'])[il](?![\p{L}\p{N}])/gu, "I");   // "i", "i'm", OCR "l" for "I"
      // OCR "ALL I" → "ALLI": sık bir kelimeye yapışmış "I" ayrılır (yalnızca büyük harf metinde; birleşik hal gerçek kelime değildir).
      t = t.replace(new RegExp("(?<![\\p{L}'])(" + I_HOSTS + ")i(?![\\p{L}'])", "gu"), "$1 I");
      t = t.replace(/(?<![\p{L}])alright(?![\p{L}])/gu, "all right");
      t = splitSentences(t).map(s => s.replace(/^([^\p{L}]*)(\p{L})/u, (_, p, c) => p + c.toLocaleUpperCase("en"))).join(" ");
      // Kısaltmalar ("VP", "CEO") ve rütbe harfleri ("level A", "S-rank") büyük harf kalır; küçük harfle model onları kelime sanıyor.
      t = t.replace(new RegExp("(?<![\\p{L}\\p{N}])(" + ACRONYMS.join("|") + ")(?![\\p{L}\\p{N}])", "giu"), m => m.toUpperCase());
      t = t.replace(/(?<![\p{L}])(level|rank|class|grade|tier|type|plan)\s+([a-z])(?![\p{L}'])/giu, (_, w, c) => w + " " + c.toUpperCase());
      t = t.replace(/(?<![\p{L}])([a-z])-(rank|class|grade|tier|level)(?![\p{L}])/giu, (_, c, w) => c.toUpperCase() + "-" + w);
      // Konuşmacı etiketi ve unvan, tümü büyük harfli diyalogda da adı belirler.
      const title = part => part.replace(/(^|[- ])([a-z])/g,(_,space,c)=>space+c.toUpperCase());
      t=t.replace(/\b(mr|mrs|ms|dr|prof|sir|lady|captain|lord|master)(\.?\s+)([a-z]{2,}(?:-[a-z]+)?)(?![a-z])/gi,
        (_,rank,sep,name)=>rank+sep+title(name));
      t=t.replace(/^([a-z]{2,}(?:[- ][a-z]{2,})?)(?=: )/i, name=>title(name));
      t = titleNames(t);
      for (const source of Object.keys(dictionary)) {
        const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        t = t.replace(new RegExp("(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])", "giu"), source);
      }
    }
    return t;
  }
  // --- Balonlara bölünmüş cümleler (webtoon: bir cümle çoğu zaman 2-3 balona ya da iki görsele yayılır) ---
  const TERMINAL = /[.!?…]["'”’)\]]*$/u, TRAIL_ELLIPSIS = /(?:\.{2,}|…)["'”’)\]]*$/u, LEAD_ELLIPSIS = /^["'“‘(\[]*(?:\.{2,}|…)/u;
  /** a balonu b balonunda devam ediyor mu? Noktalamasız bitiş (virgül, tire, kelime) ya da "..." ile bitip "..." ile başlama. */
  function continues(a, b) {
    a = String(a || "").trim(); b = String(b || "").trim();
    if (!a || !b) return false;
    if (TRAIL_ELLIPSIS.test(a)) return LEAD_ELLIPSIS.test(b);
    if (TERMINAL.test(a)) return false;
    // Tek kelimelik ünlem/ses ("HUH", "UGH") cümle başı değildir; virgül/tireyle biten ya da en az 3 kelimelik metin devam eder.
    if (/[,\-–—]$/u.test(a)) return true;
    // Uzunluk tek başına devam kanıtı değildir: "I will protect you" tam bir replik olabilir.
    const words = a.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) || [];
    const last = words.at(-1) || '';
    if (words.length < 3) return false;
    // "her" listede yok: "THIS IS FOR HER" çoğunlukla tamamlanmış cümledir.
    if (/^(?:a|an|the|my|your|his|our|their|of|to|with|from|into|and|or|because|although|whether)$/.test(last)) return true;
    // Sıfat yalnızca belirteçten sonra isim bekler ("HE IS A DANGEROUS" + "MAN"); "THAT WAS SO DANGEROUS" tamdır. -ive/-able isimlerle karışır ("THE TABLE").
    return /^(?:a|an|the|my|your|his|her|our|their)$/.test(words.at(-2)) && /(?:ous|less|ible|(?<!hand)ful)$/.test(last);
  }
  /** Aynı koordinat sistemindeki balonlar: dikeyde yakın, yatayda aynı sütunda olmalı.
   * Normalize kutular da kullanılabilir; tüm karşılaştırmalar kutu boyutlarına oranlıdır. */
  function canJoinBalloons(a, b) {
    if (!continues(a?.text, b?.text)) return false;
    const p = a?.box, q = b?.box;
    if (![p, q].every(r => r && ['x','y','w','h'].every(k => Number.isFinite(r[k])) && r.w > 0 && r.h > 0)) return false;
    const h = Math.min(p.h, q.h), gap = q.y - (p.y + p.h);
    const overlap = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
    return q.y > p.y && gap >= -0.25 * h && gap <= 2 * h && overlap >= 0.5 * Math.min(p.w, q.w);
  }
  /** Ham (OCR) parçaları tek kaynak cümlede birleştirir; "...+..." eklemi kaldırılır. */
  function joinSources(parts) {
    return parts.reduce((acc, p, i) => {
      p = String(p).trim();
      if (!i) return p;
      if (TRAIL_ELLIPSIS.test(acc) && LEAD_ELLIPSIS.test(p)) return acc.replace(/(?:\.{2,}|…)(["'”’)\]]*)$/u, "$1") + " " + p.replace(/^(["'“‘(\[]*)(?:\.{2,}|…)\s*/u, "$1");
      return acc + " " + p;
    }, "");
  }
  /** Türkçe çeviriyi kaynak parçaların uzunluğuna göre kelime sınırından böler; yakında virgül varsa oradan böler.
   *  "..." ile bağlanmış parçalar bölünme yerinde "..." ile gösterilir. Her parça en az bir kelime alır (yetmezse "…"). */
  function splitTranslation(text, sources) {
    const n = sources.length, words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (n <= 1) return [words.join(" ")];
    if (words.length < n) return [words.join(" ") || "…", ...Array(n - 1).fill("…")];
    const weights = sources.map(x => Math.max(1, String(x).replace(/[^\p{L}\p{N}]/gu, "").length)), total = weights.reduce((a, b) => a + b, 0);
    const lens = words.map(w => w.replace(/[^\p{L}\p{N}]/gu, "").length || 1), wordTotal = lens.reduce((a, b) => a + b, 0);
    const cuts = []; let acc = 0, wi = 0, wacc = 0;
    for (let k = 0; k < n - 1; k++) {
      acc += weights[k];
      const target = wordTotal * acc / total;
      while (wi < words.length && wacc + lens[wi] / 2 < target) wacc += lens[wi++];
      let cut = Math.max(wi, (cuts.at(-1) ?? 0) + 1);
      // Yakındaki doğal sınırdan böl: önce ±3 kelime içinde cümle sonu (". ! ?"), yoksa ±2 içinde virgül/üç nokta.
      const ok = c => c > (cuts.at(-1) ?? 0) && c < words.length;
      const near = (re, ds) => ds.map(d => cut + d).find(c => ok(c) && re.test(words[c - 1]));
      cut = near(/[.!?]["'”’)]*$/u, [0, 1, -1, 2, -2, 3, -3]) ?? near(/[,;:…]$|\.{2,}$/u, [0, 1, -1, 2, -2]) ?? cut;
      cuts.push(Math.min(cut, words.length - (n - 1 - k)));
    }
    const parts = []; let start = 0;
    for (const c of [...cuts, words.length]) { parts.push(words.slice(start, Math.max(start, c)).join(" ")); start = Math.max(start, c); }
    return parts.map((p, i) => {
      if (!p) return "…";
      if (i < n - 1 && TRAIL_ELLIPSIS.test(sources[i]) && !/[.…,;:!?]$/u.test(p)) p += "...";
      if (i > 0 && LEAD_ELLIPSIS.test(sources[i]) && !/^[.…]/u.test(p)) p = "..." + p;
      return p;
    });
  }
  /** Sıralı balon metinlerini birleşik çeviri gruplarına ayırır: [[0],[1,2],[3]]. Bir grup en fazla 3 balon. */
  function continuationGroups(texts, max = 3) {
    const groups = [];
    texts.forEach((t, i) => { const g = groups.at(-1), prev = g && texts[g.at(-1)];
      const joins = typeof t === 'string' && typeof prev === 'string' ? continues(prev, t) : canJoinBalloons(prev, t);
      if (g && g.length < max && joins) g.push(i); else groups.push([i]); });
    return groups;
  }
  function cacheIdentity(engine, request) {
    const r = normalizeRequest(request);
    return JSON.stringify({ engine: { id: engine.id, model: engine.model, version: engine.version }, prompt: PROMPT_VERSION, glossary: Object.entries(protectedGlossary(r)).sort(([a], [b]) => a.localeCompare(b)), balloons: r.balloons, previous: ["claude","hybrid"].includes(engine.id) ? r.previous : undefined });
  }
  // Anahtarda sözlük, konuşma veya geçmişi açık olarak saklama.
  async function storageIdentity(engine, request) {
    return hashIdentity(cacheIdentity(engine, request));
  }
  async function hashIdentity(key) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    return "context:" + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  }
  const api = { DEFAULT_SETTINGS, normalizeOverlayFont, sanitizeSettings, memoryOptions, dialogue, storageIdentity, hashIdentity, PROMPT_VERSION, GEMMA_MODEL, gemmaPrompt, OPUS, CHROME, wasmThreads, MODES, glossary, glossaryProblem, IMAGE_LIMIT, literalHost, readLimited, imageMime, options, normalizeRequest, protectedGlossary, terms, termRegex, englishLeft, hasTerm, issue, settle, validate, cacheIdentity, prepareSource, splitSentences, trimRepeats, isCredit, creditFlags, continues, canJoinBalloons, joinSources, splitTranslation, continuationGroups };
  root.MangaFlowTranslation = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
