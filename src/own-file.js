'use strict';
// Style sheets and fonts of the app itself. The window may not read files, but the pictures it makes of
// covers and notebook pages (three/raster.js) need these written into them.
const fsp = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.join(__dirname, 'renderer');
const NAME = /^(?:[\w-]+\/)*[\w.-]+\.(?:css|woff2)$/;

/** name: 'styles.css' or 'fonts/caveat.woff2', below src/renderer. A font comes as a data URL. */
async function ownFile(name) {
  if (typeof name !== 'string' || !NAME.test(name)) throw Object.assign(new Error('Not a file of the app.'), { code: 'bad_request' });
  const file = path.join(ROOT, name);
  return name.endsWith('.css') ? fsp.readFile(file, 'utf8') : 'data:font/woff2;base64,' + await fsp.readFile(file, 'base64');
}

module.exports = { ownFile };
