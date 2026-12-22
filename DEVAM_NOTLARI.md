# Manga Çeviri 0.7.0

- **Menü** baştan tasarlandı: durum balonu, tek motor seçici, dört katlanır bölüm, koyu ve açık tema, AA kontrast. Claude, hibrit ve TranslateGemma ayrı bir onay düğmesiyle başlar. Silme işlemleri yerinde ikinci kez sorulur. Başarısız görseller ilerleme sayılmaz.
- **Claude ücret güvenliği:** gönderilen her ücretli istek bu sekmede kaydedilir. Sonucu alınamayan veya hatalı istek yalnızca **Geçerli sayfayı çevir** ile yeniden gönderilir. OPUS izni, okuma yönü, bölüm veya görsel izni değişikliği isteği yinelemez. Önbellek okunamazsa ücretli istek gönderilmez. Kayıt sayfa belleğindedir: sayfa tamamen yenilenirse başarısız sayfa yeniden gönderilebilir.
- Bir balonu elle düzeltmek sayfanın kalanını yeniden ücretlendirmez.
- Otomatik çeviri kapalıyken **Görsel sunucusuna izin ver ve çevir** düğmesi, izin verilen görselleri çevirir.
- Model, sözlük veya motor bilerek değiştirilirse görünen sayfalar yeni seçimle yeniden çevrilir ve ücretlendirilir.
- **Çeviri:** eksik 597 manga kelimesi sözlüğe eklendi ("YOU BRAT!" artık çevrilir). "GIVE JINWOO…" gibi cümlelerde fiil ada katılmaz. İmza sayfasındaki takma adlar çevrilmez. Sözlük terimi yalnızca kelime başında ve Türkçe ekleriyle kabul edilir. Metni artık farklı hazırlanan eski kayıtlar bir kez yeniden çevrilir; Claude'da bu ücretlidir.
- **Çizim:** ölçme ve yazma ayrıldı, yazı genişlikleri saklanıyor. 80 görsellik yapay sayfada boyut değişiminde kare süresi 12–35 ms'den 5–8 ms'ye, balon başına font eşleştirme 40–49 ms'den 21–25 ms'ye indi. Düz kaydırmada ölçülebilir kazanç yok.
- **OCR:** JavaScript bölümü iki gerçek sayfada yaklaşık yarıya indi, okunan metin aynı kaldı. Sürenin çoğu model hesabı olduğu için toplam sürede kanıtlanmış bir kazanç yok.
- Gizlenen, kayan ve tam ekrandaki sayfalarda çeviri kutuları doğru yerde durur. Yalnızca `<source>` adresini değiştiren tembel yükleyiciler desteklenir. İçeriği değişen "yazı yok" görseli yeniden okunur.
- Elle düzeltmeler sıra numarası yerine balonun konumuna bağlanır. Eski düzeltmeler okunmaya devam eder.
- Kuyrukta iptal edilen işler yer tutmaz. Motor açılırken gelen iptal kaybolmaz.
- **Güvenlik:** `https://*` gibi joker içeren görsel adresleri site izni isteğine dönüşemez.
- Menüdeki genel sözlüğe yazılıp kaydedilmemiş terimler, menü kendini yenileyince silinmez.
- Menü, çoklu sekme ve okuyucu testleri her değişiklikte GitHub'da da çalışır. Takılan test 6 dakikada durur ve kaldığı adımı yazar.

# Manga Çeviri 0.6.0

- Hibrit düzeltmede “No one” gibi olumsuz ifadeler korunur. İşareti değişen sayılar reddedilir. “HP-10” ve “−10 HP” aynı işaretle okunur.
- Claude anahtarı değişirse eski anahtarı kullanan çeviri iptal edilir. Aynı anahtarı yeniden doğrulamak çeviriyi durdurmaz. Boş anahtarla gereksiz site izni istenmez. Daha önce sunucuya ulaşmış istekler ücretlendirilebilir.
- OCR, şeffaf zeminleri beyaz üzerinde işler. Mevcut OCR kayıtları görseller yeniden açıldıkça yenilenir.
- OPUS yeniden denerken görünürlük değişse bile aynı parça düzenini kullanır. Sekme kapanırken eski önbellek bağlantısını kapatma hatası giderildi.
- Menü, okuyucu ve çoklu sekme testleri yeni modüllere uyarlandı.

## Diğer yenilikler

- Hibrit modda TranslateGemma'ya gönderilecek satırlar anlam hatalarına göre seçilir: olumsuzluğu kaybolan ("I don't know" → "biliyorum"), aynı kelimede takılan ("dur dur dur"), içinde İngilizce kelime kalan, soru işareti düşen ve deyim ya da öbek fiil içeren ("give up", "get away with") satırlar önce incelenir. Sayfa başına tek istek ve 6 satır sınırı değişmedi. Gemma'nın düzeltmesi olumsuzluğu kaldırıyor veya takılıyorsa OPUS satırı korunur. Seçim değiştiği için hibrit önbellek kimliği `select-v7` oldu; hibrit sayfalar bir kez yeniden çevrilir.

