'use strict';

// Bedava ve sınırsız beyin: kullanıcının bilgisayarında çalışan Ollama (http://127.0.0.1:11434).
// Hesap, anahtar ya da kredi gerekmez. Claude'un araçlarının aynısını kullanır.

const OLLAMA = (process.env.JARVIS_TEST_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');

// Araç çağırabilen ve Türkçe konuşabilen modeller (kullanıcının ekran kartına göre seçilir).
const LOCAL_MODELS = [
  { id: 'qwen3:8b', ad: 'Qwen3 8B: önerilen (5 GB)' },
  { id: 'qwen2.5:7b', ad: 'Qwen2.5 7B: hızlı (4,7 GB)' },
  { id: 'qwen3:4b', ad: 'Qwen3 4B: zayıf bilgisayar için (2,6 GB)' },
  { id: 'llama3.1:8b', ad: 'Llama 3.1 8B (4,9 GB)' },
];
const VISION_MODEL = 'qwen2.5vl:7b'; // kamera ve ekran görüntüleri için

async function ollamaFetch(p, body, signal, timeoutMs = 4000) {
  const ac = new AbortController();
  const t = body ? null : setTimeout(() => ac.abort(), timeoutMs);
  const onAbort = () => ac.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetch(OLLAMA + p, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal }
      : { signal: ac.signal });
  } finally {
    if (t) clearTimeout(t);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// Ollama kurulu ve açık mı, hangi modeller inmiş?
async function status() {
  try {
    const [v, tags] = await Promise.all([ollamaFetch('/api/version'), ollamaFetch('/api/tags')]);
    if (!v.ok || !tags.ok) return { running: false };
    const version = (await v.json()).version || '';
    const models = ((await tags.json()).models || []).map((m) => m.name);
    return { running: true, version, models };
  } catch {
    return { running: false };
  }
}

const has = (models, id) => models.some((m) => m === id || m === id + ':latest' || (id.endsWith(':latest') && m === id.slice(0, -7)));

// Model indirme; ilerleme onProgress({yuzde, durum}) ile bildirilir.
async function pull(model, onProgress, signal) {
  const r = await ollamaFetch('/api/pull', { model, stream: true }, signal);
  if (!r.ok) throw new Error(`Ollama indirme hatası (${r.status})`);
  for await (const obj of ndjson(r.body)) {
    if (obj.error) throw new Error(obj.error);
    const yuzde = obj.total ? Math.round((obj.completed || 0) / obj.total * 100) : null;
    onProgress({ durum: obj.status || '', yuzde });
  }
}

async function* ndjson(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { yield JSON.parse(line); } catch { /* yarım satır */ } }
    }
  }
  if (buf.trim()) { try { yield JSON.parse(buf); } catch { /* yok say */ } }
}

// Anthropic araç tanımı → Ollama (OpenAI biçimi)
function toOllamaTools(tools) {
  return tools.filter((t) => t.input_schema).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

// <think>…</think> bölümlerini akıştan ayıklar (bazı modeller düşüncesini yazıya döker).
function thinkFilter(out) {
  let inThink = false;
  let pend = '';
  return {
    push(s) {
      pend += s;
      for (;;) {
        if (inThink) {
          const j = pend.indexOf('</think>');
          if (j < 0) { pend = pend.slice(-8); return; }
          pend = pend.slice(j + 8);
          inThink = false;
        } else {
          const j = pend.indexOf('<think>');
          if (j >= 0) { out(pend.slice(0, j)); pend = pend.slice(j + 7); inThink = true; continue; }
          const keep = pend.lastIndexOf('<');
          if (keep >= 0 && pend.length - keep < 8) { out(pend.slice(0, keep)); pend = pend.slice(keep); } else { out(pend); pend = ''; }
          return;
        }
      }
    },
    flush() { if (!inThink && pend) out(pend); pend = ''; },
  };
}

class LocalError extends Error {}

// Tek bir model çağrısı (akışlı). Metin parçalarını onText'e verir, son mesajı döndürür.
async function chatOnce({ model, messages, tools, signal, onText }) {
  const body = { model, messages, stream: true, options: { num_ctx: 8192, temperature: 0.6 }, keep_alive: '30m' };
  if (tools && tools.length) body.tools = tools;
  if (/^qwen3/.test(model)) body.think = false; // düşünmeden, hızlı cevap
  let r;
  try {
    r = await ollamaFetch('/api/chat', body, signal);
  } catch (err) {
    if (signal && signal.aborted) throw err;
    throw new LocalError('Bilgisayardaki yapay zekâya (Ollama) ulaşılamadı. Ollama kurulu ve açık mı? AYARLAR → Beyin bölümüne bakın.');
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    if (r.status === 404 || /not found/i.test(t)) throw new LocalError(`"${model}" modeli bilgisayarda yok. AYARLAR → Beyin → "Modeli indir" düğmesine basın.`);
    if (/does not support tools/i.test(t)) throw new LocalError(`"${model}" modeli araç kullanamıyor; AYARLAR'dan Qwen3 seçin.`);
    if (/think/i.test(t) && body.think !== undefined) {
      delete body.think; // eski Ollama sürümü
      r = await ollamaFetch('/api/chat', body, signal);
      if (!r.ok) throw new LocalError(`Ollama hatası (${r.status}). Ollama'yı güncelleyin.`);
    } else throw new LocalError(`Ollama hatası (${r.status}): ${t.slice(0, 120)}`);
  }
  const filter = thinkFilter(onText);
  let content = '';
  const toolCalls = [];
  for await (const obj of ndjson(r.body)) {
    if (obj.error) throw new LocalError('Ollama: ' + obj.error);
    const m = obj.message || {};
    if (m.content) { content += m.content; filter.push(m.content); }
    if (Array.isArray(m.tool_calls)) toolCalls.push(...m.tool_calls);
  }
  filter.flush();
  return { role: 'assistant', content: content.replace(/<think>[\s\S]*?<\/think>/g, '').trim(), tool_calls: toolCalls.length ? toolCalls : undefined };
}

module.exports = { OLLAMA, LOCAL_MODELS, VISION_MODEL, status, has, pull, ndjson, toOllamaTools, chatOnce, LocalError };
