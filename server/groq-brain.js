'use strict';

// Çok hızlı bedava bulut beyni: Groq (console.groq.com, ücretsiz anahtar, kart gerekmez).
// OpenAI uyumlu uç nokta. Bir modelin sınırı dolarsa diğerine geçilir; hepsi doluysa Gemini ya da bilgisayardaki beyin.

// Aynı kod OpenAI uyumlu başka servisler için de kullanılır (ör. Abacus AI): bkz. createBrain.
const BASE = (process.env.JARVIS_TEST_GROQ_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');

// Türkçesi iyi, araç kullanabilen modeller (iyiden hızlıya). Listede olmayanlar atlanır.
const PREFERRED = [
  'moonshotai/kimi-k2-instruct-0905', 'moonshotai/kimi-k2-instruct', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile',
  'qwen/qwen3-32b', 'meta-llama/llama-4-maverick-17b-128e-instruct', 'openai/gpt-oss-20b',
  'meta-llama/llama-4-scout-17b-16e-instruct', 'llama-3.1-8b-instant',
];
const VISION = /llama-4|vision|scout|maverick/i;

class GroqError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; } // key | quota | model | net | other
}

const hdr = (key) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });

// name: kullanıcıya görünen ad; extraList: /models yoksa denenecek ek liste fonksiyonu
function createBrain({ name, base, preferred, vision, exclude, rank, reasoning, keyHelp, extraList, staticList }) {
  const E = (msg, kind) => new GroqError(msg, kind);

  async function listModels(key) {
    let r;
    try {
      r = await fetch(`${base}/models`, { headers: hdr(key), signal: AbortSignal.timeout(12_000) });
    } catch {
      throw E(`${name}'a ulaşılamadı. İnternet bağlantısını kontrol edin.`, 'net');
    }
    if (r.status === 401 || r.status === 403) throw E(`${name} anahtarı geçersiz. ${keyHelp}`, 'key');
    let ids = [];
    if (r.ok) ids = ((await r.json().catch(() => ({}))).data || []).filter((m) => m.active !== false).map((m) => String(m.id));
    if (!ids.length && extraList) ids = await extraList(key).catch(() => []);
    if (!ids.length && staticList) ids = staticList.slice();
    if (!ids.length) throw E(`${name} model listesi alınamadı (HTTP ${r.status}).`, 'other');
    const usable = ids.filter((id) => !exclude.test(id));
    const pref = preferred.filter((id) => usable.includes(id));
    const rest = usable.filter((id) => !pref.includes(id));
    if (rank) rest.sort((a, b) => rank(a) - rank(b));
    return [...pref, ...rest];
  }

  // Bu servisler bilinmeyen alanları ve (görüntü modeli değilse) görüntüleri kabul etmez.
  function clean(messages, canSee) {
    return messages.map((m) => {
      const o = { role: m.role, content: m.content };
      if (Array.isArray(m.content) && !canSee) o.content = m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') + '\n(Görüntü eklendi ama bu model göremiyor.)';
      if (m.tool_calls) o.tool_calls = m.tool_calls.map((t) => ({ id: t.id, type: 'function', function: { name: t.function.name, arguments: t.function.arguments || '{}' } }));
      if (m.role === 'tool') { o.tool_call_id = m.tool_call_id; if (m.name) o.name = m.name; }
      if (o.content == null) o.content = '';
      return o;
    });
  }

  async function chatOnce({ key, model, messages, tools, signal, onText, noReason = false, idleMs = 25_000 }) {
    const canSee = vision.test(model);
    const body = { model, messages: clean(messages, canSee), stream: true, temperature: 0.7 };
    if (tools && tools.length) body.tools = tools;
    const re = noReason || !reasoning ? null : reasoning(model);
    if (re) body.reasoning_effort = re;
    const ac = new AbortController();
    let stalled = false;
    let idle;
    const arm = (ms = idleMs) => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; ac.abort(); }, ms); };
    const onAbort = () => ac.abort();
    if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    arm();
    try {
      let r;
      try {
        r = await fetch(`${base}/chat/completions`, { method: 'POST', headers: hdr(key), body: JSON.stringify(body), signal: ac.signal });
      } catch (err) {
        if (stalled || (signal && signal.aborted)) throw err;
        throw E(`${name}'a ulaşılamadı.`, 'net');
      }
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        if (r.status === 400 && re && /reasoning/i.test(t)) { clearTimeout(idle); return chatOnce({ key, model, messages, tools, signal, onText, noReason: true }); }
        if (r.status === 401 || r.status === 403) {
          if (/credit|quota|limit|insufficient|balance|subscription/i.test(t)) throw E(`${name} kredisi ya da aboneliği yetmiyor (${model}).`, 'quota');
          throw E(`${name} anahtarı geçersiz. AYARLAR → Beyin bölümünden yeniden girin.`, 'key');
        }
        if (r.status === 402 || /insufficient|credit|balance/i.test(t)) throw E(`${name} kredisi ya da aboneliği yetmiyor (${model}).`, 'quota');
        if (r.status === 429 || r.status === 413) throw E(`${name} sınırı doldu (${model}).`, 'quota');
        if (r.status === 404 || /model_not_found|decommissioned|does not exist|not supported|invalid model|unknown model/i.test(t)) throw E(`${name} modeli (${model}) yok.`, 'model');
        if (r.status >= 500) throw E(`${name} şu an yoğun (HTTP ${r.status}).`, 'net');
        if (/tool_use_failed|Failed to call a function/i.test(t)) throw E(`${name} (${model}) komutu çağıramadı.`, 'model');
        let msg = t;
        try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || j.message || t; } catch { /* düz metin */ }
        throw E(`${name} hatası (${r.status}): ${String(msg).slice(0, 200)}`, 'model');
      }
      const dec = new TextDecoder();
      let buf = '';
      let content = '';
      const calls = [];
      arm();
      for await (const chunk of r.body) {
        arm();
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
          if (j.error) throw E(`${name}: ${j.error.message || j.error || 'hata'}`, 'model');
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          if (!d) continue;
          if (d.content) { content += d.content; onText(d.content); }
          for (const tc of d.tool_calls || []) {
            const k = Number.isInteger(tc.index) ? tc.index : calls.length;
            const c = calls[k] || (calls[k] = { id: tc.id || `call_${k}_${Date.now()}`, type: 'function', function: { name: '', arguments: '' } });
            if (tc.id) c.id = tc.id;
            if (tc.function && tc.function.name) c.function.name += tc.function.name;
            if (tc.function && tc.function.arguments) c.function.arguments += tc.function.arguments;
          }
        }
      }
      const tool_calls = calls.filter(Boolean).filter((c) => c.function.name);
      return { role: 'assistant', content, tool_calls: tool_calls.length ? tool_calls : undefined };
    } catch (err) {
      if (stalled && !(signal && signal.aborted)) throw Object.assign(E(`${name} (${model}) cevap vermedi.`, 'net'), { timeout: true });
      throw err;
    } finally {
      clearTimeout(idle);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  return { BASE: base, PREFERRED: preferred, VISION: vision, GroqError, listModels, chatOnce };
}

function reasoningFor(model) {
  if (/gpt-oss/.test(model)) return 'low';
  if (/qwen3/.test(model)) return 'none';
  return null;
}

const groq = createBrain({
  name: 'Groq',
  base: BASE,
  preferred: PREFERRED,
  vision: VISION,
  exclude: /(whisper|tts|guard|playai|orpheus|distil|compound|safeguard|prompt-guard|allam)/i,
  reasoning: reasoningFor,
  keyHelp: 'console.groq.com/keys sayfasından yeni anahtar oluşturup tamamını kopyalayın (gsk_ ile başlar).',
});

module.exports = { ...groq, createBrain };