- Claude süre sınırı artık yanıtın tamamına uygulanmıyor: yanıt 90 saniyede başlamalı, akış 60 saniyeden uzun susmamalı, toplam en fazla 4 dakika (servis çalışanının 5 dakikalık sınırının altında). Önceden 90 saniyeyi aşan uzun sayfalar, akış sürerken bile kesiliyordu.
- Chrome yerleşik çevirisi offscreen belgesinde çalışırken iptal edilen görselin çevirisi de durur. Önceden kaydırıp geçilen ya da bölüm değişince bırakılan görseller arka planda çevrilmeye devam ediyor, sıradaki görselleri bekletiyordu.
- Görsel içerik betiğinden de arka plandan da indirilse veri adresine aynı tür yazılır, aynı görsel aynı önbellek anahtarını alır. Bu yoldan önbelleğe alınmış bazı görseller bir kez yeniden işlenebilir.

- Derin inceleme düzeltmeleri: (1) Aynı kimlikle yeniden başlatılan Ollama ve görsel indirme işlerinde, eski iş bitince yenisinin iptal tutamağı silinmiyor; iptal artık doğru işe ulaşır (Claude işleri zaten böyleydi). (2) Arka planda indirilen görselin veri adresine sunucunun `Content-Type` başlığı olduğu gibi yazılmıyor: parametreler atılır, görsel olmayan türde `image/png` kullanılır (`imageMime`). (3) Açılır penceredeki harcama özeti bozuk kayıtta (tutar veya token sayısı yok) hata vermiyor, sıfır gösteriyor. (4) Balon düzenlemesi bitince katman tüm katmanlar taranmadan doğrudan bulunur. (5) `popup.js` başındaki, Chrome 116+ sürümlerinde hiç çalışmayan Vite modulepreload yaması silindi.

- OCR ve çeviri önbelleği artık okunan sitenin IndexedDB alanında değil, eklentinin kendi kökeninde arka planda tutulur. Site betikleri eski yerdeki kayıtları okuyabiliyor ve sahte çeviri yazabiliyordu. İçerik betiği önbelleğe mesajla ulaşır; önbelleğe ulaşılamazsa çeviri durmaz. Eski sürümün sitede bıraktığı `mangaflow` veritabanı, yalnızca bizim biçimimizdeyse (`ocr` ve `tr` depoları) silinir. Kayıtlar artık siteler arasında ortaktır; aynı görsel başka sitede yeniden işlenmez. Önceki önbellek taşınmaz, bir kez yeniden oluşur.
- Sayfa yenilenmeden bölüm değiştiren okuyucularda (sonsuz kaydırma veya önce içeriği sonra adresi güncelleyen siteler) yeni bölümün görselleri artık çevrilir. Önceden adres değişmeden eklenen görseller eski bölümde sayılıyor ve hiç çevrilmiyordu.
- OCR ve yerel çeviri kuyruğunda her istek, bekleme dahil en fazla 4,5 dakika sürer. Kuyrukta çok bekleyen görsel "meşgul" döner ve birazdan yeniden denenir; uzun OCR sürerken arka plan canlı tutulur. Önceden kuyruk uzayınca Chrome arka planı 5 dakikada kapatıyor, bekleyen bütün görseller hata veriyordu.
- Ollama ve Claude istekleri artık akışlı (stream) gelir ve servis çalışanı uzun çeviri sürerken her 20 saniyede bir canlı tutulur. Önceden yanıt 30 saniyeden uzun sürünce Chrome arka planı kapatabiliyor, çeviri yarıda kalıyordu. Claude akışı yarıda koparsa o ana kadarki kullanım yine sayaca yazılır ve hata açıkça gösterilir.
- 24 MB görsel sınırı artık indirme sırasında uygulanır. Sunucu boyut bildirmese ya da yanlış bildirse de sınır aşıldığı anda indirme kesilir; çok büyük bir görsel önce tamamen belleğe indirilmez.
- Genel sözlük artık kaydedilmeden önce denetlenir. 64'ten fazla terim, boş kaynak veya hedef, 80 karakterden uzun ya da tekrarlanan terim varsa sözlük kaydedilmez ve sorunlu ilk satır menüde gösterilir. Önceden bu satırlar sessizce atılıyordu. Seri sözlüğü de aynı açıklamayı gösterir.
- Claude ayarlarında **harcama sayacı** var. Eklentinin gönderdiği her ücretli Claude isteğinin giriş ve çıkış token sayısı toplanır ve Anthropic liste fiyatıyla yaklaşık dolar karşılığı gösterilir. Kesilen yanıtlarda yalnızca alınabilen kullanım bilgisi sayılır. **Sayacı sıfırla** ile yeni bir dönem başlatılabilir. Kesin tutar Claude Console faturasındadır.
- Claude API anahtarı artık `chrome.storage.local`'da değil, eklentinin kendi kökenindeki ayrı bir IndexedDB deposunda (`claude-key-store.js`) tutulur. `chrome.storage.local` okuma sitelerindeki içerik betiklerine de açıktı ve değişiklik olayları anahtarı o sekmelere taşıyordu. Eski sürümden kalan anahtar güncellemeden sonra ve ilk okumada bir kez taşınır ve eski yerinden silinir. Sitelere yalnızca gizli olmayan "doğrulandı" zaman damgası görünür.

