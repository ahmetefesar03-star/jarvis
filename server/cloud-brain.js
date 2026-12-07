'use strict';

// Bedava bulut beyni: Google Gemini (aistudio.google.com'dan ücretsiz anahtar, kart gerekmez).
// Önce Google'ın kendi (yerel) API'si kullanılır: her anahtar biçimini kabul eder, Gemini 3 ile tam uyumludur.
// O olmazsa OpenAI uyumlu uç noktası denenir. Günlük ücretsiz sınır dolarsa Jarvis bilgisayardaki beyne geçer.

const BASE = (process.env.JARVIS_TEST_GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
const NATIVE = (process.env.JARVIS_TEST_GEMINI_NATIVE_URL || BASE.replace(/\/openai$/, '')).replace(/\/+$/, '');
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
  if (/API_KEY_INVALID|API key not valid|invalid api key|pass a valid API key|ACCESS_TOKEN_TYPE_UNSUPPORTED/i.test(all)) return { kind: 'key', text: 'Google bu anahtarı kabul etmiyor. aistudio.google.com/apikey sayfasında "Create API key" ile yeni anahtar oluşturup "Copy" ile tamamını kopyalayın.' };
  if (/expired/i.test(all)) return { kind: 'key', text: 'Anahtarın süresi dolmuş. aistudio.google.com/apikey sayfasından yeni anahtar oluşturun.' };
  if (/SERVICE_DISABLED|has not been used|is disabled|Generative Language API/i.test(all)) return { kind: 'key', text: 'Bu anahtarın projesinde Gemini (Generative Language API) kapalı. Anahtarı Google Cloud yerine aistudio.google.com/apikey sayfasından "Create API key" ile oluşturun.' };
  if (/location is not supported|not available in your country|unsupported (country|region)/i.test(all)) return { kind: 'key', text: 'Google, bağlandığınız konumdan Gemini\'ye izin vermiyor. VPN açıksa kapatın (ya da desteklenen bir ülkeye geçin).' };
  if (/API_KEY_HTTP_REFERRER|API_KEY_IP|API_KEY_ANDROID|API_KEY_IOS|API_KEY_SERVICE_BLOCKED|referer restrictions|are blocked/i.test(all)) return { kind: 'key', text: 'Anahtarda kısıtlama var (web sitesi/IP/API). AI Studio\'da kısıtlamasız yeni bir anahtar oluşturun.' };
  if (/billing|FREE_TIER|limit: 0/i.test(all)) return { kind: 'quota', text: 'Bu modelin ücretsiz kullanımı bu hesapta kapalı ya da dolmuş. Biraz sonra yeniden deneyin.' };
  if (status === 401 || status === 403) return { kind: 'key', generic: status === 403, text: `Google anahtarı reddetti (HTTP ${status}): ${msg.slice(0, 160)}` };
  return null;
}

const compatHeaders = (key) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });
const nativeHeaders = (key) => ({ 'x-goog-api-key': key, 'Content-Type': 'application/json' });

let preferred = 'native'; // çalışan yöntem hatırlanır

