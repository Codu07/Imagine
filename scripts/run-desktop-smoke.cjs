'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Chromium holds profile files open until Electron exits on Windows.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-smoke-'));
try {
  const child = spawnSync(require('electron'), process.argv.slice(2), {
    stdio: 'inherit', env: { ...process.env, IMAGINE_SMOKE_DIR: temp }
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
