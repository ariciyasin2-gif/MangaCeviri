![Manga Çeviri — Chrome ve Edge için İngilizceden Türkçeye manga çevirisi](docs/kapak.png)

# Manga Çeviri

İngilizce manga ve webtoon sayfalarındaki konuşma balonlarını doğrudan Türkçe okuyun. Eklenti metni **PaddleOCR** ile tanır ve varsayılan olarak **OPUS-MT** ile bilgisayarınızda çevirir. Bu iki model pakete dahildir. API anahtarı gerekmez.

<p align="center">
  <a href="https://github.com/ariciyasin2-gif/MangaCeviri/releases/download/v0.7.0/MangaCeviri-0.7.0.zip"><img src="docs/indir.png" width="272" alt="Manga Çeviri 0.7.0 ZIP dosyasını indir"></a><br>
  <strong>v0.7.0 · ZIP · 384 MB</strong> · <a href="https://github.com/ariciyasin2-gif/MangaCeviri/releases/tag/v0.7.0">Sürüm notları</a> · <a href="#kurulum">Kurulum</a>
</p>

## Çeviri örneği

![Aynı panelde İngilizce Hello, my friend! ve Türkçe Merhaba dostum! balonları](docs/karsilastirma.png)

**Orijinale göz atmak için** klavyede **1’in hemen solundaki tuşu** basılı tutun. Tuşu bırakınca Türkçe çeviri geri gelir.

<p align="center">
  <img src="docs/okuma.gif" width="480" alt="Tuşa basıldığında İngilizce metin görünüyor, bırakıldığında Türkçe geri geliyor.">
</p>

*Bu özgün paneldeki çeviri örnek veridir. GIF, eklentinin test ortamında kaydedilen tuş tepkisini gösterir.*

## Kurulum

![ZIP’i çıkarın, tarayıcının geliştirici modunu açın ve manifest.json içeren klasörü seçin.](docs/kurulum.png)

