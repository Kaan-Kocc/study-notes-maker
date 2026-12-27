// End-to-end walk through reading a PDF in the real app window. Needs no AI model.
// Usage: xvfb-run -a node test/ui-reader.js <outdir>
// It opens the first screen, adds PDFs, reads, marks, searches, makes notes from pages, follows links back into the PDF,
// switches to 3D and back, meets a broken PDF, deletes an open document and starts the app again.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { _electron: electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const OUT = process.argv[2] || '/tmp/ui-reader-shots';
const PDFS = process.env.TEST_PDFS || '/home/user/testpdfs';
const pdf = (name) => path.join(PDFS, name + '.pdf');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-reader-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ uiLang: 'en', language: 'auto' }));

let passed = 0;
let app;
let page;
const errors = [];
function check(cond, msg) {
  if (!cond) throw new Error('CHECK FAILED: ' + msg);
  passed += 1;
  console.log('  ok -', msg);
}
const part = (name) => console.log(name);
const shot = (name) => page.screenshot({ path: path.join(OUT, name + '.png'), timeout: 120000 });

async function start() {
  // a model that is never there: reading must work without it
  const catalog = JSON.stringify({ none: { id: 'none', file: 'none.gguf', url: 'http://127.0.0.1:9/none', bytes: 3e9, sha256: 'x', minRamGB: 1, speed: { promptTps: 150, genTps: 15 } } });
  const env = { ...process.env, STUDYNOTES_USER_DATA: userData, STUDYNOTES_TEST_CATALOG: catalog };
  const args = ['--no-sandbox', '--enable-unsafe-swiftshader']; // 3D has to work on computers without a graphics chip, too
  app = await electron.launch(process.env.APP_EXEC
    ? { executablePath: process.env.APP_EXEC, args, env }
    : { executablePath: require('electron'), args: [path.join(__dirname, '..'), ...args], env });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && !/GL Driver Message/.test(m.text()))) errors.push(m.text()); });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820));
  await page.waitForSelector('#main > *');
  await sleep(300);
}

// ---------- what can be seen ----------
const opened = () => page.waitForSelector('.rd-view.ready', { timeout: 60000 });
const pageNow = () => page.evaluate(() => parseInt(document.querySelector('.rd-field').value, 10));
// The field shows one page ("12") or the two that are open ("12–13").
const shows = (n) => page.evaluate((x) => document.querySelector('.rd-field').value.split('–').map(Number).includes(x), n);
const waitPage = (n) => page.waitForFunction((x) => document.querySelector('.rd-field').value.split('–').map(Number).includes(x), n, { timeout: 15000 });
const kind = () => page.evaluate(() => (document.querySelector('.rd-book') ? '3d' : 'flat'));
const tab = () => page.evaluate(() => S.tab);
const docId = () => page.evaluate(() => S.currentId);
const saved = (id) => JSON.parse(fs.readFileSync(path.join(userData, 'library', id, 'reading.json'), 'utf8'));
const clickTab = (n) => page.click(`.tabs .tab >> nth=${n}`);

/** Files dropped on the window, as from the file manager. */
async function drop(files) {
  await page.evaluate(() => { document.body.append(Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'testFiles', hidden: true })); });
  await page.setInputFiles('#testFiles', files);
  await page.evaluate(() => {
    const input = document.querySelector('#testFiles');
    const data = new DataTransfer();
    for (const f of input.files) data.items.add(f);
    for (const type of ['dragenter', 'dragover', 'drop']) document.querySelector('#main').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    input.remove();
  });
}
/** What the file window answers from now on. */
const willPick = (files) => app.evaluate(({ dialog }, list) => { dialog.showOpenDialog = async () => ({ canceled: !list.length, filePaths: list }); }, files);

/** Notes and a corrected test for a document, as the AI would have written them. */
function writeNotes(id) {
  const dir = path.join(userData, 'library', id);
  const at = Date.now();
  const sections = [[1, 6], [7, 14], [15, 30]].map(([from, to]) => ({
    from, to, mode: 'text', status: 'done', error: '', markdown: `## Pages ${from} to ${to}\n- **Osmosis**: water moves towards more solute\n- **ATP**: energy for the cell${from === 1 ? '\n\n<b>Tip</b> about tags' : ''}`,
  }));
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify({
    createdAt: at, status: 'done', error: '', timing: { started: at, seconds: 0 }, settings: { from: 1, to: 30, detail: 'standard', language: 'auto', lang: 'English', model: 'none' },
    sections, overview: { status: 'done', error: '', markdown: 'A short overview.' },
  }));
}

