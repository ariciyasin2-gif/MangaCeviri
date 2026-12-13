# Üçüncü taraf lisans ve atıfları

Manga Çeviri uygulama kodu [MIT](LICENSE) lisanslıdır. Motorlar, modeller ve yazı tipleri kendi lisanslarına tabidir. Kaynak deposu, üretilmiş motorları ve model ağırlıklarını içermez. Dağıtım paketinde bu dosya ve `licenses/` korunur.

| Bileşen | Sürüm / kaynak | Lisans |
|---|---|---|
| Transformers.js | 3.8.1 — [huggingface/transformers.js](https://github.com/huggingface/transformers.js) | Apache-2.0 |
| ONNX Runtime | npm paketinin getirdiği sabit Web sürümü — [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime) | MIT ve ThirdPartyNotices |
| OPUS-MT İngilizce→Türkçe | Helsinki-NLP / OPUS-MT ekibi — [model kartı](https://huggingface.co/Helsinki-NLP/opus-mt-tc-big-en-tr) | CC BY 4.0 |
| OPUS ONNX kuantize dönüşümü | ONNX Community — [dönüşüm](https://huggingface.co/onnx-community/opus-mt-tc-big-en-tr) | CC BY 4.0 |
| PP-OCRv6_tiny_det (metin algılama, ONNX) | PaddlePaddle — [model kartı](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx), [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) | Apache-2.0 |
| en_PP-OCRv5_mobile_rec (İngilizce metin tanıma, ONNX + sözlük) | PaddlePaddle — [model kartı](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx) | Apache-2.0 |

## Paket içi yazı tipleri

Google Fonts kaynak revizyonu `97b86ff6f36da243cc5de16185f9e82eebec2970`. `assets/fonts/` dosyaları, kaynak TTF'lerin WOFF2 sürümleridir. Dönüşüm karakter eşlemelerini, çizimleri, dizgi kurallarını ve ad bilgilerini korur. WOFF2 dönüştürücüsü sağlama toplamını yeniden hesaplar ve geçerliliğini yitiren `DSIG` tablosunu çıkarır.

| Yazı tipi | Tasarımcı ve kaynak | Lisans |
|---|---|---|
| Bangers Regular | Vernon Adams — [kaynak](https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl/bangers) | [SIL OFL 1.1](licenses/Bangers-OFL-1.1.txt) |
| Bungee Regular | David Jonathan Ross — [kaynak](https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl/bungee) | [SIL OFL 1.1](licenses/Bungee-OFL-1.1.txt) |
| Comic Relief Regular | Jeff Davis — [kaynak](https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl/comicrelief) | [SIL OFL 1.1](licenses/ComicRelief-OFL-1.1.txt) |
| Kalam Regular | Indian Type Foundry — [kaynak](https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl/kalam) | [SIL OFL 1.1](licenses/Kalam-OFL-1.1.txt) |
| Patrick Hand Regular | Patrick Wagesreiter — [kaynak](https://github.com/google/fonts/tree/97b86ff6f36da243cc5de16185f9e82eebec2970/ofl/patrickhand) | [SIL OFL 1.1](licenses/PatrickHand-OFL-1.1.txt) |

## Sabit sürümler ve değişiklik bildirimi

OPUS ONNX revizyonu: `ce128ea834a090aca240e4e113e7756e06cc78e0`. Ağırlıklar değiştirilmez. Yayımlanan `tokenizer.json` sözcük sırası aynı revizyondaki `vocab.json` kimlikleriyle yeniden eşleştirilir; unigram skorları korunur ve `unk_id` düzeltilir. Dönüşüm `tools/setup-assets.mjs` içinde açıktır. Oluşan dosya ayrıca sabit SHA-256 ile sınanır. Düzeltilmiş tokenizer türevinde de kaynak, atıf, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) bağlantısı ve bu değişiklik bildirimi korunmalıdır. Helsinki-NLP veya ONNX Community'nin MangaFlow'u onayladığı ima edilmez.

`english-words.js`, aynı OPUS-MT tokenizer sözlüğündeki küçük harfli tam kelimelerden `tools/english-words.mjs` ile türetilmiş bir listedir (kaynak ve lisans yukarıdaki gibi, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Tümü büyük harfli balonlarda kişi adlarını sıradan kelimelerden ayırmak için kullanılır.

PP-OCR ONNX revizyonları: algılama `2ba1506c0380b8f0b03dd142459aac66d4421f6c`, tanıma `3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b`. `inference.onnx` ve `inference.yml` (karakter sözlüğü) değiştirilmeden kullanılır; tam Apache-2.0 metni `licenses/PaddleOCR-Apache-2.0.txt` içindedir. PaddlePaddle'ın MangaFlow'u onayladığı ima edilmez. ONNX Runtime Web `ort.webgpu.min.mjs` (1.22.0-dev, MIT), Transformers.js'in getirdiği aynı sürümdür ve mevcut WASM dosyasını kullanır.

Tam lisanslar `licenses/` içindedir. ONNX'in üçüncü taraf bildirimleri de korunur. npm geliştirme bağımlılıklarının kendi lisansları kurulan paketlerinde bulunur; hepsi eklentiye dağıtılmaz.

Ollama uygulaması ve Ollama modelleri bu kaynak/depo paketinde dağıtılmaz. Kullanıcı resmi dağıtımı ve istediği modeli ayrı kurar. Desteklenen model etiketi, tek başına bütün model ailelerine genel lisans izni anlamına gelmez; farklı model eklerken onun kartını/lisansını inceleyin.

Telifli manga sayfaları, test sırasında yerel okunan görseller veya tam OCR/çeviri dökümleri bu depoya dahil edilmez. Programatik test görselleri test koduyla üretilir.