async function fetchList(url, hdrs) {
  let r;
  try {
    r = await fetch(url, { headers: hdrs, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new CloudError('Google\'a ulaşılamadı. İnternet bağlantısını kontrol edin.', 'net');
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    const ex = explain(r.status, t);
    if (ex) throw new CloudError(ex.text, ex.kind);
    throw new CloudError(`Gemini model listesi alınamadı (HTTP ${r.status}): ${t.slice(0, 160)}`, 'other');
  }
  return r.json();
}

// Anahtarla kullanılabilen modeller; en iyi "flash" modeli önce.
async function listModels(key) {
  let ids;
  try {
    const j = await fetchList(`${NATIVE}/models?pageSize=200`, nativeHeaders(key));
    ids = (j.models || []).filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')).map((m) => m.name);
  } catch (err) {
    if (err.kind === 'net') throw err;
    try {
      const j = await fetchList(`${BASE}/models`, compatHeaders(key));
      ids = (j.data || []).map((m) => m.id);
    } catch { throw err; }
  }
  ids = ids.map((id) => String(id || '').replace(/^models\//, ''))
    .filter((id) => /^gemini-/.test(id) && !/(image|tts|audio|live|embed|vision|thinking-exp|learnlm|robotics|computer)/i.test(id));
  const ver = (id) => { const m = id.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
  const score = (id) => ver(id) * 10 + (/flash/.test(id) && !/lite/.test(id) ? 3 : /pro/.test(id) ? 2 : /lite/.test(id) ? 1 : 0)
    - (/(preview|exp)/.test(id) ? 15 : /latest/.test(id) ? 0.5 : 0); // önizleme modelleri sık sık "yoğun" olur
  return [...new Set(ids)].sort((a, b) => score(b) - score(a));
}

// Ücretsiz kullanıma en uygun sıra: Flash (yeniden eskiye, kararlı olanlar önce) → Flash-Lite → diğerleri → Pro.
// Pro ve adı tanınmayan yeni modellerin ücretsiz sınırı çoğu zaman yok ya da çok düşük.
function rankFree(models) {
  const v = (id) => verOf(id);
  const group = (id) => (/flash/.test(id) && !/lite/.test(id) ? 0 : /flash/.test(id) ? 1 : /pro|ultra/.test(id) ? 3 : 2);
  const unstable = (id) => (/(preview|exp)/.test(id) ? 1 : 0);
  return [...new Set(models)].sort((a, b) => group(a) - group(b) || unstable(a) - unstable(b) || v(b) - v(a) || a.length - b.length);
}

function pickBest(models) {
  return rankFree(models)[0] || DEFAULT_MODEL;
}

// Anthropic araç tanımı → OpenAI biçimi
function toTools(tools) {
  return tools.filter((t) => t.input_schema).map((t) => {
    const params = JSON.parse(JSON.stringify(t.input_schema));
    delete params.additionalProperties; // bazı sağlayıcılar kabul etmiyor
    return { type: 'function', function: { name: t.name, description: t.description, parameters: params } };
  });
}

const verOf = (model) => { const m = model.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };

// Düşünme ayarı: hızlı cevap için en az düşünme. Model reddederse sırayla bir sonraki, en sonda hiç gönderilmez.
function effortsFor(model, api) {
  const v = verOf(model);
  if (api === 'native') {
    if (v >= 3) return [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }, null];
    if (v >= 2.5 && !/pro/.test(model)) return [{ thinkingBudget: 0 }, null];
    if (/pro/.test(model)) return [{ thinkingBudget: 128 }, null];
    return [null];
  }
  if (v >= 3) return ['minimal', 'low', null]; // Gemini 3+: varsayılan "yüksek" düşünme çok yavaş
  if (v >= 2.5 && !/pro/.test(model)) return ['none', null];
  if (/pro/.test(model)) return ['low', null];
  return [null];
}
const effortOk = new Map(); // api:model → kabul edilen düşünme ayarı sırası

// Takılan bağlantıyı bekleme: 30 sn'de cevap başlamazsa ya da akış 30 sn durursa deneme bırakılır.
async function guarded(model, signal, run) {
  const ac = new AbortController();
  let stalled = false;
  let idle;
  const arm = (ms = 30_000) => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; ac.abort(); }, ms); };
  const onAbort = () => ac.abort();
  if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  arm();
  try {
    return await run(ac.signal, arm);
  } catch (err) {
    if (stalled && !(signal && signal.aborted)) throw Object.assign(new CloudError(`Google'ın ${model} modeli cevap vermedi (zaman aşımı).`, 'net'), { timeout: true });
    if (!(err instanceof CloudError) && !(signal && signal.aborted)) throw new CloudError('Google\'a ulaşılamadı. İnternet bağlantısını kontrol edin.', 'net');
    throw err;
  } finally {
    clearTimeout(idle);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// Hata cevabını sınıflandırır. 'effort' dönerse düşünme ayarı değiştirilip yeniden denenir.
async function classify(r, model, hasEffort) {
  const t = await r.text().catch(() => '');
  if (r.status === 400 && hasEffort && /reasoning|thinking|effort|budget|level/i.test(t)) return 'effort';
  const ex = r.status === 429 ? null : explain(r.status, t);
  // Bu modele özel yetki sorunu (anahtar geçerli ama model kapalı): diğer modele geçilsin
  if (ex && ex.kind === 'key' && ex.generic) throw new CloudError(`${model} modeli bu anahtarla kullanılamıyor.`, 'model');
  if (ex && ex.kind === 'key') throw new CloudError(ex.text, 'key');
  if (r.status === 429 || (ex && ex.kind === 'quota')) {
    const zero = /limit: 0\b/.test(t); // bu model hiç ücretsiz değil
    const day = /PerDay|per day|daily/i.test(t);
    throw Object.assign(new CloudError(zero ? `${model} modeli ücretsiz değil.` : `Gemini ücretsiz sınırı doldu (${model}).`, 'quota'), { zero, day });
  }
  if (r.status === 404 || /not found|is not supported for/i.test(t)) throw new CloudError(`Gemini modeli (${model}) bulunamadı.`, 'model');
  if (r.status >= 500) throw new CloudError(`Google'ın ${model} modeli şu an yoğun (HTTP ${r.status}). Biraz sonra yeniden deneyin.`, 'net');
  let msg = t;
  try { const j = JSON.parse(t); msg = (Array.isArray(j) ? j[0].error : j.error).message || t; } catch { /* düz metin */ }
  throw new CloudError(`Gemini hatası (${r.status}): ${String(msg).slice(0, 200)}`, 'other');
}

async function* sseData(body, arm) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    arm();
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch { /* yarım satır */ }
    }
  }
}

