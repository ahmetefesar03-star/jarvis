'use strict';

// node --test test/  — ekran kontrolü ve banka/şifre güvenlik kuralı
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const safety = require('../server/safety');
const visual = require('../server/visual');
const { runTool, toolDefinitions } = require('../server/tools');

const ctx = () => ({ emit() {}, signal: new AbortController().signal, confirm: async () => true, evidence: { text: '' }, markWeb() {} });

test('yeni araçlar tanımlı', () => {
  const names = toolDefinitions().map((t) => t.name);
  for (const n of ['ekrana_bak', 'tikla', 'kaydir', 'keyboard']) assert.ok(names.includes(n), n);
});

test('banka, ödeme ve şifre ekranında yazma yok', () => {
  assert.equal(safety.canType({ url: 'https://www.isbank.com.tr/giris' }, 'merhaba').ok, false);
  assert.equal(safety.canType({ url: 'online.ziraatbank.com.tr' }, 'x').ok, false);
  assert.equal(safety.canType({ url: 'shop.com/odeme/adim2' }, 'x').ok, false);
  assert.equal(safety.canType({ fieldIsPassword: true }, 'x').ok, false);
  assert.equal(safety.canType({ title: 'Garanti BBVA İnternet Şubesi - Chrome' }, 'x').ok, false);
  assert.equal(safety.canType({ url: 'google.com' }, '4111 1111 1111 1111').ok, false);
  assert.equal(safety.canType({ url: 'google.com' }, 'TR33 0006 1005 1978 6457 8413 26').ok, false);
  assert.equal(safety.canType({ url: 'google.com' }, 'şifre: abc123').ok, false);
  assert.equal(safety.canType({ url: 'google.com', title: 'Google' }, 'hava durumu').ok, true);
  assert.equal(safety.visualAllowed(null).ok, false);
  assert.equal(safety.visualAllowed({ url: 'youtube.com', title: 'YouTube' }).ok, true);
});

test('riskli tıklamalar onaya gider', () => {
  assert.equal(safety.clickRisk({ name: 'Gönder' }), 'onay');
  assert.equal(safety.clickRisk({ name: 'Satın al' }), 'onay');
  assert.equal(safety.clickRisk({ name: 'Delete' }), 'onay');
  assert.equal(safety.clickRisk({ name: '' }), 'onay');
  assert.equal(safety.clickRisk({ name: 'Ara' }), 'guvenli');
});

test('öğe listesi: sıralama, birincil ekran, tür adları', () => {
  const els = visual.toElements([
    { name: 'B', type: 'Button', x: 300, y: 100, w: 50, h: 20 },
    { name: 'A', type: 'Hyperlink', x: 10, y: 102, w: 50, h: 20 },
    { name: 'dışarıda', type: 'Button', x: 5000, y: 10, w: 50, h: 20 },
    { name: 'küçük', type: 'Button', x: 1, y: 1, w: 2, h: 2 },
  ], 1920, 1080);
  assert.deepEqual(els.map((e) => e.name), ['A', 'B']);
  assert.equal(els[0].type, 'bağlantı');
  assert.match(safety.elementsForModel(els, 0.5), /1\. \[bağlantı\] "A" @\(18,56\)/);
});

test('hassas alan karartma', () => {
  const w = 10, h = 10, bmp = Buffer.alloc(w * h * 4, 200);
  visual.blackout(bmp, w, h, [[4, 4, 1, 1]]);
  assert.equal(bmp[(5 * w + 5) * 4], 0);
  assert.equal(bmp[(1 * w + 1) * 4], 0); // 3 piksel pay
  assert.equal(bmp[0], 200);
  assert.equal(bmp[(9 * w + 9) * 4], 200);
});

test('numarasız tıklama önce ekrana bakmayı ister', () => {
  assert.match(visual.resolveTarget({ no: 3 }).error, /ekrana_bak/);
  assert.match(visual.resolveTarget({}).error, /no/);
});

test('keyboard aracı banka sayfasında yazmayı reddeder', async () => {
  const f = path.join(os.tmpdir(), `jarvis-focus-${process.pid}.json`);
  fs.writeFileSync(f, JSON.stringify({ app: 'chrome', title: 'Akbank', url: 'https://www.akbank.com/tr-tr/sayfalar/default.aspx' }));
  process.env.JARVIS_TEST_FOCUS = f;
  try {
    const r = await runTool('keyboard', { yazi: 'merhaba' }, ctx());
    assert.match(r.error, /Güvenlik kuralı/);
    const r2 = await runTool('keyboard', { kisayol: 'ctrl+v' }, ctx());
    assert.match(r2.error, /Güvenlik kuralı/);
    fs.writeFileSync(f, JSON.stringify({ app: 'notepad', title: 'Not Defteri' }));
    const r3 = await runTool('keyboard', { yazi: 'kart 4111 1111 1111 1111' }, ctx());
    assert.match(r3.error, /Güvenlik kuralı/);
    const r4 = await runTool('keyboard', { yazi: 'merhaba' }, ctx());
    assert.doesNotMatch(String(r4.error || ''), /Güvenlik/); // güvenli: kural engellemez
  } finally { delete process.env.JARVIS_TEST_FOCUS; fs.rmSync(f, { force: true }); }
});

test('Windows dışında ekran araçları dürüstçe hata verir', { skip: process.platform === 'win32' }, async () => {
  for (const n of ['ekrana_bak', 'tikla', 'kaydir']) {
    const r = await runTool(n, { yon: 'asagi', no: 1 }, ctx());
    assert.match(r.error, /Windows/);
  }
});