# Manga Çeviri 0.5.1

- Eklentinin adı **MangaFlow**'dan **Manga Çeviri**'ye değişti. Chrome'daki ad, menü başlığı ve mesajlar güncellendi. İç ayar ve önbellek anahtarları değişmedi; ayarlar, önbellek ve elle düzeltmeler korunur.
- GitHub deposunun adı **MangaCeviri** oldu. Eski bağlantılar GitHub tarafından yeni adrese yönlendirilir. Kurulum paketi artık `MangaCeviri-<sürüm>.zip` adıyla yayımlanır.
- Kodda başka bir değişiklik yoktur.

# MangaFlow 0.5.0

## Son düzeltmeler (rc.7)

- Bölüm hafızası bağlamı değişince yalnızca eksik balonlar Claude'a yeniden gönderilir. Tamamlanan gruplar tekrar ücretlendirilmez.
- Sunucuya ulaşmış bir Claude isteği kaydırma veya görselin sayfadan kaldırılması nedeniyle iptal edilmez. Sonraki paketler görsel yeniden görünene kadar bekler.
- Geçerli bir API anahtarı kaydedilince yalnızca anahtar hatası nedeniyle bekleyen görseller yeniden sıraya girer. Eski anahtarla başlamış isteğin geç gelen hatası yeni anahtarı engellemez.
- Aynı adres ve boyutla yeniden yüklenen görselin içeriği bayt özetiyle karşılaştırılır. İçerik değiştiyse eski kutular kaldırılır ve görsel yeniden okunur.
- OCR okunabilir metin bulamazsa görsel tamamlandı sayılmaz ve çeviriye gönderilmez. Önbellekteki eski boş sonuçlar da yeniden okunur.
- Hafıza derinliği veya açma/kapatma değişikliği bir sonraki Claude isteğine hemen yansır. Servis çalışanı eski ayarla gelen isteği reddeder.

## Güvenilirlik ve gizlilik (rc.6)

- Claude sınaması sürerken motor, model, anahtar veya genel ayar değişirse geç gelen yanıt yeni seçimi değiştiremez. Önbellek temizliği nedeniyle bekletilen resimler hata sayılmaz. Aynı resim sayfadan kaldırılıp yeniden eklenirse başarısız Claude isteği tekrarlanmaz.
- Okuma adresi protokol, alan adı ve bağlantı noktasıyla doğrulanır. İzin verilmezse eklenti başlatılmaz.
- Çeviri önbelleği anahtarlarında sözlük metni yerine SHA-256 özeti tutulur. Her sitede eski kayıtlar o sitenin önbelleği ilk açıldığında dönüştürülür. Bu işlem çeviri metnini şifrelemez.
- Claude modunda pikselleri okunamayan dış görseller güncel içerik özetiyle denetlenir. Bu ek kontrol indirme gerektirebilir.
- Kısmi çeviri sayısı menüde görünür. Tek başına seslenme olarak kullanılan Jinwoo! gibi adlar korunur. The King gibi unvanlar otomatik olarak özel ad kabul edilmez.
- Oturumlar kısa olsa da önbellek sınırı uygulanır. OCR ısınmasının tekrarlanması boşta bellek bırakmayı engellemez. Sistem yazı tipi eşleşmeleri korunur.
- Yerel denemede iki manga görseli üç tur işlendi. Her tur 25 gruptan altısı imza veya site adresi olarak ayrıldı. 15 grup çevrildi, dört grup eksik kaldı. Canlı Claude kullanılmadı.

## Claude maliyeti ve güvenlik

- Claude'dan başka bir motora geçildiğinde açık sekmelerin tümü yeni motora geçer. Diğer sekmeler Claude'a istek göndermeye devam etmez.
- Yeni API anahtarı yalnızca kısa sınama başarılı olursa kaydedilir. Hatalı anahtar, çalışan eski anahtarın yerini almaz.
- Başarısız bir Claude isteği kendiliğinden yeniden gönderilmez. Yeniden denemek için **Geçerli sayfayı çevir** kullanılır. Eksik kalan balonlarda yalnızca eksik olanlar yeniden gönderilir.
- Claude modunda **Önbelleği temizle**, açık sayfadaki görselleri kendiliğinden yeniden çeviriye göndermez.
- Elle düzeltilen metinler bölüm hafızasına eklenmez, Claude'a veya hibrit bağlama gönderilmez.
- Menüdeki gizlilik metni düzeltildi. OCR ve tam görsel cihazda işlenir. Claude seçiliyse balon metinleri, kırpılmış balon görüntüleri ve etkin sözlükler Anthropic'e gönderilir. Bölüm hafızası açıksa önceki konuşmalar da paylaşılır.
- Claude yapılandırılmış çıktıyı desteklemeyen bir modelde yalnızca o model için biçimsiz yanıta geçer. Diğer modeller etkilenmez.

