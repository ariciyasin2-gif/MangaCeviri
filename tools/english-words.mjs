// english-words.js dosyasını OPUS-MT tokenizer sözlüğünden üretir: `node tools/english-words.mjs [kök]`.
// Yalnızca küçük harfli, tam kelime parçaları (▁word) alınır. Büyük harfli metindeki kişi adlarını
// sıradan kelimelerden ayırmak için kullanılır. Kaynak: Helsinki-NLP / ONNX Community, CC BY 4.0.
import fs from 'node:fs/promises';
import path from 'node:path';
import {ROOT} from './project.mjs';
const root = process.argv[2] ? path.resolve(process.argv[2]) : ROOT;
const tokenizer = JSON.parse(await fs.readFile(path.join(root, 'models/onnx-community/opus-mt-tc-big-en-tr/tokenizer.json'), 'utf8'));
const words = [...new Set(tokenizer.model.vocab.map(([piece]) => piece).filter(p => /^▁[a-z]{2,}$/.test(p)).map(p => p.slice(1)))].sort();
const out = `// Üretildi: node tools/english-words.mjs — elle düzenlemeyin.
// OPUS-MT İngilizce→Türkçe tokenizer sözlüğündeki küçük harfli tam kelimeler (${words.length} adet).
// Kaynak: Helsinki-NLP / OPUS-MT ve ONNX Community (opus-mt-tc-big-en-tr), CC BY 4.0. Bkz. THIRD_PARTY_NOTICES.md.
globalThis.MangaFlowEnglishWords = "${words.join(' ')}";
`;
await fs.writeFile(path.join(ROOT, 'english-words.js'), out);
console.log('english-words.js:', words.length, 'kelime');
