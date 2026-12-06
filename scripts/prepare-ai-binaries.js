// Puts the Microsoft C++ runtime next to the Windows AI binaries, so the app works on PCs
// without the "Visual C++ Redistributable" installed. Run before `npm run dist:win`.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const src = path.join(root, 'build', 'win-runtime');
for (const pkg of ['win-x64', 'win-x64-vulkan']) {
  const dir = path.join(root, 'node_modules', '@node-llama-cpp', pkg, 'bins', pkg);
  if (!fs.existsSync(dir)) { console.error('missing', dir, '- run: npm install --force @node-llama-cpp/' + pkg); process.exitCode = 1; continue; }
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dir, f));
  console.log('runtime copied to', pkg);
}
