// Copies the two pdf.js files the window needs into src/renderer/vendor/pdfjs.
// Character tables, standard fonts and picture decoders are not copied: they already ship in
// node_modules/pdfjs-dist, and src/pdf-source.js hands them to the window one at a time when a page needs them.
const fs = require('node:fs');
const path = require('node:path');

const FILES = ['build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'LICENSE'];

function vendorPdfjs({ root = path.join(__dirname, '..') } = {}) {
  const from = path.join(root, 'node_modules', 'pdfjs-dist');
  const to = path.join(root, 'src', 'renderer', 'vendor', 'pdfjs');
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  let bytes = 0;
  for (const file of FILES) {
    const target = path.join(to, path.basename(file));
    fs.copyFileSync(path.join(from, file), target);
    bytes += fs.statSync(target).size;
  }
  return bytes;
}

module.exports = { vendorPdfjs };

if (require.main === module) console.log(`pdf.js copied, ${(vendorPdfjs() / 1e6).toFixed(2)} MB`);