// ---------- OpenAI uyumlu uç nokta ----------
async function compatChat({ key, model, messages, tools, signal, onText }) {
  const k = 'compat:' + model;
  const efforts = effortsFor(model, 'compat');
  for (let idx = effortOk.get(k) || 0; ; idx++) {
    const body = { model, messages, stream: true, temperature: 0.8 };
    if (tools && tools.length) body.tools = tools;
    if (efforts[idx] != null) body.reasoning_effort = efforts[idx];
    const out = await guarded(model, signal, async (sig, arm) => {
      const r = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: compatHeaders(key), body: JSON.stringify(body), signal: sig });
      if (!r.ok) {
        if ((await classify(r, model, body.reasoning_effort && idx < efforts.length - 1)) === 'effort') return null;
      }
      let content = '';
      const calls = [];
      arm();
      for await (const j of sseData(r.body, arm)) {
        const d = j.choices && j.choices[0] && j.choices[0].delta;
        if (!d) continue;
        if (d.content) { content += d.content; onText(d.content); }
        for (const tc of d.tool_calls || []) {
          const i = Number.isInteger(tc.index) ? tc.index : calls.length;
          const c = calls[i] || (calls[i] = { id: tc.id || `call_${i}_${Date.now()}`, type: 'function', function: { name: '', arguments: '' } });
          if (tc.id) c.id = tc.id;
          if (tc.extra_content) c.extra_content = tc.extra_content; // Gemini 3 "thought_signature": geri gönderilmesi şart
          if (tc.function && tc.function.name) c.function.name += tc.function.name;
          if (tc.function && tc.function.arguments) c.function.arguments += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
        }
      }
      const tool_calls = calls.filter(Boolean).filter((c) => c.function.name);
      return { role: 'assistant', content, tool_calls: tool_calls.length ? tool_calls : undefined };
    });
    if (out) return out;
    effortOk.set(k, idx + 1);
  }
}

// ---------- Google'ın kendi API'si ----------
const DROP = new Set(['additionalProperties', '$schema', 'default', 'examples', 'title', 'const']);
function cleanSchema(s) {
  if (Array.isArray(s)) return s.map(cleanSchema);
  if (!s || typeof s !== 'object') return s;
  const o = {};
  for (const [k, v] of Object.entries(s)) if (!DROP.has(k)) o[k] = cleanSchema(v);
  return o;
}