// ---------- the walk ----------
async function firstScreen() {
  part('First screen');
  check(await page.locator('.way').count() === 2, 'two ways to begin: read, or let the AI write notes');
  const [a, b] = await page.locator('.way .btn').evaluateAll((all) => all.map((el) => [el.textContent.trim(), el.offsetHeight]));
  check(a[0].includes('Add PDF') && b[0].includes('3') && a[1] === b[1], `both have a button of the same size: "${a[0]}", "${b[0]}"`);
  await shot('01-first-screen');
}

async function adding() {
  part('Adding a PDF');
  await drop([pdf('notapdf')]);
  await page.waitForSelector('.toast.bad');
  check(!(await docId()), 'a file that is no PDF is refused with a message');
  await drop([pdf('small_textbook')]);
  await opened();
  check(await tab() === 'read' && await pageNow() === 1, 'a dropped PDF opens as a book at page 1, without any AI');
  check(await page.locator('.toast.good').count() > 0, 'a message says that it was added');
  check(await page.locator('.read-head .tab').count() === 3 && (await page.locator('.read-head .tab').first().textContent()).includes('Read'), 'three tabs, Read is the first');
  await shot('02-read');
  return docId();
}

async function leafing() {
  part('Turning pages');
  await page.keyboard.press('ArrowRight');
  await waitPage(2);
  check(true, 'the arrow key turns the page');
  await page.keyboard.press('End');
  await waitPage(30);
  await page.keyboard.press('Home');
  await waitPage(1);
  check(true, 'End and Home go to the last and the first page');
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');
  await waitPage(12);
  check(true, 'typing a number goes to that page');
}

async function marking(id) {
  part('Bookmarks and marks');
  await page.keyboard.press('b');
  const box = await page.locator('.rd-sheet').last().boundingBox();
  await page.keyboard.press('h');
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.18);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.22, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await sleep(1300);
  const state = saved(id);
  check(state.bookmarks.includes(12), 'the bookmark is on the disk');
  check(state.marks.length === 1 && state.marks[0].text.length > 5, `the marked text is on the disk: "${state.marks[0].text.slice(0, 40).replace(/\s+/g, ' ')}…"`);
  await shot('03-marked');
}

async function searching() {
  part('Search');
  await page.keyboard.press('Control+f');
  await page.keyboard.type('membrane');
  await page.waitForFunction(() => /\d/.test(document.querySelector('.rd-count')?.textContent || ''), null, { timeout: 20000 });
  check(true, 'finds words in the PDF: ' + (await page.textContent('.rd-count')).trim());
  // the app is drawn again all the time while the AI works: the book must not notice
  const same = await page.evaluate(() => {
    const el = document.querySelector('.rd-view');
    const focus = document.activeElement;
    for (let i = 0; i < 5; i++) render();
    return el === document.querySelector('.rd-view') && focus === document.activeElement && focus.matches('.rd-query');
  });
  check(same, 'drawing the app again leaves the open book and the cursor alone');
  await shot('04-search');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
}

async function tabs() {
  part('Tabs');
  await page.keyboard.type('9');
  await page.keyboard.press('Enter');
  await waitPage(9);
  await clickTab(1);
  await page.waitForSelector('.range input');
  check(await page.locator('.rd-view').count() === 0, 'the Notebook tab shows the form for new notes, the book is closed');
  await clickTab(0);
  await opened();
  check(await shows(9), 'back in the Read tab the book is open at the same page');
}

async function notesFromPages() {
  part('Notes from pages');
  await page.keyboard.press('n');
  const rows = page.locator('.rd-note-row');
  await rows.first().waitFor();
  const pages = (await rows.first().locator('.rd-pn').textContent()).split('–').map(Number);
  await shot('05-make-notes');
  await rows.first().click();
  await page.waitForSelector('.range input');
  const range = await page.locator('.range input').evaluateAll((all) => all.map((i) => Number(i.value)));
  check(range[0] === pages[0] && range[1] === pages.at(-1), `the form has the pages of the reader: ${range.join(' to ')}`);
}

