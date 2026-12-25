const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dest = path.join(root, 'build', 'ai-source');
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });

const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('release') || ent.name.startsWith('dist') || ent.name.startsWith('ai-output')) continue;
    const s = path.join(from, ent.name);
    const d = path.join(to, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
};
copyDir(path.join(root, 'src'), path.join(dest, 'src'));
for (const f of ['installer.nsh', 'afterPack.js', 'installer-header.bmp']) {
  const s = path.join(root, 'build', f);
  if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dest, f));
}
for (const f of ['package.json', 'tsconfig.json', 'tsconfig.main.json', 'tsconfig.preload.json', 'vite.renderer.config.ts', 'vite.lite.config.ts']) {
  const s = path.join(root, f);
  if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dest, f));
}
console.log('[prepare-ai-source] staged to', dest);