## Doğru sonuç ve izinler

- Bazı balonları çevrilemeyen görsel tamamlanmış sayılmaz. Menüde kısmi sonuç olarak görünür.
- Otomatik çeviri yalnızca **Bu sayfada etkinleştir** ile açıkça eklenen okuma sitelerinde çalışır. Görsel sunucuları için verilen izinler siteyi kendiliğinden etkinleştirmez.
- Otomatik çeviri kapalıyken **Geçerli sayfayı çevir** yalnızca o an sayfadaki görselleri çevirir. Sonradan yüklenen görseller işlenmez.
- Elle düzeltilen çeviriler sayfa yenilendikten sonra da korunur. **Elle düzeltmeleri sil** bunları önbellekten ayrı olarak temizler.

## Bellek ve hız

- Çeviri önbelleği her 50 kayıtta bütün kayıtları belleğe yüklemek yerine toplam boyutu izler ve gerektiğinde en eski kayıtları siler.
- PaddleOCR bir dakika kullanılmazsa bellekten çıkarılır. En büyük görsel boyutu cihaz belleğine göre sınırlanır.
- **Önbelleği temizle** OPUS-MT ve TranslateGemma'nın bellek içi önbelleklerini de boşaltır. Ollama model bilgisi 15 saniye saklanır ve her istekte yeniden sorgulanmaz.
- Yerel motorlarda başka bir alan adından gelen görselin OCR sonucu önbellekteyse görsel yeniden indirilmez. İlk okumada görselin adresi ve boyutu içerik anahtarıyla eşlenir.
- Kaydırma sırasında yalnızca ekrandaki ve ekrana yakın çeviri kutularının konumu ölçülür. Uzun bölümlerde her görsel için düzen hesabı yapılmaz.

## Çeviri ve görünüm

- Hibrit mod önceki üç İngilizce repliği bağlam olarak kullanır. İki replik birlikte incelenirken de önceki konuşma kullanılır.
- OPUS-MT'nin aynı cümleyi iki üç kez yazması ("Dış tanrılar. Dış tanrılar.") ve kaynakta olmayan kısa replik eklemesi ("... - Evet.") temizlenir. Önbellekteki eski OPUS çevirileri bu nedenle bir kez yenilenir.
- Çeviri grubu imzaları ("PR leafsky", "TL: Kaiser", "Translated by ...") ve site adresleri ("Asura.gg/discord Asurascans.com") çevirmene gönderilmez, özgün hâlleriyle kalır. Claude modunda bunlar için ücret ödenmez ve bu satırlar sayfayı "bazı balonlar çevrilemedi" diye işaretlemez. "Raw meat" veya "Cleaning up" gibi konuşmalar imza sayılmaz.
- Tümü büyük harfli balonlarda kişi adları korunur: "WHERE ARE YOU GOING, JINWOO?" modele "Where are you going, Jinwoo?" olarak gider. Önceden ad küçük harfe iniyor, model de onu küçük yazıyor veya kelime sanıyordu ("Did you see rose?" → "Gördün mü? Rose?"). Ad, OPUS sözlüğünde olmayan, İngilizce ekle bitmeyen ve "the", "his", "three" gibi bir kelimeden sonra gelmeyen kelimedir. "Rose" veya "Cha" gibi aynı zamanda İngilizce kelime olan adlar tanınmaz; bunlar için seri sözlüğü kullanılmalıdır.
- Yarım çevrilmiş İngilizce ("Tamam, let's go!", "Seriously mi?", "Here's the translation: …") gösterilmez. Türkçede de geçen kısa kelimeler (ne, on, son, can) bu denetime takılmaz; cümle başındaki "Okay," veya "Seriously," artık karakter adı sayılıp aynen korunmaz.
- Sözlük terimleri Türkçe ek alabilir: "gölge ordusu" için "gölge ordumuz", "Avcı" için "Avcı'ya", "Kılıç" için "Kılıcı" doğru sayılır. OPUS ek getirince artık kelime kelime çeviriye düşülmez. Claude ve Gemma talimatları buna göre güncellendi; eski önbellek kayıtları bir kez yenilenir.
- Kısa gerçek replikler ("HUH?", "N-NO!", "NOOO!", "OH, NO!") düşük OCR güveninde de korunur; "NNN" gibi çizim gürültüsü elenmeye devam eder.
- Oyun durum pencerelerinde her satır ("HP 12,345/12,345", "STR: 45  AGI: 30", "[Quest] Daily training 0/100") ayrı balon olur ve yukarıdan aşağı okunur; ayrı okunan sayı etiketine bağlanır. İki satırı da "X: Y" biçiminde olan bir konuşma balonu artık ikiye bölünür. Önbellekteki sayfalar bir kez yeniden gruplanır.
- Küçük balonlarda uzun Türkçe kelimeler heceden bölünür, kutu gerekirse görsel ve komşu balonlar içinde kalarak en çok 1,4 kat büyür; metin kesilmez. Kenarlık, iç boşluk, object-fit/object-position, CSS ölçekleme, iç kaydırma kapları ve sonradan kayan içerik kutu konumunda hesaba katılır. Katman, görselin boş yerlerine tıklamayı engellemez.
- Bağlamla çelişen deyim kısayolları atlanır. Kaynakta olmayan "dün", "yarın" veya "sonra" gibi eklemeler içeren öneriler reddedilir.
- Düşük güvenli dikey ve hafif eğik satırlar için OCR bir kez döndürülerek yeniden denenir.
- Arka plan kenarlarda güvenilir iki ton gösteriyorsa çeviri kutusu düz renk yerine ince bir geçişle kapatılır.

