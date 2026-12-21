// Bu dosya jarvis-platform (packages/core/src/safety) kaynağından üretildi: banka/şifre/kart koruması.
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// ../../../tmp/claude-0/-home-user/f8430541-55d1-5e55-accc-c151b1ad4261/scratchpad/port/safety-entry.ts
var safety_entry_exports = {};
__export(safety_entry_exports, {
  BANK_DOMAINS: () => BANK_DOMAINS,
  canType: () => canType,
  clickRisk: () => clickRisk,
  elementsForModel: () => elementsForModel,
  findSensitiveText: () => findSensitiveText,
  isBankHost: () => isBankHost,
  luhn: () => luhn,
  redact: () => redact,
  tcKimlik: () => tcKimlik,
  visualAllowed: () => visualAllowed
});
module.exports = __toCommonJS(safety_entry_exports);

// packages/core/src/safety.ts
var digits = (s) => s.replace(/\D/g, "");
function luhn(n) {
  if (!/^\d{13,19}$/.test(n)) return false;
  let sum = 0;
  for (let i = 0; i < n.length; i++) {
    let d = Number(n[n.length - 1 - i]);
    if (i % 2) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}
function tcKimlik(n) {
  if (!/^[1-9]\d{10}$/.test(n)) return false;
  const d = n.split("").map(Number);
  const at = (i) => d[i] ?? 0;
  const odd = at(0) + at(2) + at(4) + at(6) + at(8);
  const even = at(1) + at(3) + at(5) + at(7);
  return ((odd * 7 - even) % 10 + 10) % 10 === at(9) && d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === at(10);
}
var IBAN_RE = /\bTR\s?\d{2}(?:[ \-]?\d){22}\b/gi;
var API_KEY = /\b(sk-ant-[\w-]{10,}|sk-[\w-]{20,}|gsk_\w{10,}|AIza[\w-]{20,}|ghp_\w{20,}|github_pat_\w{20,}|eyJ[\w-]{20,}\.[\w-]+\.[\w-]+)/;
var LABELLED = /(şifre|sifre|parola|password|passwd)\s*[:：]\s*\S+|\b(cvv2?|cvc)\s*[:：]?\s*\d{3,4}\b|\bpin\s*[:：]\s*\d{4,6}\b/i;
function findSensitiveText(text) {
  const kinds = /* @__PURE__ */ new Set();
  let t = String(text || "");
  for (const m of t.matchAll(IBAN_RE)) if (/^TR\d{24}$/i.test(m[0].replace(/[\s-]/g, ""))) kinds.add("IBAN");
  t = t.replace(IBAN_RE, " ");
  for (const m of t.matchAll(/(?:\d[ \-.]?){13,19}/g)) if (luhn(digits(m[0]))) kinds.add("kart numaras\u0131");
  for (const m of t.matchAll(/\b[1-9]\d{10}\b/g)) if (tcKimlik(m[0])) kinds.add("TC kimlik no");
  if (API_KEY.test(t)) kinds.add("anahtar");
  const lab = LABELLED.exec(t);
  if (lab) kinds.add(/cvv|cvc/i.test(lab[0]) ? "CVV" : "\u015Fifre");
  return [...kinds];
}
var BANK_DOMAINS = [
  "ziraatbank.com.tr",
  "isbank.com.tr",
  "garantibbva.com.tr",
  "garanti.com.tr",
  "akbank.com.tr",
  "teb.com",
  "qnbfinansbank.com.tr",
  "denizbank.com.tr",
  "akbank.com",
  "yapikredi.com.tr",
  "halkbank.com.tr",
  "vakifbank.com.tr",
  "qnb.com.tr",
  "qnbfinansbank.com",
  "denizbank.com",
  "teb.com.tr",
  "ingbank.com.tr",
  "enpara.com",
  "kuveytturk.com.tr",
  "albaraka.com.tr",
  "sekerbank.com.tr",
  "odeabank.com.tr",
  "fibabanka.com.tr",
  "hsbc.com.tr",
  "burgan.com.tr",
  "icbc.com.tr",
  "anadolubank.com.tr",
  "vakifkatilim.com.tr",
  "ziraatkatilim.com.tr",
  "emlakkatilim.com.tr",
  "turkiyefinans.com.tr",
  "alternatifbank.com.tr",
  "papara.com",
  "ininal.com",
  "paypal.com",
  "wise.com",
  "revolut.com",
  "iyzico.com",
  "param.com.tr",
  "tosla.com",
  "colendi.com",
  "midas.app",
  "binance.com",
  "btcturk.com",
  "paribu.com"
];
var PAYMENT_PATH = /\/(odeme|ödeme|checkout|payment|pay|kart-bilgi|card|3d-?secure|3ds|threeds)(\/|$|\?)/i;
var SENSITIVE_TITLE = /(internet şubesi|internet subesi|internet bankacılığı|internet banking|online banking|mobil şube|ödeme|odeme|checkout|kart bilgi|card details|3d secure|güvenli ödeme|şifre|parola|password|giriş yap.*banka)/i;
function hostOf(url) {
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}
function isBankHost(url) {
  const h = hostOf(url);
  if (!h) return false;
  if (BANK_DOMAINS.some((d) => h === d || h.endsWith("." + d))) return true;
  return h.split(".").slice(0, -1).some((label) => /(bank|banka|bankasi|katilim)$/.test(label));
}
function canType(focus, text) {
  if (findSensitiveText(text).length) return { ok: false, reason: "Yaz\u0131lacak metin kart, IBAN, kimlik numaras\u0131 ya da \u015Fifre i\xE7eriyor." };
  if (!focus) return { ok: true };
  if (focus.fieldIsPassword) return { ok: false, reason: "Odaktaki alan bir \u015Fifre kutusu." };
  if (focus.url && isBankHost(focus.url)) return { ok: false, reason: "Banka ya da \xF6deme sitesi a\xE7\u0131k." };
  if (focus.url && PAYMENT_PATH.test(focus.url)) return { ok: false, reason: "\xD6deme sayfas\u0131 a\xE7\u0131k." };
  if (focus.title && SENSITIVE_TITLE.test(focus.title.toLocaleLowerCase("tr-TR"))) return { ok: false, reason: "Pencere ba\u015Fl\u0131\u011F\u0131 banka, \xF6deme ya da \u015Fifre ekran\u0131 g\xF6steriyor." };
  if (focus.screenText) {
    const k = findSensitiveText(focus.screenText);
    if (k.includes("kart numaras\u0131") || k.includes("CVV")) return { ok: false, reason: "Ekranda kart bilgisi g\xF6r\xFCn\xFCyor." };
    if (/\b(cvv|cvc|son kullanma|expiry|kart numarası|card number)\b/i.test(focus.screenText.toLocaleLowerCase("tr-TR"))) return { ok: false, reason: "Ekranda kart bilgisi formu var." };
  }
  return { ok: true };
}
function redact(text) {
  return String(text ?? "").replace(IBAN_RE, "[IBAN]").replace(/(?:\d[ \-.]?){13,19}/g, (m) => luhn(digits(m)) ? "[KART]" : m).replace(/\b[1-9]\d{10}\b/g, (m) => tcKimlik(m) ? "[TC]" : m).replace(new RegExp(API_KEY.source, "g"), "[ANAHTAR]").replace(/((şifre|sifre|parola|password|passwd)\s*[:：]\s*)\S+/gi, "$1[G\u0130ZL\u0130]");
}

// packages/core/src/visual.ts
function visualAllowed(focus) {
  if (!focus) return { ok: false, reason: "\xD6ndeki pencere denetlenemiyor." };
  return canType(focus, "");
}
var RISKY = new RegExp([
  "g\xF6nder",
  "gonder",
  "yolla",
  "payla\u015F",
  "paylas",
  "yay\u0131nla",
  "yayinla",
  "tweetle",
  "sil",
  "kald\u0131r",
  "kaldir",
  "temizle",
  "bo\u015Falt",
  "sat\u0131n",
  "satin",
  "\xF6de",
  "odeme",
  "sipari\u015F",
  "siparis",
  "sepete",
  "abone",
  "ba\u011F\u0131\u015F",
  "onayla",
  "kabul",
  "kaydet",
  "y\xFCkle",
  "yukle",
  "kur",
  "y\xFCkselt",
  "g\xFCncelle",
  "\xE7\u0131k\u0131\u015F",
  "oturumu kapat",
  "hesab\u0131",
  "\u015Fifre",
  "parola",
  "ayarlar",
  "izin ver",
  "send",
  "submit",
  "post",
  "share",
  "publish",
  "delete",
  "remove",
  "trash",
  "buy",
  "purchase",
  "pay",
  "order",
  "checkout",
  "subscribe",
  "donate",
  "confirm",
  "accept",
  "agree",
  "save",
  "upload",
  "install",
  "update",
  "sign out",
  "log out",
  "logout",
  "allow",
  "password"
].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
function clickRisk(el) {
  if (!el || !el.name.trim()) return "onay";
  return RISKY.test(el.name.toLocaleLowerCase("tr-TR")) ? "onay" : "guvenli";
}
var KEYS_SAFE = ["tab", "shift+tab", "esc", "up", "down", "left", "right", "pageup", "pagedown", "home", "end", "ctrl+a", "ctrl+c", "ctrl+f", "ctrl+l", "ctrl+t", "alt+left", "alt+right", "f5"];
var KEYS_CONFIRM = ["enter", "space", "backspace", "delete", "ctrl+v", "ctrl+z", "ctrl+w", "ctrl+s"];
var KEYS_ALL = [...KEYS_SAFE, ...KEYS_CONFIRM];
function elementsForModel(els, scale, max = 80) {
  return els.slice(0, max).map((e, i) => {
    const cx = Math.round((e.x + e.w / 2) * scale), cy = Math.round((e.y + e.h / 2) * scale);
    return `${i + 1}. [${e.type}] "${e.name.slice(0, 60)}" @(${cx},${cy})`;
  }).join("\n");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BANK_DOMAINS,
  canType,
  clickRisk,
  elementsForModel,
  findSensitiveText,
  isBankHost,
  luhn,
  redact,
  tcKimlik,
  visualAllowed
});
