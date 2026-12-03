# JARVIS

Türkçe konuşan, sesle kontrol edilen kişisel asistan. Windows için tek dosyalık uygulama.

## İndir
**[JARVIS.exe'yi indir](https://github.com/ahmetefesar03-star/jarvis/releases/latest/download/JARVIS.exe)**

1. İndirilen `JARVIS.exe`'ye çift tıklayın. "Windows bilgisayarınızı korudu" uyarısı çıkarsa **Ek bilgi → Yine de çalıştır**.
2. Açılan **Ayarlar**'a Claude ve ElevenLabs API anahtarlarını yapıştırıp **Kaydet**.
3. Masaüstüne **JARVIS** simgesi eklenir. Yeni sürümler uygulamanın içinden kendiliğinden gelir.

## Neler yapar
- Çift alkış, Boşluk tuşu veya küreye tıklamayla dinler; ElevenLabs sesiyle konuşur.
- Konuşurken ekranda sahne kartları canlanır: sayı, grafik, Türkiye haritası, Wikipedia kartı. Ekrandaki rakamlar araç verisiyle doğrulanır.
- "Jarvis, aydınlat beni": Türkçe haber kaynakları, hava ve döviz ile gündem brifingi.
- Hava (Open-Meteo), döviz (Merkez Bankası), Wikipedia, internet araması.
- Bilgisayarda iş yapar: site ve uygulama açma, zamanlayıcı, komut çalıştırma.
- API anahtarları yalnızca kendi bilgisayarınızda, Windows şifrelemesiyle saklanır.

## Geliştirme
```bash
npm install
npm start            # uygulamayı geliştirme modunda açar
npm run dist         # dist/JARVIS.exe üretir
```
Yeni sürüm: `package.json` içindeki `version`'ı artırın, `npm run dist`, sonra `JARVIS.exe`'yi `vX.Y.Z` etiketli bir GitHub sürümüne ekleyin. Uygulamalar güncellemeyi kendiliğinden alır.
