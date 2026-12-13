'use strict';

// Abacus AI (ChatLLM / RouteLLM) anahtarıyla çalışan bulut beyni.
// OpenAI uyumlu uç nokta; tek anahtarla GPT, Claude, Gemini, Grok, Llama… modellerine ulaşır.
// Anahtar: abacus.ai/app/route-llm-apis sayfasından (ChatLLM aboneliğinin kredisini kullanır).

const { createBrain } = require('./groq-brain');

const BASE = (process.env.JARVIS_TEST_ABACUS_URL || 'https://routellm.abacus.ai/v1').replace(/\/+$/, '');
const LIST_URL = process.env.JARVIS_TEST_ABACUS_LIST_URL || 'https://routellm.abacus.ai/api/v0/_listRouteLLMModels';

// Sesli sohbet için: Türkçesi iyi, araç (komut) kullanabilen ve hızlı cevap veren modeller önce.
const PREFERRED = [
  'claude-sonnet-4-5-20250929', 'gpt-4.1', 'gemini-2.5-flash', 'gpt-5.2-chat-latest', 'gpt-5.1-chat-latest',
  'grok-4-1-fast-non-reasoning', 'gpt-4o-2024-11-20', 'claude-haiku-4-5-20251001', 'route-llm', 'gpt-4.1-mini', 'gpt-4o-mini',
];
const STATIC = [...PREFERRED, 'gemini-2.5-pro', 'claude-opus-4-5-20251101', 'gpt-5.2', 'gpt-5', 'llama-3.3-70b-versatile'];
const VISION = /claude|gpt-4\.1|gpt-4o|gpt-5|gemini|grok-4|maverick|vision|route-llm/i;
// Sohbete uygun olmayanlar (kod, görüntü, ses, gömme) ve çok yavaş düşünen modeller listeye alınmaz
const EXCLUDE = /(codex|embed|image|dall|tts|whisper|audio|realtime|moderation|o3-pro|deep-research|coder|code-fast)/i;

// Listede tanımadığımız yeni modeller için kaba sıralama: hızlı + kaliteli olanlar öne
function rank(id) {
  if (/claude-sonnet/.test(id)) return 0;
  if (/gpt-\d(\.\d+)?-chat/.test(id)) return 1;
  if (/gemini-[\d.]+-flash(?!-lite)/.test(id)) return 2;
  if (/gpt-4\.1(?!-nano)/.test(id)) return 3;
  if (/grok-.*fast-non-reasoning/.test(id)) return 4;
  if (/claude-haiku/.test(id)) return 5;
  if (/^(o\d|.*-r1|qwq|.*thinking|.*reasoning)/i.test(id)) return 9; // düşünen modeller sesli sohbette yavaş
  return 6;
}

async function extraList(key) {
  const r = await fetch(LIST_URL, { headers: { Accept: 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) return [];
  return ((await r.json()).result || []).map((m) => String(m.name || '')).filter(Boolean);
}

// Zor sorular (analiz, karşılaştırma, uzun anlatım) için en zeki modeller: biraz daha yavaş ama çok daha derin düşünür
const SMART = [/^claude-opus-4-[5-9]/, /^claude-opus-4/, /^gemini-3(\.\d)?-pro/, /^gpt-5\.[2-9]$/, /^gpt-5\.1$/, /^gemini-2\.5-pro/, /^claude-sonnet-4-5/];
function smartOrder(list) {
  const out = [];
  for (const re of SMART) for (const m of list) if (re.test(m) && !out.includes(m)) out.push(m);
  return out;
}

const brain = createBrain({
  name: 'Abacus',
  base: BASE,
  preferred: PREFERRED,
  vision: VISION,
  exclude: EXCLUDE,
  rank,
  reasoning: null,
  keyHelp: 'abacus.ai/app/route-llm-apis sayfasından anahtarın tamamını kopyalayın.',
  extraList,
  staticList: STATIC,
});
module.exports = { ...brain, smartOrder, SMART };
