<div align="center">

<img src="build/icon.png" alt="Study Notes Maker" width="120" />

# Study Notes Maker

**Ders PDF'lerini el yazısı tadında defterlere ve deneme testlerine dönüştüren masaüstü uygulaması.**

Yapay zeka tamamen senin bilgisayarında çalışır. Hesap, kart ya da API anahtarı yok; PDF'lerin hiçbir yere gönderilmez.

![Sürüm](https://img.shields.io/badge/s%C3%BCr%C3%BCm-2.6.0-1d5c4d)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-555)
![Electron](https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white)
![Yerel yapay zeka](https://img.shields.io/badge/yapay%20zeka-yerel%20%26%20%C3%BCcretsiz-2ea44f)

<img src="docs/screenshots/kutuphane.png" alt="Not kütüphanesi" width="860" />

</div>

---

## ✨ Neler yapabilir?

| | |
|---|---|
| 📖 **3D kitaplar** | PDF'lerin ve defterlerin ahşap bir kitaplıkta durur; tıkladığın kitap masada açılır, sayfaları gerçekten kıvrılarak çevrilir. İstersen tek düğmeyle düz görünüme geç. |
| ✏️ **PDF okuyucu** | PDF'i ekle, hemen oku: içindekiler, arama, yer imleri ve dört renkli fosforlu kalem. Yapay zekayı indirmen gerekmez. |
| 📚 **Not kütüphanesi** | Her PDF raftaki bir defter olur. Arama (Ctrl K) ile istediğin deftere anında ulaş. |
| 📓 **Gerçek defter görünümü** | Notlar çizgili, sayfası çevrilebilen bir defterde; başlıklar, vurgular, tanım ve "dikkat" kutuları, tablolar. |
| 🎚️ **Üç ayrıntı düzeyi** | *Kısa* (hızlı tekrar), *Normal* (çoğu kişi için ideal), *Ayrıntılı* (sınavda çıkabilecek her şey). |
| ✅ **Deneme testleri** | Çoktan seçmeli, doğru/yanlış ve kısa cevaplı sorular. Her sorunun altında hangi sayfadan geldiği yazar. |
| 🎨 **Defter kapakları** | Her deftere kendine özgü kapak: kraft, kompozisyon, puantiyeli, deri, spiralli ve daha fazlası. |
| 🌙 **Açık / koyu tema** | Gece çalışmaları için koyu mod. |
| 📤 **Dışa aktarma** | PDF olarak kaydet, metin olarak kaydet ya da tümünü kopyalayıp Word'e yapıştır. |
| ⏸️ **Durdur ve devam et** | Uzun işleri durdur, sonra kaldığın yerden sürdür. Süre tahmini her işten önce gösterilir. |
| 🔒 **Tamamen çevrimdışı** | Model bir kez indirildikten sonra internet gerekmez. |

## 📸 Ekran görüntüleri

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/3d-kitaplik.png" alt="3D kitaplık" /><p align="center"><b>3D kitaplık</b></p></td>
    <td width="50%"><img src="docs/screenshots/3d-okuma.png" alt="3D kitapta sayfa çevirme" /><p align="center"><b>3D kitapta sayfa çevirme</b></p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/defter.png" alt="Defter görünümü" /><p align="center"><b>Defter görünümü</b></p></td>
    <td width="50%"><img src="docs/screenshots/kapak.png" alt="Defter kapağı" /><p align="center"><b>Defter kapağı</b></p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/deneme-testi.png" alt="Deneme testi" /><p align="center"><b>Optik form gibi deneme testi</b></p></td>
    <td width="50%"><img src="docs/screenshots/koyu-mod.png" alt="Koyu mod" /><p align="center"><b>Koyu mod</b></p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/kapak-cesitleri.png" alt="Kapak çeşitleri" /><p align="center"><b>Kapak çeşitleri</b></p></td>
  </tr>
</table>

## 🚀 Nasıl kullanılır?

1. **"PDF ekle"** ile bir PDF seç ya da pencereye sürükle. PDF hemen kitap olarak açılır.
2. Not ve test istiyorsan **"Yapay zekayı indir"** düğmesine bas (bir kez, yaklaşık 3 GB).
3. **Defter** sekmesinde sayfa aralığını ve ayrıntı düzeyini seçip notları oluştur.
4. **Deneme testi** sekmesinde soru sayısını ve türünü seçip testi oluştur.

Her şey bilgisayarına otomatik kaydedilir.

## 🛠️ Geliştirme

Gereksinimler: **Node.js 20+** ve npm.

```bash
git clone https://github.com/Kaan-Kocc/study-notes-maker.git
cd study-notes-maker
npm install
npm start
```

### Derleme

```bash
npm run dist:win    # Windows (kurulum dosyası)
npm run dist:mac    # macOS
npm run dist:linux  # Linux
```

Çıktılar `dist/` klasörüne yazılır.

`package.json` içindeki sürüm numarası değişip `main`'e gönderildiğinde GitHub, Windows ve Mac sürümlerini kendisi derleyip **Releases** sayfasında yayınlar. Sürüm notları `release-notes/v<sürüm>.md` dosyasından alınır.

### Testler

```bash
npm test
```

## 💻 Sistem gereksinimleri

- En az **8 GB RAM** (zayıf bilgisayarlar için Ayarlar'dan daha küçük *Hızlı* model seçilebilir)
- Yaklaşık **3 GB** boş disk alanı
- Apple M serisi Mac'lerde ve ekran kartı olan bilgisayarlarda çok daha hızlı çalışır

> **Not:** Taranmış (fotoğraf) sayfalardaki yazı okunamaz; uygulama bu sayfaları bildirir ve atlar. Yazısı seçilebilen PDF'ler sorunsuz çalışır.

## 🧰 Kullanılan teknolojiler

[Electron](https://www.electronjs.org/) · [node-llama-cpp](https://github.com/withcatai/node-llama-cpp) · [pdf.js](https://mozilla.github.io/pdf.js/) · [pdf-lib](https://pdf-lib.js.org/) · [marked](https://marked.js.org/) · [DOMPurify](https://github.com/cure53/DOMPurify)

---

<div align="center">
<sub>Kaan Koç tarafından geliştirildi.</sub>
</div>