## Testler ve bilinen sınırlar

`npm test` ana testleri, `npm run test:ui` menüyü, `npm run test:toggle` iki sekmeli Claude ve önbellek senaryolarını sahte Claude yanıtlarıyla sınar. `npm run test:browser` gerçek PaddleOCR ve OPUS-MT ile çalışır. Gerçek Claude isteği gönderilmedi.

İki gerçek manga görseliyle yapılan okuma ölçümünde (`npm run test:reading`) 25 grubun 6'sı imza veya site adresi olarak ayrılır ve çevirmene gitmez; 15'i çevrilir. Çevrilmeyen 4 grup tek kelimelik takma adlardır ("Oaks", "Rue", "Kaiser"). Bunlar tek başına bir karakter adından ayırt edilemediği için özgün hâlleriyle kalır. Canlı manga sitesinde uzun süreli okuma testi yapılmadı.

---

# MangaFlow 0.4.9

## Hibrit modda hız ve anlam

- Önce OCR ve çeviri önbelleği kontrol edilir. Tam isabette PaddleOCR ve OPUS işçisi açılmaz. Yeni görsellerde OCR başlarken çeviri modeli paralel hazırlanır.
- Hibrit mod 16 yaygın repliği ve 11 fiil kalıbını tam eşleşmede yerel olarak çevirir. Özel sözlükle çakışan, zaman bilgisi, özel ad veya olumsuzluk eklenen örnekler kalıp yoluna girmez. Kalıpların bağlama uymadığı durumlarda seri sözlüğünü kullanın.
- Uzun görselde OPUS sonuçları altışarlı gruplarla gösterilir. Önce görselin tüm ilk çevirileri tamamlanır, ardından seçilen replikler TranslateGemma'ya gönderilir. Aynı görselde her incelemeden sonra OPUS'un yeniden yüklenmesi önlenir.
- Tekrarlanan replikler ve incelemeler sekmede ayrı ayrı en fazla 256 kayıtla tutulur. Model sürümü, ilgili sözlük ve kullanılan önceki konuşma hesaba katılır. İki hedef satırı ile bir bağlam ve bir hedef satırının karışmasına yol açan önbellek hatası düzeltildi.
- Bellek sınırlıysa Gemma üretiminden önce OPUS bırakılır. Daha önce üretilen inceleme yanıtı varsa önce yerel sonuç aranır. Soğuk Gemma çağrısı ve sonraki OPUS yüklemesi hâlâ bekletebilir. Eklentinin motor ayarı otomatik değişmez.

## Yerel ölçümler

0.4.8 ile aynı 16 örnek replikte hazırlık dahil 44,8 sn yerine 0.4.9 denemelerinde 18,6 ve 13,4 sn ölçüldü. Son çalıştırmada 15 replik OPUS ile çevrildi. Bir replik tam kalıpla çözüldü ve Gemma üretimi gerekmedi. Bu sonuç bütün manga bölümlerine genellenemez.

Gerçek PaddleOCR ve yerel çeviri motorlarıyla, oluşturulan iki balonlu test görseli 8,4 sn içinde tamamlandı. Model belgesi kapatılıp sayfa yenilendiğinde önbellek 0,20 sn sürdü. Ayrı bir görselde “I left it with him yesterday.” repliği için OPUS önizlemesi 10,4 sn, Gemma düzeltmesi 32,9 sn ve tekrar açılış 0,54 sn sürdü. Çıktı “Dün onu ona bıraktım.” oldu. Canlı manga sitesinde uzun süreli okuma testi yapılmadı.