async function links(id) {
  part('Links back into the PDF');
  writeNotes(id);
  await page.click('#libBtn');
  await page.waitForSelector('#shelf .book-card');
  await page.click('#shelf .book-card >> nth=0');
  await page.waitForSelector('#nbBook');
  check(await tab() === 'notes', 'a document with notes opens with the tab used last');
  for (let i = 0; i < 8 && !(await page.locator('#nbBook .nb-src').count()); i++) { await page.keyboard.press('ArrowRight'); await sleep(900); } // past the cover and the contents
  await page.locator('.nb-src').first().focus();
  const from = await page.locator('.nb-src').first().evaluate((a) => Number(a.dataset.pdf));
  await page.keyboard.press('Enter');
  await opened();
  await waitPage(from);
  check(await tab() === 'read', `the page tag in the notes opens the book at page ${from}`);
  await page.evaluate(() => readPage(21));
  await waitPage(21);
  check(true, 'a link to another page turns the open book to it');
}

async function fullWindow() {
  part('Full window');
  await page.keyboard.press('f');
  await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth === 0);
  check(await page.evaluate(() => document.querySelector('#main').offsetWidth === window.innerWidth), 'the reader takes the whole window');
  await shot('06-full-window');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth > 0);
  check(true, 'Esc brings the side bar back');
}

