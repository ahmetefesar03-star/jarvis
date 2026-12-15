// Sunucudaki /api/chat ile konuşur. Cevap NDJSON olay akışı olarak gelir.
// Konuşma geçmişi sunucuda tutulur; tarayıcı yalnızca yeni cümleyi gönderir.

export class ChatError extends Error {}

async function postJson(url, body, signal) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

export async function askClaude(text, onEvent, signal, images = [], auto = false, cam = false, win = false) {
  let res;
  try {
    res = await postJson('/api/chat', images.length ? { text, images, auto, cam, win } : { text }, signal);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ChatError('Sunucuya ulaşılamadı. Jarvis penceresinin açık olduğundan emin olun.');
  }

  if (!res.ok) {
    let msg = `Sunucu hatası (${res.status}).`;
    try { msg = (await res.json()).message || msg; } catch { /* yok say */ }
    throw new ChatError(msg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const flushLines = () => {
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try { onEvent(JSON.parse(line)); } catch (err) { console.warn('Olay işlenemedi:', err); }
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    flushLines();
  }
  buf += decoder.decode() + '\n';
  flushLines();
}

export async function sendConfirm(id, ok) {
  try { await postJson('/api/confirm', { id, ok }); } catch { /* yok say */ }
}

export async function resetChat() {
  try { await postJson('/api/reset', {}); } catch { /* yok say */ }
}