## Geliştirici notu

Kaynak klasöründe `npm test`, `npm run test:browser`, `npm run test:ui` ve `npm run test:toggle` çalıştırılır. Gerçek yerel model testleri için PowerShell'de `$env:MANGAFLOW_TEST_OLLAMA='1'` ayarını yapın. `node tools/compare-hybrid.cjs hybrid` metinleri, `node tools/compare-hybrid.cjs reader` kalıp yolunu, `node tools/compare-hybrid.cjs reader review` gerçek Gemma düzeltmesini ve önbelleği sınar.

# MangaFlow 0.4.8

## Hibrit çeviri

**Çeviri motoru → Hibrit · OPUS-MT + TranslateGemma** seçeneğini açın ve yerel bağlantı iznini verin. Ollama açık ve `translategemma:4b` yüklü olmalı. Mevcut motor seçimi otomatik değişmez. Ollama yalnızca yerel adresten çağrılır. Claude ve ücretli API kullanılmaz.

- OPUS önce çeviriyi gösterir. Sayfanın en riskli replikleri, en fazla 6 replik ve 1.200 karakter olacak şekilde, tek TranslateGemma isteğinde incelenir. Model satırları birleştirip satır sayısı tutmazsa grup ikiye bölünüp yeniden denenir. Bağlantı hatasında bölme yapılmaz. Kısa veya açık replikler genellikle OPUS'ta kalır. Seçim kuralları zamirler, kip yapıları, koşullu cümleler, uzunluk ve doğrulama hatalarını dikkate alır.
- Tek bir zamirli hedefte, uygunsa önceki bir İngilizce replik yerel bağlam olarak eklenir. Yalnızca hedef satırı gösterilir. Önceki bölümden, gelecek sayfadan veya Claude geçmişinden veri alınmaz. Claude'un 3/6/12 balon ayarı ayrıdır.
- Satır sayısı, eksik veya ek sayı, sözlük, isim ve biçim denetimleri yapılır. Geçersiz öneri OPUS'un geçerli çevirisinin üstüne yazılmaz. Bağlantı hatasında otomatik geri dönüş yalnızca ilgili seçenek açıksa yapılır. Denetimler anlam doğruluğunu garanti etmez.
- Belleği sınırlı tarayıcılarda modeller sırayla kullanılır. OPUS işçisi Gemma incelemesinden önce bırakılır. Gemma isteğinden sonra modelin bellekten çıkarılması istenir. Bu yüzden sonraki OPUS isteği yeniden yükleme gerektirebilir. Yeni satırlarda bekleme olabilir. Çeviri önbelleği iki model sürümünü, seçim kuralı sürümünü, sözlüğü ve mevcut bağlamı hesaba katar.
- Eklentinin açılır menüsünde son görseldeki OPUS, inceleme ve güncelleme sayıları gösterilir. Sayılar birleştirilen konuşma gruplarını esas alır.

## Yerel testler

16 özgün İngilizce örnek replik, dört grup halinde Chromium'da sınandı. Her mod ayrı çalıştırıldı. İlk hazırlık dahil yaklaşık süreler OPUS 14,6 sn, hibrit 44,8 sn, TranslateGemma 44,4 sn. Bunlar tek çalıştırma ölçümleridir. Başlatma sonrası 16 replik için sırasıyla 5,7 / 36,8 / 44,1 sn ölçüldü. Gemma modelinin ilk yüklemesi çeviri süresine dahildir. Bu küçük örneklem genel kalite veya hız üstünlüğü göstermez.

Gerçek PaddleOCR ve yerel modellerle oluşturulmuş iki balonlu test görselinde OPUS önizlemesi 14,8 sn, son görünüm 41,6 sn, sayfa yenilendiğinde önbellek 0,65 sn sürdü. “I left it with him.” için “Onu da bıraktım.” yerine “Ben onu ona bıraktım.” geldi. Alıcı bilgisi korundu. Cümle hâlâ daha doğal ifade edilebilir. Canlı bir manga bölümü ve uzun süreli okuma sınanmadı.

## Geliştirici notları

`hybrid-translator.js` seçim ve çıktı denetimlerini yürütür. `content.js` ilk çeviriyi gösterir ve bağlamı sağlar. `offscreen.js` çeviri kuyruğunu yönetir. `service-worker.js` izinleri kontrol eder, `ollama-client.js` yerel üretimi ve kısa süreli tekrar kullanımını yönetir.

Kaynak klasöründe `npm test`, `npm run test:ui` ve `npm run test:toggle` çalıştırın. Gerçek model testi için PowerShell'de `$env:MANGAFLOW_TEST_OLLAMA='1'` ayarlayıp `node tools/compare-hybrid.cjs reader` veya ayrı ayrı `node tools/compare-hybrid.cjs hybrid`, `node tools/compare-hybrid.cjs opus`, `node tools/compare-hybrid.cjs ollama` çalıştırın. Geçici test profili ve 127.0.0.1 üzerindeki ayrı Ollama süreci kalıcı izinleri değiştirmez.

