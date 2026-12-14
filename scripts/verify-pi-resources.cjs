'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.join(__dirname, '../resources/pi-bin/darwin-arm64');
for (const item of JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))) {
  for (const [file, expected] of [[item.binary, item.sha256], [item.binary.replace('-native', ''), item.launcherSha256]]) {
    const target = path.join(root, file);
    if (createHash('sha256').update(fs.readFileSync(target)).digest('hex') !== expected) throw new Error('Pi 搜索依赖校验失败：' + file);
    fs.accessSync(target, fs.constants.X_OK);
  }
}
console.log('Bundled Pi search tools match pinned SHA-256 manifests.');