1. **[MangaCeviri-0.7.0.zip](https://github.com/ariciyasin2-gif/MangaCeviri/releases/download/v0.7.0/MangaCeviri-0.7.0.zip)** dosyasını indirin. GitHub’ın otomatik oluşturduğu “Source code” arşivlerinde çeviri modelleri bulunmaz.
2. ZIP’e sağ tıklayıp **Tümünü ayıkla** ile kalıcı bir klasöre çıkarın. Tarayıcı eklentiyi bu klasörden çalıştırır.
3. Chrome’da `chrome://extensions`, Edge’de `edge://extensions` adresini açın. **Geliştirici modu** seçeneğini açın.
4. **Paketlenmemiş öğe yükle** düğmesine basın. İçinde `manifest.json` bulunan klasörü seçin.
5. Tarayıcının uzantılar menüsünden **Manga Çeviri** simgesini sabitleyin. Bir manga bölümü açıp simgeye tıklayın. **Bu sayfada etkinleştir** düğmesine basın ve istenirse siteye erişim izni verin.

## Okuma menüsü

**Geçerli sayfayı çevir** ile başlayın. **Otomatik çeviri** açıkken aşağı kaydırdıkça yeni görseller çevrilir. Yazı boyutunu kaydırıcıdan ayarlayabilir, **Orijinal metni göster** ile İngilizceye dönebilirsiniz.

<p align="center">
  <img src="docs/manga-ceviri-070.png" width="760" alt="Manga Çeviri 0.7.0 menüsünün açık ve koyu temada örnek sayfa durumuyla görünümü">
</p>

## Çeviri motorları

Belleği az olan bilgisayarlarda **Chrome çevirisini hazırla** seçeneğini deneyebilirsiniz. Claude kullanımı isteğe bağlıdır ve ücretlidir.

| Çeviri motoru | Durum |
|---|---|
| **OPUS-MT** | **Önerilen**, varsayılan. Paketin içindedir, ek kurulum gerekmez |
| Chrome çevirisi | Alternatif. Chrome 138+ yerleşik çevirisi; daha az bellek kullanır |
| **Hibrit** | OPUS-MT ve yerel TranslateGemma. Ollama ve `translategemma:4b` gerekir. Claude kullanılmaz |
| TranslateGemma 4B | Deneysel. Ollama ve ~3,3 GB model gerekir; yavaştır |
| Claude API | İsteğe bağlı. Kendi API anahtarınızla çalışır ve kullanım ücretlidir |

### İsteğe bağlı: Claude ile daha anlamlı çeviri

Menüde **Çeviri → Çeviri motoru → Claude** seçilebilir. Çeviri, ücret bilgisinin altındaki onay düğmesine basınca başlar. Claude balonları kırpılmış görüntüleriyle birlikte görür: süslü yazıdaki OCR hatalarını düzeltir, deyimleri anlamına göre çevirir, konuşmanın tonunu ve sen/siz kullanımını korur.

1. API hesabınızı ve kullanım bakiyenizi [Claude Platform](https://platform.claude.com/) üzerinden kontrol edin.
2. **API Keys** bölümünden anahtar oluşturun, Manga Çeviri menüsündeki alana yapıştırıp **Kaydet ve sına**'ya tıklayın.
3. Modeli menüden seçin. Maliyet model, metin ve görsel miktarına bağlıdır.

Claude modunda balon metinleri, kırpılmış balon görüntüleri ve etkin genel ve seri sözlükleri Anthropic'e gönderilir. Bölüm hafızasını açarsanız önceki konuşmaların İngilizce ve Türkçe metinleri de gönderilebilir. API anahtarını Manga Çeviri ayarlarına girin. Anahtar, okuma sitelerinde çalışan betiklerin erişemediği, yalnızca eklenti menüsünün ve arka plan çalışanının okuyabildiği ayrı bir depoda saklanır. Claude hata verirse OPUS-MT ancak **OPUS-MT'ye dönüşe izin ver** seçiliyken devreye girer.

Görseller başka bir alan adından geliyorsa menüde **Görsel sunucusuna izin ver ve çevir** düğmesi çıkar. 8 GB RAM yeterlidir; okurken gereksiz sekmeleri kapatmak akıcılığı artırır.

## Sürüm geçmişi

> Eski adı: MangaFlow. Ayarlarınız, önbelleğiniz ve elle düzeltmeleriniz ad değişikliğinden etkilenmez.

> Bu eklentiyi benim direktiflerimle Claude Code geliştirdi.

**Kaynak sürümü 0.7.0.** [Değişiklikler](DEVAM_NOTLARI.md) · [0.7.0 GitHub sürüm sayfası](https://github.com/ariciyasin2-gif/MangaCeviri/releases/tag/v0.7.0)

### 0.7.0 ile gelenler

- **Yeni menü:** Sayfanın durumu ve sık kullanılan düğmeler ilk ekranda. Ayarlar Okuma, Çeviri, Sözlük ve Gelişmiş bölümlerinde; yalnızca seçili motorun ayarları görünür. Eklentinin artık bir simgesi var.
- **Claude maliyeti:** Claude ve daha pahalı modeller yalnızca ücret bilgisini gösteren onay düğmesiyle başlar. Ayar, bölüm veya izin değişikliği gönderilmiş bir isteği kendiliğinden yinelemez. Yeniden denemek için **Geçerli sayfayı çevir** kullanılır.
- **Çeviri kalitesi:** Büyük harfli balonlarda isim sanılıp İngilizce kalan yaklaşık 600 yaygın manga kelimesi artık çevrilir. Sözlük terimleri başka bir kelimenin içinde aranmaz.
- **Okuma:** Gizlenen veya kayan sayfaların yazıları yeni sayfanın üstünde kalmaz. Çeviriler tam ekranda da görünür. 1'in solundaki tuşa basılı tutunca özgün sayfa görünür.
- **Düzeltmeler:** Elle düzeltilen balonlar okuma yönü değişince kaybolmaz. Kaydedilmemiş sözlük metni menü yenilenince silinmez.

Güncellemeden sonra, metni artık farklı hazırlanan eski sayfalar bir kez yeniden çevrilir. Claude kullanıyorsanız bu sayfalar yeniden ücretlendirilebilir.

<details>
<summary>0.6.0 ve önceki sürümler</summary>

### 0.6.0 ile gelenler

- **Hibrit çeviri** olumsuzluğun kaybolduğu, sözcüklerin tekrarlandığı ve İngilizce kalan satırlara öncelik veriyor. “No one” gibi ifadeler için ek denetim var. Sayı işareti değişen sonuçlar reddediliyor.
- **Şeffaf görsellerde** siyah yazılar OCR öncesinde beyaz zeminle birleştiriliyor. OPUS-MT, kaydırma sırasında yarım kalan çeviriyi yeniden denerken tamamladığı parçaları kullanıyor.
- **Claude API** anahtarı eklentiye özel depoya taşındı. Anahtar değişince eski anahtarla çalışan çeviri iptal ediliyor. Aynı anahtarı yeniden sınamak çeviriyi durdurmuyor. Yeni sayaç tahmini harcamayı gösteriyor. Sunucuya ulaşmış istekler ücretlendirilebilir.
- **Okuma ve bellek** tarafında bölüm geçişleri ve genel açma/kapatma düzeltildi. 24 MB görsel sınırı indirme sırasında uygulanıyor. Önbellek eklentinin kendi alanında yeniden oluşacağı için ilk okuma biraz uzun sürebilir.

### 0.5.0 ile gelenler

- **Claude maliyeti:** Başarısız veya yarım kalan istekler kendiliğinden yeniden gönderilmez. Kaydırma, bölüm hafızası değişikliği veya görselin sayfadan kalkıp geri gelmesi aynı çeviriyi ikinci kez ücretlendirmez. Elle düzeltilen metinler Claude'a gönderilmez.
- **Doğru sonuç:** Çevrilemeyen balonu olan görsel menüde kısmi görünür. OCR hiç yazı bulamazsa görsel tamamlandı sayılmaz. Aynı adreste içeriği değişen görselde eski çeviri gösterilmez.
- **Çeviri kalitesi:** Çeviri grubu imzaları ve site adresleri çevrilmez. Büyük harfli balonlarda karakter adları korunur. OPUS'un tekrarladığı cümleler ve yarım İngilizce kalan çeviriler temizlenir. Sözlük terimleri Türkçe ek alabilir.
- **OCR ve görünüm:** Kısa replikler ("HUH?", "N-NO!") korunur, oyun durum pencereleri satır satır okunur. Uzun Türkçe kelimeler heceden bölünür ve kutudan taşmaz.
- **İzinler ve bellek:** Otomatik çeviri yalnızca açıkça etkinleştirilen okuma sitelerinde çalışır. Önbellekte sözlük metni yerine özeti tutulur. Önbellek ve OCR belleği sınırlı tutulur.

Canlı Claude isteği ve gerçek bir manga sitesinde uzun süreli okuma bu sürümde sınanmadı. Ayrıntılar [DEVAM_NOTLARI.md](DEVAM_NOTLARI.md) dosyasındadır.

### 0.4.9 ile gelenler (0.4.7–0.4.9)

- **Hibrit mod** uzun sayfalarda önce OPUS-MT çevirilerini gösterir. Sayfadaki en riskli replikler (en fazla 6 replik ve 1.200 karakter) tek istekte yerel TranslateGemma tarafından incelenir. Gerektiğinde bir önceki İngilizce balon bağlam sağlar. Sayı, isim veya terim denetiminde reddedilen bir öneri geçerli çevirinin üzerine yazılmaz.
- **Hız** için 16 yaygın replik ve 11 fiil kalıbı tam eşleşmede doğrudan çevrilir. Tekrarlanan replik ve incelemeler yeniden kullanılır. Tamamı önbellekte olan görsellerde modeller yeniden açılmaz.
- **İsimler ve terimler** altında her seri için özel sözlük kaydedebilirsiniz. Seri sözlüğü genel sözlüğe göre önceliklidir.
- **Claude bölüm hafızası** başlangıçta kapalıdır. Açarsanız aynı bölümdeki önceki 3, 6 veya 12 balonun İngilizce ve Türkçe metni Anthropic’e gönderilebilir. Kullanım maliyeti artabilir. Geçmişi menüden görüntüleyebilir veya temizleyebilirsiniz.

### 0.4.6’daki değişiklikler

- Uzun sayfalarda çakışan OCR satırları daha hızlı ayıklanır ve konuşma balonları daha hızlı gruplandırılır.
- Chrome ön çevirisi ve TranslateGemma aynı görselin OCR sonucunu paylaşır. Aynı görselin birden fazla kopyası tek kuyruk işini kullanır.
- Görsel değiştiğinde eski çeviri kutuları temizlenir. İlerleme sayaçları sayfadaki güncel görselleri gösterir.
- OCR ve çeviri önbellekleri bağımsız temizlenir. Hızlı ayar değişiklikleri sırayla kaydedilir.

### 0.4.5'teki değişiklikler (0.4.3–0.4.5)

- **Manga fontları:** Bangers, Bungee, Comic Relief, Kalam ve Patrick Hand pakete eklendi. Beşi de çevrimdışı çalışır ve Türkçe karakterleri içerir. **Okuma → Yazı tipi** menüsünden birini, sistem yazı tipini veya cihazda kurulu bir fontu seçebilirsiniz.
- **Otomatik font eşleştirme:** OCR ile okunan harfler paketli fontlarla karşılaştırılır ve her balon için bir font seçilir. Kısa, düşük çözünürlüklü veya belirsiz örneklerde sistem yazı tipi kullanılır.
- **Yazı rengini eşleştir:** Kaynak yazının dolgu rengi ve belirgin konturu örneklenir. Kontrast düşükse okunabilir standart renk kullanılır.
- **Yazı stilini eşleştir:** İnce, kalın ve eğik yazı yaklaşık olarak ayırt edilir. Çeviri aynı ağırlık ve eğimle çizilir.
- Görünüm ayarları değişince mevcut balonlar yeniden OCR veya çeviri yapılmadan biçimlenir. Tüm hesaplama cihazda yapılır.

### 0.4.2'deki değişiklikler

- **Genel çeviri → Aç / Kapat** tüm sekmelerde çeviriyi durdurur veya yeniden başlatır. Kapatınca çeviri kutuları kaldırılır, ayarlar ve önbellek korunur.
- **TranslateGemma** için ayrı aç/kapat düğmesi, tekrar eden replikler için bellek önbelleği ve üç tam deyim karşılığı eklendi.
- **Claude API** sınamasında bağlantı hatası gösterilir. OPUS-MT'ye geri dönüş kullanıcı seçimine bağlıdır.

### 0.4.0'daki değişiklikler

- **Daha hızlı OPUS-MT ve OCR:** cümleler gruplar halinde çevrilir, yinelenen replikler yeniden çevrilmez, WASM birden çok iş parçacığı kullanır. 12 görsellik sentetik bölümde (Ryzen 5 3500U, en az 2'şer çalıştırma) toplam süre ~57 sn'den ~38 sn'ye indi. Görünen görselde ilk 2 balon hemen, kalanlar birlikte çevrilir; sıradaki görseller baştan toplu çevrilir.
- **TranslateGemma 4B** aç/kapat anahtarı eklendi. İstenirse önce Chrome çevirisi gösterilir, TranslateGemma hazır olunca yerine geçer.
- Bir balon doğrulanamazsa yalnızca o balon işaretlenir; görselin tamamı başarısız sayılmaz.
- Sayı biçimleri (`1,000` → `1.000`), kelime sınırına duyarlı sözlük ve balon birleştirme kuralları düzeltildi.
- OPUS modeli 10 dakika kullanılmazsa bellekten çıkarılır.
- **Kaldırıldı:** Tesseract OCR, Ollama/Qwen, WebGPU/Qwen ve yalnızca Qwen'in kullandığı hikâye bağlamı alanı. Eski ayarlar kendiliğinden OPUS-MT'ye geçer.

### Önceki iyileştirmeler (0.3.1)

- BÜYÜK HARFLİ manga yazısı çeviriden önce normal cümle düzenine çevrilir; satır sonunda tireyle bölünen kelimeler birleştirilir, yaygın OCR hataları (`|` → `I`, `0` → `O`) düzeltilir. Sözlükteki adların yazımı korunur.
- OPUS-MT balonu cümle cümle çevirir; önceden balondaki cümlelerden biri sık sık kayboluyordu. Tarayıcı testindeki sentetik `OF COURSE I DID. / WE PROMIS- / ED, REMEMBER?` balonu uçtan uca “Tabii ki yaptım. Söz vermiştik, hatırladın mı?” olarak çevrildi.
- Çizim çizgilerinden doğan tek satırlık, düşük güvenli sahte balonlar elenir. Geliştirme sırasında 4 sentetik test sayfasında sahte balon sayısı 9'dan 0'a indi, 16 gerçek balonun 15'i korundu; gerçek manga veri kümesinde ölçülmedi.
- Görsel kaydırılıp geçildiğinde iptal edilen iş artık çeviri modelini kapatmaz; model yeniden yüklenmez. OCR ile çeviri ayrı sıralarda çalışır ve aynı anda iki (hızlı profilde üç) görsel işlenir.
- **Aşamalı gösterim:** Bir görselin tüm balonlarının çevrilmesi beklenmez; önce ilk 2 balon, sonra 4'erli parçalar sırayla çevrilip geldikçe gösterilir. Tam yanıt yalnızca tüm parçalar bitince önbelleğe alınır; iptal edilen işte biten parçalar önbellekte kalır. Webtoon önden yükleme alanı aşağıda 3 yerine 5 ekran boyuna çıkarıldı. Sentetik 4 sayfalık kaydırma testinde (OPUS-MT, PP-OCR, 4'er çalıştırma, gürültülü ortak makine) sayfa görünür olduktan sonra ilk Türkçe balona kadar geçen ortalama süre ~5,9 sn'den ~4,2 sn'ye indi; tüm balonların bitmesi ise parçalı çeviri yükü nedeniyle ~5,9 sn'den ~6,0 sn'ye çıktı.
- **Uyumlu kaplama rengi:** Türkçe kutunun rengi, balonun altındaki görüntü bölgesinden (küçültülmüş kopyada, parlaklık ortancasıyla) örneklenir: koyu sistem kutularında koyu zemin + beyaz yazı, beyaz balonlarda beyaz zemin + siyah yazı.
- **İlk yükleme maliyeti:** OPUS modeli tarayıcı oturumu başına bir kez yüklenir ve geliştirme makinesinde yaklaşık 7 sn sürdü (eskiden ~37 sn; model dosyalarının parça parça kopyalanması kaldırıldı). Yükleme ilk manga görseli görüldüğünde OCR ile paralel başlar. Model hazırken aynı makinede sayfa başına yaklaşık 7 sn (OCR ~3,8 sn + çeviri ~3,5 sn) ölçüldü; süre donanıma ve sayfadaki metin miktarına göre değişir.

</details>

## Geliştirici kurulumu

Node.js 24 ve npm gereklidir. Kaynağı klonlayıp proje klasöründe çalıştırın:

```sh
npm ci
npm test
npm run check
npm run assets:install
npm run test:assets
npm run verify
npm run build
```

`assets:install` paket içi WASM dosyalarını, PP-OCR ve OPUS modellerini hazırlar. Yaklaşık 600 MB veri indirir; kullanılan npm paketleri kilitlidir, indirmeler boyut/SHA-256 kontrolünden geçer. İndirmeler **geliştirme/paket hazırlama** sırasında yapılır. Çalışan eklenti uzaktan JavaScript veya model yüklemez. Node/npm yalnızca geliştirici kurulumunda gerekir.

`dist/MangaCeviri-0.7.0.zip` dosyasını çıkartın. Chrome'da `chrome://extensions`, Edge'de `edge://extensions` sayfasında geliştirici modunu açıp çıkarttığınız, `manifest.json` içeren klasörü **Paketlenmemiş öğe yükle** ile seçin. Manga bölümünde araç çubuğundaki Manga Çeviri simgesinden etkinleştirin.

**Okuma → Yazı stilini eşleştir** seçeneği OCR satırlarının kalınlığını ve eğimini yaklaşık olarak çeviri kutularına uygular. Ayar mevcut kutuları anında biçimlendirir.

**Yazı rengini eşleştir** dolgu rengini ve belirgin konturu örnekler. **Yazı tipi → Otomatik eşleştir**, her balonun okunabilen harflerini beş çevrimdışı manga fontuyla karşılaştırır. **Yazı stilini eşleştir** açıkken güvenilir bir aday bulunursa o font kullanılır. Menüden doğrudan paketli bir fontu, sistem yazı tipini veya cihazınızda kurulu bir fontu da seçebilirsiniz.

Sayfa ve gerekiyorsa görsel CDN'i için izin verin. Ardından **Geçerli sayfayı çevir** veya otomatik çeviriyi kullanın. Orijinal/Türkçe geçişi, yazı boyutu ve RTL/LTR okuma yönü vardır. Katmana çift tıklayarak Türkçe düzeltme yapılabilir; düzeltme saklanır.

### Yerel varlıklardan çevrimdışı hazırlama

Elinizde daha önce hazırlanmış tam bir eklenti klasörü varsa:

```sh
npm run assets:install -- --from "/yerel/tam-eklenti-klasoru" --offline
```

Bu klasörden yalnızca beklenen varlık yolları okunur; her dosyanın özeti doğrulanır. İlk `npm ci` için npm önbelleği/ağ gereksinimi ayrıdır.

## Chrome yerleşik çeviri modu (alternatif)

Chrome 138+ masaüstünde tarayıcının yerleşik **Translator API**'si kullanılır (`chrome-translator.js`). Çeviri bu bilgisayarda yapılır; konuşma metni bir çeviri sunucusuna gönderilmez. İngilizce→Türkçe dil paketini ilk kullanımda Chrome indirir ve Chrome indirmeyi yalnızca bir kullanıcı tıklamasıyla başlatır: Manga Çeviri penceresinde **“Chrome çevirisini hazırla”** düğmesine bir kez tıklayın. Paket hazır olana kadar, API yoksa veya bu cihazda kullanılamıyorsa OPUS-MT otomatik kullanılır ve durum alanında uyarı gösterilir. Chrome hazırken 500 MB'lık OPUS modeli önceden yüklenmez. Çeviri önce içerik betiğinde denenir; sitenin kökeninde paket görünmezse eklenti kökenindeki offscreen belgesinde yapılır. Önbellek kayıtları Chrome sürümüyle ayrılır, OPUS kayıtlarıyla karışmaz. Sayı veya ad denetimini geçmeyen balon gösterilir ama turuncu noktayla işaretlenir; Chrome çevirisi hata verirse OPUS-MT uyarıyla kullanılır. Gerçek Chrome çeviri kalitesi bu depoda otomatik test edilmedi (test Chromium'unda dil paketi indirilemiyor).

## TranslateGemma modu (deneysel)

[Resmî Ollama](https://ollama.com/download) kurulumundan sonra modeli kendiniz indirin (~3,3 GB):

```sh
ollama pull translategemma:4b
```

Menüde **Çeviri → Çeviri motoru → TranslateGemma 4B** seçip alttaki düğmeye basın ve tarayıcının istediği yerel erişim iznini değerlendirin. Ollama veya model hazır değilse önceki motor korunur. Varsayılan adres `http://127.0.0.1:11434`; aynı bölümdeki adres alanından değiştirilebilir. Hibrit mod için aynı listeden **Hibrit** seçin. Hibrit ve TranslateGemma modları kapalıyken çeviri için Ollama kullanılmaz. Görsel değil, yalnızca konuşma metni yerel servise gönderilir.

Gerekirse Ollama'yı durdurup aynı terminal oturumunda yalnızca kendi eklenti kimliğinize izin vererek yeniden başlatın. PowerShell örneği:

```powershell
$env:OLLAMA_HOST = "127.0.0.1:11434"
$env:OLLAMA_ORIGINS = "chrome-extension://EKLENTI_KIMLIGINIZ"
ollama serve
```

Eklenti kimliği ayarlar ekranında ve tarayıcının eklenti ayrıntılarında gösterilir. Kaynak klasörünü değiştirerek yeniden yükleme kimliği değiştirebilir. CORS için joker yıldız kullanmayın; servisi tüm ağ arayüzlerine açmayın. Eklenti CORS'u devre dışı bırakmaz. Bağlantı ve model değişiminde yeniden sınayın. Yalnızca izin verirseniz OPUS geri dönüşü yapılır; gerçek kullanılan motor durum alanında gösterilir.

## Modüller

- `content.js`: gözlemciler, sınırlı görev kuyruğu, Pipeline ve IndexedDB.
- `ocr-paddle.js`: PP-OCR motoru (DBNet algılama, CTC tanıma, satır birleştirme). Model, OCR önbelleğinde bulunmayan bir görsel işlendiğinde yüklenir. Boş (tek renkli) satır bantları algılamaya gönderilmez, tanıma benzer genişlikteki satırları birlikte çalıştırır; iptal her adım arasında denetlenir.
- `overlay-renderer.js`: ölçeklenen metin katmanı.
- `translation-contract.js`, `translator.d.ts`: ortak çeviri arayüzü, sıralı balonlar, sözlük ve doğrulama.
- `translator-providers.js`: OPUS ve Ollama sağlayıcıları.
- `ollama-client.js`: kullanıcı izinli loopback istemcisi, model digest'i ve hata yönetimi.
- `offscreen.js`, `translation-worker.js`, `service-worker.js`: motor yaşam döngüsü ve güvenli iletişim.
- `tools/`: doğrulanmış varlık hazırlama, test ve paketleme araçları.

OCR kayıtları çeviri motorlarından bağımsızdır. Çeviri önbelleği model kimliği/sürümü ve sözlükle ayrılır. Hibrit mod ve Claude bölüm hafızası kullanılan bağlamı da önbellek anahtarına dahil eder. Sayı ve isim kontrolleri **anlam hatalarını kesin saptamaz**.

## Testler ve katkı

`npm test` model indirmeden kuyruk, önbellek, OCR satır birleştirme ve gürültü eleme, çeviri öncesi metin düzeltme, çeviri sözleşmesi, global `fetch` alıcısı ve depo araçlarını sınar. `npm run test:assets` hazırlanmış tokenizer kimliklerini sınar.

Gerçek OCR/OPUS için varlıkları hazırladıktan sonra:

```sh
npx playwright install chromium
npm run test:browser
```

Tarayıcı testi ayrı geçici profil kullanır; gerçek Chrome profilini değiştirmez. Ollama testine açıkça katılmak için `MANGAFLOW_TEST_OLLAMA=1` verin ve geçici test eklentisinin kökeni/izinleri için CORS koşullarını ayrıca değerlendirin. Kullanma hakkınız olan manga görselini `MANGAFLOW_REFERENCE` ortam değişkeniyle tam dosya yolu olarak verebilirsiniz. Telifli manga görsellerini bu depoya eklemeyin. Başarısız test sıfır çıkış koduyla gizlenmez.

`npm run test:performance` isteğe bağlı ağır ölçümdür. Tek örnek veya sentetik görsel sonuçlarını genel manga kalitesi diye raporlamayın. Ayrıntılar [TESTING.md](TESTING.md) içinde.

[Katkı rehberi](CONTRIBUTING.md) · [Yol haritası](ROADMAP.md) · [Bilinen sınırlar](docs/LIMITATIONS.md) · [Lisans bildirimleri](THIRD_PARTY_NOTICES.md) · [GitHub'da paylaşma](GITHUB-YAYINLAMA.md)

## Lisans

Manga Çeviri kaynakları [MIT](LICENSE) lisanslıdır. Transformers.js, ONNX Runtime, PP-OCR ve OPUS modelinin kendi lisansları ayrıdır. OPUS modeli ve düzeltilmiş tokenizer CC BY 4.0 atıf koşullarıyla kullanılır; kaynak ve değişiklik bildirimi paketlerde korunur. Model ağırlıkları ve derlenmiş motorlar Git geçmişine dahil değildir.
