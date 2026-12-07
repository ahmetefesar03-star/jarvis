'use strict';

// Ücretsiz seslendirme (anahtar ve hesap gerekmez).
//  1) Microsoft Edge'in "Sesli Oku" sinir ağı sesleri (tr-TR-AhmetNeural / EmelNeural): doğal ve kaliteli.
//  2) O olmazsa Google Çeviri sesi.
// İkisi de resmî olmayan uç noktalardır; çalışmazsa Jarvis bilgisayarın kendi sesiyle okur.

const crypto = require('crypto');

const TRUSTED = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM = '140.0.3485.14';
const EDGE_WSS = process.env.JARVIS_TEST_EDGE_TTS_URL || 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const GOOGLE_TTS = process.env.JARVIS_TEST_GOOGLE_TTS_URL || 'https://translate.google.com/translate_tts';

const VOICES = [
  { id: 'tr-TR-AhmetNeural', ad: 'Ahmet (erkek, doğal)' },
  { id: 'tr-TR-EmelNeural', ad: 'Emel (kadın, doğal)' },
];

// Microsoft'un istediği zaman damgalı anahtar (5 dakikada bir değişir)
function secMsGec() {
  let ticks = Math.floor(Date.now() / 1000) + 11644473600;
  ticks -= ticks % 300;
  const win = BigInt(ticks) * 10000000n;
  return crypto.createHash('sha256').update(`${win}${TRUSTED}`, 'ascii').digest('hex').toUpperCase();
}

const xmlEsc = (s) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const stamp = () => new Date().toString(); // Edge'in kendi biçimi

function edgeTts(text, { voice = VOICES[0].id, rate = '+5%', pitch = '-2Hz', timeoutMs = 12_000 } = {}) {
  const WebSocket = require('ws');
  return new Promise((resolve, reject) => {
    const conn = crypto.randomUUID().replace(/-/g, '');
    const url = `${EDGE_WSS}?TrustedClientToken=${TRUSTED}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=1-${CHROMIUM}&ConnectionId=${conn}`;
    const major = CHROMIUM.split('.')[0];
    const ws = new WebSocket(url, {
      headers: {
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36 Edg/${major}.0.0.0`,
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const chunks = [];
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* yok say */ }
      if (err) reject(err);
      else if (!chunks.length) reject(new Error('Edge sesi boş geldi'));
      else resolve(Buffer.concat(chunks));
    };
    const timer = setTimeout(() => finish(new Error('Edge sesi zaman aşımı')), timeoutMs);
    ws.on('open', () => {
      ws.send(`X-Timestamp:${stamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`
        + '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='tr-TR'><voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${xmlEsc(text)}</prosody></voice></speak>`;
      ws.send(`X-RequestId:${conn}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 2) return;
        const hl = buf.readUInt16BE(0);
        const head = buf.subarray(2, 2 + hl).toString();
        if (/Path:audio/.test(head)) chunks.push(buf.subarray(2 + hl));
      } else if (/Path:turn\.end/.test(String(data))) finish();
    });
    ws.on('unexpected-response', (req, res) => finish(new Error(`Edge sesi reddedildi (HTTP ${res.statusCode})`)));
    ws.on('error', (err) => finish(err));
    ws.on('close', () => finish(chunks.length ? null : new Error('Edge bağlantısı kapandı')));
  });
}

// Google Çeviri sesi: en fazla ~180 karakterlik parçalar, MP3'ler art arda eklenir.
async function googleTts(text, { timeoutMs = 10_000 } = {}) {
  const parts = [];
  let rest = text;
  while (rest.length) {
    if (rest.length <= 180) { parts.push(rest); break; }
    let cut = Math.max(rest.lastIndexOf('. ', 180), rest.lastIndexOf(', ', 180), rest.lastIndexOf(' ', 180));
    if (cut < 40) cut = 180;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  const out = [];
  for (const p of parts) {
    const u = `${GOOGLE_TTS}?ie=UTF-8&tl=tr&client=tw-ob&q=${encodeURIComponent(p)}`;
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://translate.google.com/' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`Google sesi hatası (${r.status})`);
    out.push(Buffer.from(await r.arrayBuffer()));
  }
  return Buffer.concat(out);
}

let edgeDownUntil = 0;
// Önce Edge, olmazsa Google. { audio, engine } döndürür.
async function speak(text, opts = {}) {
  let firstErr;
  if (Date.now() > edgeDownUntil) {
    try { return { audio: await edgeTts(text, opts), engine: 'edge' }; } catch (err) {
      firstErr = err;
      edgeDownUntil = Date.now() + 60_000; // bir dakika Google'la devam
      console.error('Ücretsiz ses (Edge) başarısız:', err.message);
    }
  }
  try { return { audio: await googleTts(text), engine: 'google' }; } catch (err) {
    console.error('Ücretsiz ses (Google) başarısız:', err.message);
    throw firstErr || err;
  }
}

module.exports = { VOICES, speak, edgeTts, googleTts, secMsGec };
