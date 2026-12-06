# Study Notes Maker

Ders PDF'lerinden öğrenci tarzı ders notları ve deneme testleri hazırlayan masaüstü uygulaması. Yapay zeka tamamen bilgisayarınızda çalışır: hesap, kart veya API anahtarı gerekmez, PDF'leriniz hiçbir yere gönderilmez.

*A desktop app that turns study PDFs into student-style notes and practice tests, using a free AI model that runs entirely on your own computer.*

## Özellikler

- PDF ekleyin, sayfa aralığı ve ayrıntı düzeyi seçip ders notu oluşturun
- Soru sayısı ve türü seçerek deneme testi oluşturun (her sorunun kaynak sayfası gösterilir)
- Kitaplık rafı görünümü ve defter kapakları
- Açık / koyu tema, Türkçe ve İngilizce arayüz
- Notları PDF olarak kaydetme veya kopyalayıp Word'e yapıştırma
- Uzun işleri durdurup kaldığı yerden devam ettirme

## Kurulum (geliştirme)

Gereksinimler: Node.js 20+ ve npm.

```bash
npm install
npm start
```

İlk açılışta uygulama içindeki "Yapay zekayı indir" düğmesiyle model bir kez indirilir (yaklaşık 2,5 GB). En az 8 GB RAM ve yaklaşık 3 GB boş disk alanı önerilir.

## Derleme

```bash
npm run dist:win    # Windows (portable .exe)
npm run dist:mac    # macOS
npm run dist:linux  # Linux
```

Çıktılar `dist/` klasörüne yazılır.

## Testler

```bash
npm test
```

## Teknolojiler

Electron, [node-llama-cpp](https://github.com/withcatai/node-llama-cpp), pdf.js, pdf-lib, marked, DOMPurify.
