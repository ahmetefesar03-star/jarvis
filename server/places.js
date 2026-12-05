'use strict';

// Türkiye'nin 81 ilinin merkez koordinatları (yaklaşık) ve sık kullanılan ilçe/şehir adları.
// Konum aramasında aynı adlı köylerin seçilmesini önlemek için önce bu tablo kullanılır.

const PROVINCES = {
  'adana': ['Adana', 37.00, 35.32], 'adıyaman': ['Adıyaman', 37.76, 38.28], 'afyonkarahisar': ['Afyonkarahisar', 38.76, 30.54],
  'ağrı': ['Ağrı', 39.72, 43.05], 'amasya': ['Amasya', 40.65, 35.83], 'ankara': ['Ankara', 39.93, 32.86],
  'antalya': ['Antalya', 36.90, 30.70], 'artvin': ['Artvin', 41.18, 41.82], 'aydın': ['Aydın', 37.85, 27.85],
  'balıkesir': ['Balıkesir', 39.65, 27.88], 'bilecik': ['Bilecik', 40.14, 29.98], 'bingöl': ['Bingöl', 38.88, 40.50],
  'bitlis': ['Bitlis', 38.40, 42.11], 'bolu': ['Bolu', 40.74, 31.61], 'burdur': ['Burdur', 37.72, 30.29],
  'bursa': ['Bursa', 40.19, 29.06], 'çanakkale': ['Çanakkale', 40.15, 26.41], 'çankırı': ['Çankırı', 40.60, 33.62],
  'çorum': ['Çorum', 40.55, 34.95], 'denizli': ['Denizli', 37.78, 29.09], 'diyarbakır': ['Diyarbakır', 37.91, 40.24],
  'edirne': ['Edirne', 41.68, 26.56], 'elazığ': ['Elazığ', 38.68, 39.22], 'erzincan': ['Erzincan', 39.75, 39.49],
  'erzurum': ['Erzurum', 39.90, 41.27], 'eskişehir': ['Eskişehir', 39.78, 30.52], 'gaziantep': ['Gaziantep', 37.07, 37.38],
  'giresun': ['Giresun', 40.91, 38.39], 'gümüşhane': ['Gümüşhane', 40.46, 39.48], 'hakkari': ['Hakkari', 37.58, 43.74],
  'hatay': ['Hatay', 36.20, 36.16], 'ısparta': ['Isparta', 37.76, 30.55], 'isparta': ['Isparta', 37.76, 30.55],
  'mersin': ['Mersin', 36.80, 34.63], 'istanbul': ['İstanbul', 41.01, 28.97], 'izmir': ['İzmir', 38.42, 27.14],
  'kars': ['Kars', 40.60, 43.10], 'kastamonu': ['Kastamonu', 41.38, 33.78], 'kayseri': ['Kayseri', 38.73, 35.48],
  'kırklareli': ['Kırklareli', 41.73, 27.22], 'kırşehir': ['Kırşehir', 39.15, 34.16], 'kocaeli': ['Kocaeli', 40.77, 29.92],
  'konya': ['Konya', 37.87, 32.48], 'kütahya': ['Kütahya', 39.42, 29.98], 'malatya': ['Malatya', 38.35, 38.31],
  'manisa': ['Manisa', 38.61, 27.43], 'kahramanmaraş': ['Kahramanmaraş', 37.58, 36.94], 'mardin': ['Mardin', 37.31, 40.74],
  'muğla': ['Muğla', 37.22, 28.36], 'muş': ['Muş', 38.75, 41.49], 'nevşehir': ['Nevşehir', 38.62, 34.71],
  'niğde': ['Niğde', 37.97, 34.68], 'ordu': ['Ordu', 40.98, 37.88], 'rize': ['Rize', 41.02, 40.52],
  'sakarya': ['Sakarya', 40.78, 30.40], 'samsun': ['Samsun', 41.29, 36.33], 'siirt': ['Siirt', 37.93, 41.94],
  'sinop': ['Sinop', 42.03, 35.15], 'sivas': ['Sivas', 39.75, 37.02], 'tekirdağ': ['Tekirdağ', 40.98, 27.51],
  'tokat': ['Tokat', 40.31, 36.55], 'trabzon': ['Trabzon', 41.00, 39.72], 'tunceli': ['Tunceli', 39.11, 39.55],
  'şanlıurfa': ['Şanlıurfa', 37.16, 38.79], 'uşak': ['Uşak', 38.68, 29.41], 'van': ['Van', 38.50, 43.38],
  'yozgat': ['Yozgat', 39.82, 34.81], 'zonguldak': ['Zonguldak', 41.45, 31.79], 'aksaray': ['Aksaray', 38.37, 34.03],
  'bayburt': ['Bayburt', 40.26, 40.23], 'karaman': ['Karaman', 37.18, 33.22], 'kırıkkale': ['Kırıkkale', 39.85, 33.51],
  'batman': ['Batman', 37.89, 41.13], 'şırnak': ['Şırnak', 37.52, 42.46], 'bartın': ['Bartın', 41.63, 32.34],
  'ardahan': ['Ardahan', 41.11, 42.70], 'ığdır': ['Iğdır', 39.92, 44.04], 'iğdır': ['Iğdır', 39.92, 44.04],
  'yalova': ['Yalova', 40.65, 29.27], 'karabük': ['Karabük', 41.20, 32.62], 'kilis': ['Kilis', 36.72, 37.12],
  'osmaniye': ['Osmaniye', 37.07, 36.25], 'düzce': ['Düzce', 40.84, 31.16],
  // Sık kullanılan ilçe ve şehir adları
  'izmit': ['İzmit', 40.77, 29.92], 'gebze': ['Gebze', 40.80, 29.43], 'adapazarı': ['Adapazarı', 40.78, 30.40],
  'antakya': ['Antakya', 36.20, 36.16], 'iskenderun': ['İskenderun', 36.59, 36.17], 'bodrum': ['Bodrum', 37.04, 27.43],
  'alanya': ['Alanya', 36.54, 32.00], 'fethiye': ['Fethiye', 36.62, 29.12], 'marmaris': ['Marmaris', 36.85, 28.27],
  'kuşadası': ['Kuşadası', 37.86, 27.26], 'çeşme': ['Çeşme', 38.32, 26.30], 'kapadokya': ['Kapadokya', 38.64, 34.83],
  'ürgüp': ['Ürgüp', 38.63, 34.91], 'tarsus': ['Tarsus', 36.92, 34.89], 'ereğli': ['Ereğli', 41.28, 31.42],
};

const key = (s) => String(s || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();

// Tablodaki bir yer adı ise { ad, lat, lon } döner, değilse null.
function lookupPlace(name) {
  const k = key(name).replace(/ (ili|merkez)$/, '');
  const p = PROVINCES[k];
  return p ? { ad: p[0], lat: p[1], lon: p[2] } : null;
}

module.exports = { PROVINCES, lookupPlace, key };
