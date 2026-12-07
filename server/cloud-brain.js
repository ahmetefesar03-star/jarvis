'use strict';

// Bedava bulut beyni: Google Gemini (aistudio.google.com'dan ücretsiz anahtar, kart gerekmez).
// OpenAI uyumlu uç nokta kullanılır. Günlük ücretsiz sınır dolarsa Jarvis bilgisayardaki beyne geçer.

const BASE = (process.env.JARVIS_TEST_GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
const DEFAULT_MODEL = 'gemini-2.5-flash';
// Biri yoğunsa sırayla denenecek ücretsiz modeller (her birinin ayrı sınırı var)
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite'];

class CloudError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; } // kind: key | quota | model | net | other
}

// Google'ın hata cevabını Türkçe, işe yarar bir açıklamaya çevirir.
function explain(status, t) {
  let msg = '', reason = '';
  try { const j = JSON.parse(t); const e = Array.isArray(j) ? j[0].error : j.error; msg = e.message || ''; reason = JSON.stringify(e.details || '') + ' ' + (e.status || ''); } catch { msg = t; }
  const all = msg + ' ' + reason;
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(all)) return { kind: 'key', text: 'Google bu anahtarı tanımıyor. aistudio.google.com/apikey sayfasında "Copy" ile anahtarın tamamını (AIza ile başlar) kopyalayıp yeniden yapıştırın.' };
  if (/expired/i.test(all)) return { kind: 'key', text: 'Anahtarın süresi dolmuş. aistudio.google.com/apikey sayfasından yeni anahtar oluşturun.' };
  if (/SERVICE_DISABLED|has not been used|is disabled|Generative Language API/i.test(all)) return { kind: 'key', text: 'Bu anahtarın projesinde Gemini (Generative Language API) kapalı. Anahtarı Google Cloud yerine aistudio.google.com/apikey sayfasından "Create API key" ile oluşturun.' };
  if (/location is not supported|not available in your country|unsupported (country|region)/i.test(all)) return { kind: 'key', text: 'Google, bağlandığınız konumdan Gemini\'ye izin vermiyor. VPN açıksa kapatın (ya da desteklenen bir ülkeye geçin).' };
  if (/API_KEY_HTTP_REFERRER|API_KEY_IP|API_KEY_ANDROID|API_KEY_IOS|API_KEY_SERVICE_BLOCKED|referer restrictions|are blocked/i.test(all)) return { kind: 'key', text: 'Anahtarda kısıtlama var (web sitesi/IP/API). AI Studio\'da kısıtlamasız yeni bir anahtar oluşturun.' };
  if (/billing|FREE_TIER|limit: 0/i.test(all)) return { kind: 'quota', text: 'Bu modelin ücretsiz kullanımı bu hesapta kapalı ya da dolmuş. Biraz sonra yeniden deneyin.' };
  if (status === 401 || status === 403) return { kind: 'key', text: `Google anahtarı reddetti (HTTP ${status}): ${msg.slice(0, 160)}` };
  return null;
}

