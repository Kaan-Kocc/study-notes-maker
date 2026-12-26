// Copies the browser libraries the window needs into src/renderer/vendor.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'src', 'renderer', 'vendor');
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, 'node_modules', 'marked', 'lib', 'marked.umd.js'), path.join(out, 'marked.umd.js'));
fs.copyFileSync(path.join(root, 'node_modules', 'dompurify', 'dist', 'purify.min.js'), path.join(out, 'purify.min.js'));
// KaTeX draws math formulas (offline, with its own fonts)
const kx = path.join(root, 'node_modules', 'katex', 'dist');
const kout = path.join(out, 'katex');
fs.rmSync(kout, { recursive: true, force: true });
fs.mkdirSync(path.join(kout, 'fonts'), { recursive: true });
fs.copyFileSync(path.join(kx, 'katex.min.js'), path.join(kout, 'katex.min.js'));
fs.copyFileSync(path.join(root, 'node_modules', 'katex', 'LICENSE'), path.join(kout, 'LICENSE'));
// keep only the woff2 fonts: every Electron version reads them, and they are the smallest
const css = fs.readFileSync(path.join(kx, 'katex.min.css'), 'utf8')
  .replace(/src:url\(([^)]+\.woff2)\) format\("woff2"\)(,url\([^)]+\) format\("[^"]+"\))*/g, 'src:url($1) format("woff2")');
fs.writeFileSync(path.join(kout, 'katex.min.css'), css);
for (const f of fs.readdirSync(path.join(kx, 'fonts'))) {
  if (f.endsWith('.woff2')) fs.copyFileSync(path.join(kx, 'fonts', f), path.join(kout, 'fonts', f));
}
// pdf.js reads and draws the PDFs
require('./vendor-pdfjs').vendorPdfjs({ root });
// three.js draws the 3D view: the whole library packed into one small file
const tout = path.join(out, 'three');
fs.mkdirSync(tout, { recursive: true });
require('esbuild').buildSync({
  stdin: { contents: "export * from 'three';", resolveDir: root, loader: 'js' },
  bundle: true, minify: true, format: 'esm', target: 'chrome150', legalComments: 'none',
  banner: { js: '/* three.js, MIT licence, see LICENSE in this folder. https://threejs.org */' },
  outfile: path.join(tout, 'three.min.js'),
});
fs.copyFileSync(path.join(root, 'node_modules', 'three', 'LICENSE'), path.join(tout, 'LICENSE'));
console.log('vendor files copied');