# MangaFlow 0.4.7

## Bölüm hafızası ve seri sözlükleri

- **Claude API → Bölüm hafızası → Önceki konuşmaları kullan** seçeneği başlangıçta kapalıdır. Açıldığında yeni çevirilerde aynı sekme ve bölümde doğrulama kontrollerinden geçen önceki İngilizce ve Türkçe konuşmalar Claude'a gönderilir. Giriş maliyeti artabilir. Derinlik 3, 6 (varsayılan) veya 12 balon, toplam metin sınırı 1.800 karakterdir.
- Hafızayı okumaya başlamadan önce açın. O andan sonra işlenen görseller kullanılır. Önceden tamamlanan görseller otomatik olarak tekrar çevrilmez. Önceki görsel hâlâ işleniyorsa en fazla 2,5 saniye beklenir. Araya atlanmış bir görsel girerse veya site eski görselleri kaldırırsa daha az bağlam kullanılabilir.
- **Hafızayı görüntüle** en son işlenen görselin sonundaki konuşmaları gösterir. **Bölüm hafızasını temizle** geçici geçmişi sıfırlar. Gönderilmiş istekleri geri çekmez. OCR ve çeviri önbelleğini silmek için ayrı önbellek düğmesini kullanın. Sekme yenilenince, bölüm değişince veya hafıza kapatılınca konuşma geçmişi sıfırlanır.
- **İsimler ve terimler** altında genel sözlüğe ek olarak site ve seri bazında kalıcı bir sözlük bulunur. Örneğin `Shadow Monarch = Gölge Hükümdarı`. Öncelik seri sözlüğündedir. Birleşik sözlük en fazla 64 terim içerir. Boş kaydetmek o serinin kayıtlarını siler. Kaydetme, açık bölümün yeniden çevrilmesine ve Claude kullanılıyorsa yeni isteklere yol açabilir.
- Seri, okuyucu adresinden tanınır. Örnek biçim `/comics/seri/chapter/12`. Desteklenmeyen adreslerde genel sözlüğü kullanın. Adresi hiç değişmeyen sonsuz kaydırma sitelerinde bölüm geçişinde geçmişi elle temizleyin. OPUS-MT, Chrome ve TranslateGemma sözlüğü kullanır. Konuşma geçmişi yalnızca Claude'a gider. Otomatik hikâye özeti yoktur.

## Geliştirici notu

`chapter-memory.js` seri kimliğini, terim önceliğini ve okuma sırasını yönetir. `content.js` OCR kuyruğu ile sonuçları ilişkilendirir. `translation-contract.js` bağlamlı isteklerin önbellek anahtarını SHA-256 ile üretir. `service-worker.js` kayıtlı onayı ve derinliği tekrar kontrol eder. `claude-client.js` önceki konuşmaları hedef balonlardan ayırır. Bağlam için ek görsel gönderilmez.

Testler için kaynak klasöründe `npm test`, `npm run test:ui`, `npm run test:toggle` ve `npm run test:browser` çalıştırın. Claude protokolü sahte yanıtlarla, OCR ve OPUS-MT yerel modellerle sınanır. Gerçek Claude kalitesi ve maliyeti ölçülmedi.

# MangaFlow 0.4.6

**Görsel işleme ve kuyruk.** Çakışan metinleri ayıklama ve yakın satırları birleştirme hızlandırıldı. Aynı görselin birden çok kopyası tek işi paylaşır. Sayaçlar sayfadaki güncel görselleri sayar. Kaynağı değişen veya kaldırılan görsellerin eski kutuları temizlenir.

**Ön çeviri ve bellek.** Chrome ön çevirisi ve TranslateGemma, aynı görsel için OCR sonuçlarını bellekte paylaşır. İki önbelleğin temizlik sayaçları bağımsızdır. Tekrarlanan OCR hazırlığı ve gereksiz font ölçümleri azaltıldı. İptal edilen işlerin arka plandaki görsel isteği de durdurulur.

**Doğrulama.** Kaynak klasöründe `npm test`, `npm run check`, `npm run test:ui`, `npm run test:toggle` ve `npm run test:browser` çalıştırılabilir. Tarayıcı testi yerel PaddleOCR ve OPUS-MT modellerini kullanır. Ollama ve Claude için varsayılan kontroller örnek yanıtlarla çalışır.

## 0.4.5

**Manga fontları.** **Okuma → Yazı tipi** menüsünde Bangers, Bungee, Comic Relief, Kalam ve Patrick Hand yer alır. Beşi de çevrimdışı çalışır ve Türkçe karakterleri içerir. Menüden sistem yazı tipi veya cihazda kurulu bir font da seçilebilir.