function headers(key) {
  return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

// Anahtarla kullanılabilen modeller; en iyi "flash" modeli önce.
async function listModels(key) {
  let r;
  try {
    r = await fetch(`${BASE}/models`, { headers: headers(key), signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new CloudError('Google\'a ulaşılamadı. İnternet bağlantısını kontrol edin.', 'net');
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    const ex = explain(r.status, t);
    if (ex) throw new CloudError(ex.text, ex.kind);
    throw new CloudError(`Gemini model listesi alınamadı (HTTP ${r.status}): ${t.slice(0, 160)}`, 'other');
  }
  const j = await r.json();
  const ids = (j.data || []).map((m) => String(m.id || '').replace(/^models\//, ''))
    .filter((id) => /^gemini-/.test(id) && !/(image|tts|audio|live|embed|vision|thinking-exp|learnlm|robotics|computer)/i.test(id));
  const ver = (id) => { const m = id.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
  const score = (id) => ver(id) * 10 + (/flash/.test(id) && !/lite/.test(id) ? 3 : /pro/.test(id) ? 2 : /lite/.test(id) ? 1 : 0)
    - (/(preview|exp)/.test(id) ? 15 : /latest/.test(id) ? 0.5 : 0); // önizleme modelleri sık sık "yoğun" olur
  return [...new Set(ids)].sort((a, b) => score(b) - score(a));
}

function pickBest(models) {
  return models.find((m) => /flash/.test(m) && !/lite/.test(m)) || models[0] || DEFAULT_MODEL;
}

// Anthropic araç tanımı → OpenAI biçimi
function toTools(tools) {
  return tools.filter((t) => t.input_schema).map((t) => {
    const params = JSON.parse(JSON.stringify(t.input_schema));
    delete params.additionalProperties; // bazı sağlayıcılar kabul etmiyor
    return { type: 'function', function: { name: t.name, description: t.description, parameters: params } };
  });
}

// Akışlı tek çağrı. Metni onText'e verir; { content, tool_calls } döndürür.
// Düşünme ayarı: hızlı cevap için en az düşünme. Model reddederse sırayla daha yükseği, sonra hiç gönderilmez.
function effortsFor(model) {
  const m = model.match(/gemini-(\d+(?:\.\d+)?)/);
  const v = m ? parseFloat(m[1]) : 0;
  if (v >= 3) return ['minimal', 'low', null]; // Gemini 3+: varsayılan "yüksek" düşünme çok yavaş
  if (v >= 2.5 && !/pro/.test(model)) return ['none', null];
  if (/pro/.test(model)) return ['low', null];
  return [null];
}

const effortOk = new Map(); // model → kabul edilen düşünme ayarı sırası
async function chatOnce({ key, model, messages, tools, signal, onText, effortIdx = effortOk.get(model) || 0 }) {
  const efforts = effortsFor(model);
  const noReason = efforts[effortIdx] == null;
  const body = { model, messages, stream: true, temperature: 0.8 };
  if (tools && tools.length) body.tools = tools;
  // Gemini 2.5: düşünmeyi kısa tut (hızlı cevap)
  if (!noReason) body.reasoning_effort = efforts[effortIdx];
  // Takılan bağlantıyı bekleme: 30 sn'de cevap başlamazsa ya da akış 30 sn durursa bu deneme bırakılır.
  const ac = new AbortController();
  let stalled = false;
  let idle;
  const arm = (ms) => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; ac.abort(); }, ms); };
  const onAbort = () => ac.abort();
  if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const slowErr = () => Object.assign(new CloudError(`Google'ın ${model} modeli cevap vermedi (zaman aşımı).`, 'net'), { timeout: true });
  arm(30_000);
  try {
    return await doChat();
  } catch (err) {
    if (stalled && !(signal && signal.aborted)) throw slowErr();
    throw err;
  } finally {
    clearTimeout(idle);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  async function doChat() {
  let r;
  try {
    r = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: headers(key), body: JSON.stringify(body), signal: ac.signal });
  } catch (err) {
    if (stalled || (signal && signal.aborted)) throw err;
    throw new CloudError('Google\'a ulaşılamadı. İnternet bağlantısını kontrol edin.', 'net');
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    if (r.status === 400 && /reasoning|thinking|effort|budget/i.test(t) && body.reasoning_effort && effortIdx < efforts.length - 1) {
      clearTimeout(idle);
      effortOk.set(model, effortIdx + 1);
      return chatOnce({ key, model, messages, tools, signal, onText, effortIdx: effortIdx + 1 }); // bu düşünme ayarı desteklenmiyor
    }
    const ex = r.status === 429 ? null : explain(r.status, t);
    if (ex && ex.kind === 'key') throw new CloudError(ex.text, 'key');
    if (r.status === 429 || (ex && ex.kind === 'quota')) throw new CloudError(`Gemini ücretsiz sınırı doldu (${model}).`, 'quota');
    if (r.status === 404 || /not found|not supported/i.test(t)) throw new CloudError(`Gemini modeli (${model}) bulunamadı.`, 'model');
    if (r.status >= 500) throw new CloudError(`Google'ın ${model} modeli şu an yoğun (HTTP ${r.status}). Biraz sonra yeniden deneyin.`, 'net');
    throw new CloudError(`Gemini hatası (${r.status}): ${t.slice(0, 160)}`, 'other');
  }
  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  const calls = [];
  arm(30_000);
  for await (const chunk of r.body) {
    arm(30_000);
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      const d = j.choices && j.choices[0] && j.choices[0].delta;
      if (!d) continue;
      if (d.content) { content += d.content; onText(d.content); }
      for (const tc of d.tool_calls || []) {
        const idx = Number.isInteger(tc.index) ? tc.index : calls.length;
        const c = calls[idx] || (calls[idx] = { id: tc.id || `call_${idx}_${Date.now()}`, type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) c.id = tc.id;
        if (tc.extra_content) c.extra_content = tc.extra_content; // Gemini 3 "thought_signature": geri gönderilmesi şart
        if (tc.function && tc.function.name) c.function.name += tc.function.name;
        if (tc.function && tc.function.arguments) c.function.arguments += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
      }
    }
  }
  const tool_calls = calls.filter(Boolean).filter((c) => c.function.name);
  return { role: 'assistant', content, tool_calls: tool_calls.length ? tool_calls : undefined };
  }
}

module.exports = { explain, BASE, DEFAULT_MODEL, FALLBACK_MODELS, CloudError, listModels, pickBest, toTools, chatOnce };
