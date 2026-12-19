const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const walk = (d, name) => {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n);
    if (n === name) return p;
    if (fs.statSync(p).isDirectory()) { const r = walk(p, name); if (r) return r; }
  }
  return null;
};

// 补写主程序 exe 的版本资源与图标（signAndEditExecutable 关闭时 electron-builder 不做这步）；Linux 交叉打包经 wine64 调 64 位 rcedit
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32' || !['win32', 'linux'].includes(process.platform)) return;
  const exeName = fs.readdirSync(context.appOutDir).find((n) => n.endsWith('.exe') && !n.includes('Uninstall'));
  const exe = path.join(context.appOutDir, exeName);
  const bases = process.platform === 'win32'
    ? [path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'winCodeSign')]
    : ['/runtime/cache/user/electron-builder', path.join(process.env.HOME || '', '.cache', 'electron-builder')];
  let rcedit = null;
  for (const base of bases) if (fs.existsSync(base)) { rcedit = walk(base, 'rcedit-x64.exe'); if (rcedit) break; }
  if (!rcedit) throw new Error('找不到 rcedit-x64.exe，请先运行一次 electron-builder 下载 winCodeSign');

  const iconArg = path.join(context.packager.projectDir, 'resources', 'icon.ico');
  const fix = (p) => (process.platform === 'linux' ? 'Z:' + p.replace(/\//g, '\\') : p);
  const ver = context.packager.appInfo.version;
  const args = [
    fix(exe),
    '--set-version-string', 'FileDescription', '安全传输',
    '--set-version-string', 'ProductName', '安全传输',
    '--set-version-string', 'LegalCopyright', 'Copyright © 2026 安全传输',
    '--set-file-version', ver,
    '--set-product-version', ver,
    '--set-version-string', 'InternalName', 'SecureTransfer',
    '--set-version-string', 'OriginalFilename', 'SecureTransfer.exe',
  ];
  if (fs.existsSync(iconArg)) args.push('--set-icon', fix(iconArg));
  if (process.platform === 'linux') execFileSync('wine64', [fix(rcedit), ...args], { stdio: 'inherit', env: { ...process.env, WINEDEBUG: '-all' } });
  else execFileSync(rcedit, args, { stdio: 'inherit' });
};