async function in3d(id) {
  part('3D');
  const before = await pageNow();
  await page.click('.rd-3d');
  await page.waitForSelector('.rd-book', { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.rd-3d').getAttribute('aria-checked') === 'true', null, { timeout: 30000 });
  check(await pageNow() === before, 'the switch shows the same page as a 3D book');
  await sleep(1500);
  await shot('07-book-3d');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction((n) => parseInt(document.querySelector('.rd-field').value, 10) > n, before);
  check(true, 'pages turn in 3D');
  await page.click('.read-head .link');
  await page.waitForSelector('.shelf3d > button', { timeout: 60000 });
  await sleep(2500);
  check(await page.locator('.shelf3d > button').count() === 2, 'the library is a 3D bookcase with a button for every book');
  await shot('08-shelf-3d');
  await page.click(`.shelf3d > button[data-id="${id}"]`);
  await opened();
  await page.waitForSelector('.rd-book', { timeout: 60000 });
  check(await kind() === '3d' && await tab() === 'read', 'a book taken from the shelf opens on the desk');
  await page.click('.read-head .link');
  await page.waitForFunction(() => document.querySelector('#layer3d')?.style.zIndex === '5', null, { timeout: 60000, polling: 20 });
  await page.evaluate((x) => document.querySelector(`.shelf3d > button[data-id="${x}"]`).click(), id);
  await opened();
  check(await docId() === id, 'a click while a book still flies back to the shelf counts, too');
  await page.waitForSelector('.rd-book', { timeout: 60000 });
  const now = await pageNow();
  await page.click('.rd-3d');
  await page.waitForFunction(() => !document.querySelector('.rd-book') && document.querySelector('.rd-sheet'), null, { timeout: 30000 });
  check(await pageNow() === now && saved(id).marks.length === 1, 'switched off, page and marks are still there');
}

async function notebook3d(id) {
  part('The notebook in 3D');
  await page.evaluate((x) => openDoc(x, { tab: 'notes' }), id);
  await page.waitForSelector('#nbBook');
  const blocks = await page.evaluate(() => nbBlocks(S.doc.notes).map((el) => el.textContent));
  check(blocks.includes('<b>Tip</b> about tags'), 'HTML that the AI wrote is shown as text, not lost');
  await page.click('.nb-toolbar .switch-3d');
  await opened();
  check(await kind() === '3d' && await tab() === 'notes', 'the switch turns the notebook into a 3D book');
  check(await page.locator('.rd-pen').count() === 0 && await page.locator('.rd-save').isVisible(), 'no markers in it, but a menu to save and copy');
  await page.keyboard.press('End');
  await sleep(1500);
  const last = await page.evaluate(() => [parseInt(document.querySelector('.rd-field').value, 10), document.querySelector('.rd-total').textContent]);
  check(last[0] > 1, `pages turn: ${last.join(' ')}`);
  await shot('11-notebook-3d');
  await page.keyboard.press('Control+f');
  await page.keyboard.type('osmosis');
  await page.waitForFunction(() => /\d/.test(document.querySelector('.rd-count')?.textContent || ''), null, { timeout: 20000 });
  check(true, 'the notes can be searched');
  await page.keyboard.press('Escape');
  await page.click('.rd-3d');
  await page.waitForSelector('#nbBook .nb-page');
  check(await page.locator('.rd-book').count() === 0, 'switched off, the flat notebook is back');
  await clickTab(0);
  await opened();
}

async function several() {
  part('Several PDFs');
  await willPick([pdf('turkish'), pdf('slides'), pdf('scanned')]);
  await page.click('#addBtn');
  await page.waitForFunction(() => S.docs.length === 4 && !S.adding.length, null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#shelf .book-card').length === 5);
  check(!(await docId()), 'several PDFs are added one after the other and the library is shown');
  await shot('09-library');
}

async function broken() {
  part('A PDF that does not open');
  const id = await page.evaluate(() => S.docs.find((d) => d.name === 'slides').id);
  fs.writeFileSync(path.join(userData, 'library', id, 'source.pdf'), 'this is no PDF');
  await page.evaluate((x) => openDoc(x), id);
  await page.waitForSelector('.read-fail');
  check(await page.locator('.read-fail .btn').count() === 2, 'a friendly page with a way out: ' + (await page.textContent('.read-fail p')).trim());
  await shot('10-broken');
  fs.rmSync(path.join(userData, 'library', id, 'source.pdf'));
  await clickTab(1);
  await clickTab(0);
  await page.waitForSelector('.read-fail');
  check(true, 'a missing file, too: ' + (await page.textContent('.read-fail p')).trim());
  errors.length = 0; // both were reported in the console, on purpose
}

async function removing() {
  part('Removing');
  const id = await page.evaluate(() => S.docs.find((d) => d.name === 'turkish').id);
  await page.evaluate((x) => openDoc(x), id);
  await opened();
  await page.click('.read-actions .icon-btn >> nth=1');
  await page.click('.modal .btn.primary');
  await page.waitForFunction((x) => !S.currentId && !S.docs.some((d) => d.id === x), id);
  await sleep(1200); // a late save must not bring the folder back
  check(!fs.existsSync(path.join(userData, 'library', id)), 'a document that is open can be deleted, nothing stays behind');
}

async function again(id) {
  part('Start again');
  await page.evaluate((x) => openDoc(x, { tab: 'read' }), id);
  await opened();
  await page.keyboard.press('f');
  await page.keyboard.type('17');
  await page.keyboard.press('Enter');
  await waitPage(17);
  await app.close(); // at once: the page was not saved yet
  await start();
  await page.evaluate((x) => openDoc(x), id);
  await opened();
  check(await shows(17), 'the page is the one that was open when the app was closed');
  check(await page.evaluate(() => document.querySelector('#sidebar').offsetWidth === 0), 'the full window is remembered');
  check(saved(id).marks.length === 1 && saved(id).bookmarks.includes(12), 'marks and bookmarks are still there');
  await page.keyboard.press('Escape');
}

(async () => {
  await start();
  await firstScreen();
  const id = await adding();
  await leafing();
  await marking(id);
  await searching();
  await tabs();
  await notesFromPages();
  await links(id);
  await fullWindow();
  await in3d(id);
  await notebook3d(id);
  await several();
  await broken();
  await removing();
  await again(id);
  check(errors.length === 0, 'no errors in the console' + (errors.length ? ':\n' + errors.join('\n') : ''));
  await app.close();
  console.log(`\nAll ${passed} checks passed. Pictures: ${OUT}`);
})().catch(async (e) => {
  console.error('\nFAILED after ' + passed + ' checks:', e.message);
  if (errors.length) console.error('In the console:\n' + errors.join('\n'));
  if (page) await shot('failed').catch(() => {});
  if (app) await app.close().catch(() => {});
  process.exitCode = 1;
}).finally(() => fs.rmSync(userData, { recursive: true, force: true }));
