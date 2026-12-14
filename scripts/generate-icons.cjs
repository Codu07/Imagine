'use strict';
// Convert the approved artwork without redrawing it. Requires macOS sips/iconutil.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (process.platform !== 'darwin') throw new Error('Icon generation requires macOS sips and iconutil.');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'assets/icon-source.png');
const iconset = path.join(root, 'assets/Imagine.iconset');
fs.accessSync(source);
fs.mkdirSync(iconset, { recursive: true });
const resize = (size, target) => execFileSync('/usr/bin/sips', ['-z', String(size), String(size), source, '--out', target], { stdio: 'pipe' });
resize(1024, path.join(root, 'assets/icon.png'));
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) resize(size * scale, path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`));
}
execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(root, 'assets/icon.icns')], { stdio: 'inherit' });
fs.copyFileSync(path.join(root, 'assets/icon.png'), path.join(root, 'src/renderer/icon.png'));
require('./sync-android-icon.cjs');
console.log('Generated desktop PNG, macOS iconset/ICNS, and renderer icon from assets/icon-source.png.');