function toNative(messages, tools) {
  let systemInstruction;
  const contents = [];
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts); else contents.push({ role, parts });
  };
  for (const m of messages) {
    if (m.role === 'system') { systemInstruction = { parts: [{ text: String(m.content || '') }] }; continue; }
    if (m.role === 'user') {
      const parts = [];
      if (Array.isArray(m.content)) {
        for (const c of m.content) {
          if (c.type === 'text' && c.text) parts.push({ text: c.text });
          else if (c.type === 'image_url') {
            const mm = String(c.image_url && c.image_url.url || '').match(/^data:([^;]+);base64,(.+)$/);
            if (mm) parts.push({ inlineData: { mimeType: mm[1], data: mm[2] } });
          }
        }
      } else if (m.content) parts.push({ text: String(m.content) });
      push('user', parts);
    } else if (m.role === 'assistant') {
      const parts = [];
      if (m.content) parts.push({ text: String(m.content) });
      for (const tc of m.tool_calls || []) {
        let args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch { /* boş */ }
        const sig = tc.extra_content && tc.extra_content.google && tc.extra_content.google.thought_signature;
        // İmzası olmayan eski araç çağrıları için Google'ın belgelediği geçiş değeri
        parts.push({ functionCall: { name: tc.function.name, args }, thoughtSignature: sig || 'skip_thought_signature_validator' });
      }
      push('model', parts);
    } else if (m.role === 'tool') {
      push('user', [{ functionResponse: { name: m.name || 'arac', response: { result: String(m.content || '') } } }]);
    }
  }
  const body = { contents };
  if (systemInstruction) body.systemInstruction = systemInstruction;
  if (tools && tools.length) {
    body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.function.name, description: t.function.description, parameters: cleanSchema(t.function.parameters) })) }];
  }
  return body;
}

async function nativeChat({ key, model, messages, tools, signal, onText }) {
  const k = 'native:' + model;
  const efforts = effortsFor(model, 'native');
  const base = toNative(messages, tools);
  for (let idx = effortOk.get(k) || 0; ; idx++) {
    const body = { ...base, generationConfig: { temperature: 0.8 } };
    if (efforts[idx] != null) body.generationConfig.thinkingConfig = efforts[idx];
    const out = await guarded(model, signal, async (sig, arm) => {
      const r = await fetch(`${NATIVE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { method: 'POST', headers: nativeHeaders(key), body: JSON.stringify(body), signal: sig });
      if (!r.ok) {
        if ((await classify(r, model, efforts[idx] != null && idx < efforts.length - 1)) === 'effort') return null;
      }
      let content = '';
      const calls = [];
      let blocked = '';
      arm();
      for await (const j of sseData(r.body, arm)) {
        if (j.promptFeedback && j.promptFeedback.blockReason) blocked = j.promptFeedback.blockReason;
        const cand = j.candidates && j.candidates[0];
        for (const p of (cand && cand.content && cand.content.parts) || []) {
          if (p.thought) continue; // düşünce özetleri okunmaz
          if (p.text) { content += p.text; onText(p.text); }
          if (p.functionCall) {
            const c = { id: `call_${calls.length}_${Date.now()}`, type: 'function', function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) } };
            if (p.thoughtSignature) c.extra_content = { google: { thought_signature: p.thoughtSignature } };
            calls.push(c);
          }
        }
      }
      if (!content && !calls.length && blocked) throw new CloudError(`Google bu isteği engelledi (${blocked}).`, 'other');
      return { role: 'assistant', content, tool_calls: calls.length ? calls : undefined };
    });
    if (out) return out;
    effortOk.set(k, idx + 1);
  }
}

// Akışlı tek çağrı. Metni onText'e verir; { content, tool_calls } döndürür.
// Bir yöntem anahtar/biçim hatası verirse diğeri denenir; çalışan hatırlanır.
async function chatOnce(opts) {
  const order = preferred === 'native' ? [nativeChat, compatChat] : [compatChat, nativeChat];
  let firstErr;
  for (const fn of order) {
    try {
      const out = await fn(opts);
      preferred = fn === nativeChat ? 'native' : 'compat';
      return out;
    } catch (err) {
      if (!(err instanceof CloudError) || err.kind === 'quota' || err.kind === 'net') throw err;
      if (!firstErr) firstErr = err;
    }
  }
  throw firstErr;
}

module.exports = { rankFree, explain, BASE, NATIVE, DEFAULT_MODEL, FALLBACK_MODELS, CloudError, listModels, pickBest, toTools, toNative, chatOnce };
