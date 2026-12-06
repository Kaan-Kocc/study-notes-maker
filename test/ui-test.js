// End-to-end test of the real app window, driven by Playwright, with a real (tiny) local AI model
// that the app downloads from a local web server, just like the real one.
// Usage: xvfb-run node test/ui-test.js <outdir>
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { _electron: electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const OUT = process.argv[2] || '/tmp/ui-shots';
const PDFS = process.env.TEST_PDFS || '/home/user/testpdfs';
const MODEL = process.env.TINY_MODEL || '/home/user/qwen3-0.6b-q4km.gguf';
const MODEL_SHA = 'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a';
fs.mkdirSync(OUT, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(cond, msg) { if (!cond) throw new Error('CHECK FAILED: ' + msg); console.log('  ok -', msg); }

function serveModel() {
  const size = fs.statSync(MODEL).size;
  const server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    const start = m ? parseInt(m[1], 10) : 0;
    res.writeHead(start ? 206 : 200, { 'content-length': size - start, 'content-type': 'application/octet-stream' });
    fs.createReadStream(MODEL, { start }).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, size, url: `http://127.0.0.1:${server.address().port}/tiny.gguf` })));
}

(async () => {
  const srv = await serveModel();
  const catalog = JSON.stringify({ tiny: { id: 'tiny', file: 'tiny.gguf', url: srv.url, bytes: srv.size, sha256: MODEL_SHA, minRamGB: 1, speed: { promptTps: 150, genTps: 15 } } });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ui-'));
  const env = { ...process.env, STUDYNOTES_USER_DATA: userData, STUDYNOTES_TEST_CATALOG: catalog };
  const launchOpts = process.env.APP_EXEC
    ? { executablePath: process.env.APP_EXEC, args: ['--no-sandbox'], env }
    : { executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env };
  const errors = [];
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  };

  const app = await electron.launch(launchOpts);
  const page = await app.firstWindow();
  watch(page);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.waitForSelector('.hero');
  await sleep(300);
  await shot(page, '01-welcome');
  check(await page.isVisible('text=Study Notes Maker’a hoş geldiniz'), 'welcome screen in Turkish on first start');
  check((await page.textContent('#aiStatus')).includes('Yapay zeka kurulmadı'), 'sidebar says the AI is not installed');
  check((await page.textContent('#addBtn')).includes('PDF ekle'), 'sidebar in Turkish');

  // Download the AI
  await page.click('button:has-text("Yapay zekayı indir")');
  await page.waitForSelector('[data-dl] .progress');
  await shot(page, '02-downloading');
  await page.waitForSelector('#aiStatus:has-text("Yapay zeka hazır")', { timeout: 180000 });
  check(fs.existsSync(path.join(userData, 'models', 'tiny.gguf')), 'model downloaded into the app folder');
  check(await page.isVisible('text=İlk PDF’inizi ekleyin'), 'empty library screen after the download');
  await shot(page, '03-ai-ready');

  // Add a big PDF: time estimate in Turkish
  await page.evaluate((p) => addFiles([p]), path.join(PDFS, 'big_textbook.pdf'));
  await page.waitForSelector('h1.title');
  await page.waitForSelector('.estimate b');
  const est = await page.textContent('.estimate');
  check(/Tahmini süre: .*(dakika|saat)/.test(est), 'time estimate shown: ' + est.trim().slice(0, 120));
  await shot(page, '04-notes-form-big');

  // Turkish PDF: make notes
  await page.evaluate((p) => addFiles([p]), path.join(PDFS, 'turkish.pdf'));
  await page.waitForSelector('h1.title:has-text("turkish")');
  await page.click('.choice:has-text("Kısa")');
  await sleep(400);
  await page.click('button:has-text("Ders notlarını oluştur")');
  await page.waitForSelector('#notesStatus.banner.info');
  await sleep(1500);
  await shot(page, '05-notes-working');
  await page.waitForSelector('.toolbar >> text=PDF olarak kaydet', { timeout: 300000 });
  await sleep(300);
  await shot(page, '06-notes-done');
  const nb = await page.evaluate(() => ({ kinds: NB.view.pages.map((p) => p.kind), text: NB.view.pages.filter((p) => p.kind === 'content').map((p) => p.nodes.map((n) => n.textContent).join(' ')).join(' ') }));
  check(nb.kinds[0] === 'cover' && nb.kinds.includes('content'), `notebook built: ${nb.kinds.join(',')}`);
  check(/[çğışöü]/i.test(nb.text), 'notes are in Turkish');
  check((await page.textContent('.nb-cover .nb-label-t')).includes('turkish'), 'cover shows the course name');
  await page.keyboard.press('ArrowRight');
  await sleep(900);
  check(!(await page.isVisible('.nb-book .nb-slot .nb-cover')), 'arrow key opens the notebook');
  await shot(page, '06b-notebook-open');
  await page.keyboard.press('ArrowLeft');
  await sleep(900);
  check(await page.isVisible('.nb-slot .nb-cover'), 'arrow back shows the cover again');
  const bb = await (await page.$('#nbBook')).boundingBox();
  await page.mouse.move(bb.x + bb.width * 0.85, bb.y + bb.height / 2); await page.mouse.down();
  await page.mouse.move(bb.x + bb.width * 0.2, bb.y + bb.height / 2, { steps: 6 }); await page.mouse.up();
  await sleep(900);
  check(!(await page.isVisible('.nb-slot .nb-cover')), 'dragging turns the page');
  await page.click('#themeBtn');
  await sleep(300);
  check((await page.getAttribute('html', 'data-theme')) === 'dark', 'dark mode switches on');
  await shot(page, '06c-dark');
  await page.click('#themeBtn');
  check((await page.textContent('#notesStatus')).includes('bilgisayarınızda hazırlandı'), 'status line in Turkish');

  // Export notes PDF and text (save dialog stubbed)
  const notesPdf = path.join(OUT, 'notes-export.pdf');
  await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, notesPdf);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
  await page.click('text=PDF olarak kaydet');
  await page.waitForSelector('.toast.good', { timeout: 30000 });
  check(fs.existsSync(notesPdf) && fs.readFileSync(notesPdf).slice(0, 5).toString() === '%PDF-', 'notes saved as a real PDF');
  const mdFile = path.join(OUT, 'notes-export.md');
  await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, mdFile);
  await page.click('text=Metin olarak kaydet');
  await sleep(800);
  check(fs.existsSync(mdFile) && fs.readFileSync(mdFile, 'utf8').includes('## '), 'notes saved as text');
  await page.click('text=Tümünü kopyala');
  await sleep(300);
  const clip = await app.evaluate(async ({ clipboard }) => clipboard.readText());
  check(clip.includes('## '), 'copy puts the notes on the clipboard');

  // Practice test
  await page.click('.doc-item >> text=big_textbook');
  await page.click('.tab:has-text("Deneme testi")');
  await page.waitForSelector('text=Deneme testi hazırla');
  await page.selectOption('.card select >> nth=0', '5');
  await page.fill('.card input[type=number] >> nth=0', '40');
  await page.press('.card input[type=number] >> nth=0', 'Tab');
  await page.fill('.card input[type=number] >> nth=1', '60');
  await page.press('.card input[type=number] >> nth=1', 'Tab');
  await sleep(400);
  await shot(page, '07-test-form');
  await page.click('button:has-text("Testi oluştur")');
  await page.waitForSelector('.banner.info:has-text("Sorular yazılıyor"), .banner.info:has-text("hazırlanıyor")');
  await shot(page, '07b-test-working');
  await page.waitForSelector('.q', { timeout: 400000 });
  await shot(page, '08-test-open');
  const qCount = await page.$$eval('.q', (els) => els.length);
  check(qCount >= 2 && qCount <= 5, `test opened with ${qCount} questions`);
  const qs = await page.$$('.q');
  for (const q of qs) {
    const opt = await q.$('.opt');
    if (opt) await opt.click(); else await (await q.$('textarea')).fill('cevap');
  }
  await page.click('button:has-text("Cevaplarımı kontrol et")');
  await page.waitForSelector('.score-big');
  await sleep(300);
  await shot(page, '09-test-checked');
  check(/\d+ \/ \d+/.test(await page.textContent('.score-big')), 'score shown: ' + (await page.textContent('.score-big')));
  await page.click('text=Tüm testler');
  await page.waitForSelector('.score-pill');
  await shot(page, '10-test-list');

  // Settings: switch the app to English and back
  await page.click('#settingsBtn');
  await page.waitForSelector('.modal');
  await shot(page, '11-settings');
  check((await page.textContent('.modal')).includes('İndirildi'), 'settings show the downloaded model');
  await page.selectOption('.modal select >> nth=0', 'en');
  await page.click('.modal button.primary:has-text("Kaydet")');
  await page.waitForSelector('.modal', { state: 'detached' });
  check((await page.textContent('#addBtn')).includes('Add PDF') && (await page.isVisible('.tab:has-text("Practice test")')), 'app switched to English');
  await shot(page, '12-english');
  await page.click('#settingsBtn');
  await page.selectOption('.modal select >> nth=0', 'tr');
  await page.click('.modal button.primary:has-text("Save")');
  await page.waitForSelector('.modal', { state: 'detached' });
  check((await page.textContent('#addBtn')).includes('PDF ekle'), 'app switched back to Turkish');

  // Scanned PDF and broken file
  await page.evaluate((p) => addFiles([p]), path.join(PDFS, 'scanned.pdf'));
  await page.waitForSelector('h1.title:has-text("scanned")');
  await page.waitForSelector('.estimate:has-text("taranmış")');
  check(await page.isDisabled('button:has-text("Ders notlarını oluştur")'), 'scanned PDF explained and the button is disabled');
  await shot(page, '13-scanned');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
  await page.evaluate((p) => addFiles([p]), path.join(PDFS, 'notapdf.pdf'));
  await page.waitForSelector('.toast.bad:has-text("eklenemedi")');
  check((await page.textContent('.toast.bad:has-text("eklenemedi")')).includes('PDF olarak okunamadı'), 'broken file gives a clear Turkish message');

  // Stop in the middle of making notes
  await page.click('.doc-item >> text=big_textbook');
  await page.click('.tab:has-text("Defter")');
  await page.fill('.card input[type=number] >> nth=1', '30');
  await page.press('.card input[type=number] >> nth=1', 'Tab');
  await sleep(300);
  await page.click('button:has-text("Ders notlarını oluştur")');
  await page.waitForSelector('#nbLive:not(.hidden)', { timeout: 60000 });
  await sleep(1500);
  await page.click('#notesStatus button:has-text("Durdur")');
  await page.waitForSelector('#notesStatus.banner.warn', { timeout: 30000 });
  check((await page.textContent('#notesStatus')).includes('Devam et'), 'stopping offers “Devam et”');
  await shot(page, '14-stopped');

  // Restart: everything is still there
  await app.close();
  const app2 = await electron.launch(launchOpts);
  const page2 = await app2.firstWindow();
  watch(page2);
  await page2.setViewportSize({ width: 1280, height: 860 });
  await page2.waitForSelector('.shelf .book-card');
  check((await page2.$$('.shelf .book-card:not(.add-card)')).length === 3, 'library shelf shows the notebooks');
  await page2.fill('#searchInput', 'turk');
  await sleep(300);
  check((await page2.$$('.shelf .book-card')).length === 1, 'search finds the notebook');
  await page2.fill('#searchInput', '');
  await sleep(200);
  const docs = await page2.$$eval('.doc-item .t', (els) => els.map((e) => e.textContent));
  check(docs.length === 3, 'documents remembered after restart: ' + docs.join(', '));
  check((await page2.textContent('#aiStatus')).includes('Yapay zeka hazır'), 'AI still installed after restart');
  await page2.click('.doc-item >> text=turkish');
  await page2.waitForSelector('.toolbar >> text=PDF olarak kaydet');
  await shot(page2, '15-after-restart');

  // Remove a document
  await page2.click('button:has-text("Kaldır")');
  await page2.click('.modal button.primary');
  await page2.waitForSelector('.modal', { state: 'detached' });
  await sleep(300);
  check((await page2.$$('.doc-item')).length === 2, 'document removed');

  const realErrors = errors.filter((e) => !/Autofill|DevTools/.test(e));
  check(realErrors.length === 0, 'no errors in the window: ' + realErrors.join(' | '));
  await app2.close();
  srv.server.close();
  console.log('UI TEST PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