**Otomatik eşleştirme.** Yazı stilini eşleştirme açıkken eklenti, OCR ile okunan satırlardaki harfleri paketli fontlarla karşılaştırıp balon başına bir font seçer. Kısa, düşük çözünürlüklü veya belirsiz örneklerde sistem fontuyla devam eder. Birebir sonuç, orijinal font mevcutsa ve Türkçe karakterleri içeriyorsa mümkündür. Bu hesaplama görsel ve metni cihazda tutar.

Font değiştirmek mevcut balonları yeniden biçimlendirir. Yeni görüntü bilgisi için OCR önbelleği bir kez yenilenir. Çeviri önbelleği kendi sürümünü kullanır.

Font eşleştirme testleri `npm test`, menü testi `npm run test:ui`, gerçek PaddleOCR ve yerel OPUS-MT ile tarayıcı testi `npm run test:browser` ile çalıştırılır.

## 0.4.4

**Yazı rengini eşleştir.** Okuma menüsündeki bu seçenek varsayılan olarak açıktır. Eklenti OCR satırlarının piksellerinden yazının baskın dolgu rengini ve yeterince belirgin bir kenar çizgisini örnekler. Düşük kontrast veya benzer olmayan renklerde okunabilir standart rengi kullanır. Çok renkli, desenli ve geçişli yazılarda sonuç yaklaşık olabilir.

**Yazı tipi.** Cihazınızda kurulu yazı tipinin aile adını girip Enter'a basın. Boş alan sistem varsayılanını kullanır. Tam eşleşme için görselde kullanılan fontu bilmeniz ve cihazınıza kurmanız gerekir. Seçilen fontta olmayan Türkçe harfleri tarayıcı sonraki sistem fontundan çizer. Ayar tüm manga sitelerinde geçerlidir.

İki ayar da mevcut çeviri kutularını yeniden OCR veya çeviri çalıştırmadan biçimlendirir. Yeni görünüm bilgisi için eski OCR kayıtları, görseller yeniden işlendiğinde bir kez yenilenir. Renk, kontur ve font sıralaması cihazda hesaplanır.

## 0.4.3

**Yazı stilini eşleştir.** MangaFlow, PaddleOCR'ın bulduğu satırlardan küçük piksel örnekleri alır. İnce, kalın ve çok kalın yazı ile sağa eğik yazıyı yaklaşık olarak ayırır. Türkçe çeviri aynı balonun üzerine uygun ağırlık ve eğimle çizilir. Türkçe harfler için mevcut sistem yazı tipi kullanılır. Küçük, düşük kontrastlı veya karmaşık örnekler standart görünüme döner.

Ayar menüde **Okuma → Yazı stilini eşleştir** altında ve varsayılan olarak açıktır. Ayar değiştiğinde mevcut kutular yeniden OCR veya çeviri çalıştırmadan biçimlenir. Görünüm hesaplaması cihazda yapılır ve OCR önbelleğinde saklanır. Yeni görünüm bilgisi için eski OCR kayıtları ilgili görsel bir sonraki kez işlendiğinde yenilenir.

Yazı stilinin doğrulanması için `npm test`, `npm run test:ui` ve `npm run test:browser` çalıştırılabilir. Yapay ince/kalın/eğik örnekler ve gerçek PaddleOCR ile çizilmiş örnek satır kullanılır. Özel manga fontunun adı ve harf şekillerinin birebir eşleşmesi bu sürümün kapsamı dışındadır.

## 0.4.2

- **Genel aç/kapat.** Menüdeki Genel çeviri düğmesi tüm sekmeleri yönetir. Kapalıyken kutular kaldırılır, çeviri işleri iptal edilir ve yeni sekmeler çeviriye başlamaz. Ayar tarayıcıda saklanır. Yeniden açınca etkin sayfalar mevcut motor ayarlarıyla devam eder.
- **TranslateGemma.** Eklenti içinden açılıp kapatılabilir. Tekrar eden replikler için sınırlı bellek önbelleği ve üç tam deyim eşleşmesi bulunur. Ollama ayrı çalışır.
- **Claude API.** Anahtar sınamasında API hataları gösterilir. Boş çeviri başarısız sayılır. OPUS-MT'ye dönüş kullanıcı seçimine bağlıdır.

Kurulum için README'ye bakın. Daha önce paketlenmemiş olarak kurduysanız, ZIP'i eklentinin mevcut klasörüne çıkarın ve eklentiler sayfasından **Yenile**'ye tıklayın. Manga sekmesini yeniden yükleyin.

`npm test` ve `npm run check` kaynak denetimlerini çalıştırır. `npm run test:ui` menüyü, `npm run test:toggle` birden fazla sekmede açma ve kapatmayı sınar. `npm run test:browser` için doğrulanmış model dosyalarını hazırlayın. Bu sürümde Claude bağlantısı örnek API yanıtlarıyla sınandı. Canlı kullanım bir Claude API anahtarı gerektirir.
