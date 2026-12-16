'use strict';

// Ayar deposu. API anahtarları Windows'un şifrelemesiyle (Electron safeStorage / DPAPI) saklanır.

const fs = require('fs');
const path = require('path');

const SECRETS = new Set(['claudeKey', 'xiKey', 'phoneKey', 'cloudKey', 'groqKey', 'abacusKey']);

const DEFAULTS = {
  model: 'claude-opus-5-5',
  effort: 'low',
  web: true,
  confirmAlways: false,
  fullAccess: false,       // tam yetki: kullanıcının istediği her şey onaysız (internet/ekran içeriğinden gelen komutlar hariç)
  videoInApp: true,        // YouTube videoları Jarvis'in içindeki kutuda oynar
  xiVoiceId: 'tILIOdKERNNbBHVEXk7I', // kullanıcının seçtiği ElevenLabs sesi
  xiVoiceName: 'Jarvis sesi',
  xiModel: 'eleven_flash_v2_5',
  homeCity: 'İstanbul',
  sttModel: 'scribe_v1',
  sttEngine: 'auto',       // auto: ekran kartı varsa yerel (sınırsız) önce · local: hep yerel · cloud: hiç yerel
  brain: 'bulut',          // bulut: bedava Gemini (yoksa bilgisayardaki model) · yerel · karma · claude
  localModel: 'qwen3:8b',
  freeVoice: 'tr-TR-AhmetNeural', // ücretsiz ses (Edge sinir ağı)
  ttsEngine: 'auto',       // auto: ElevenLabs varsa o, yoksa ücretsiz · free: hep ücretsiz · piper: bilgisayardaki ses
  piperVoice: 'tr_TR-fahrettin-medium',
  speechRate: 1.15,
  intelligence: 'auto',    // auto: zor sorularda en zeki model · max: hep en zeki · fast: hep hızlı        // konuşma hızı (1 = normal)
  abacusModel: '',         // boşsa en uygun Abacus modeli kendiliğinden seçilir
  groqModel: '',           // boşsa en iyi Groq modeli kendiliğinden seçilir
  cloudModel: '',          // boşsa en iyi Gemini Flash modeli kendiliğinden seçilir
  phone: false,            // telefondan bağlanma (aynı Wi-Fi)
  phoneRemote: false,      // evin dışından da (Cloudflare hızlı tüneli)
};

function createStore(file, safeStorage) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* ilk çalıştırma */ }

  const canEncrypt = () => Boolean(safeStorage && safeStorage.isEncryptionAvailable());
  const encode = (v) => (canEncrypt()
    ? 'enc:' + safeStorage.encryptString(v).toString('base64')
    : 'raw:' + Buffer.from(v, 'utf8').toString('base64'));
  const decode = (v) => {
    try {
      if (typeof v !== 'string' || !v) return '';
      if (v.startsWith('enc:')) return canEncrypt() ? safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')) : '';
      if (v.startsWith('raw:')) return Buffer.from(v.slice(4), 'base64').toString('utf8');
    } catch { /* başka bilgisayardan kopyalanmış ayar çözülemez */ }
    return '';
  };

  return {
    get(key) {
      if (SECRETS.has(key)) return decode(data[key]);
      return key in data ? data[key] : DEFAULTS[key];
    },
    set(values) {
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined) continue;
        if (SECRETS.has(k)) data[k] = v ? encode(String(v).trim()) : '';
        else data[k] = v;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    },
  };
}

module.exports = { createStore, DEFAULTS };
