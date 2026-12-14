const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
function visit(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name); if (entry.isDirectory()) visit(file); else if (/\.(js|cjs|mjs)$/.test(file)) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' }); } }
visit('src'); visit('scripts'); visit('test');
require('./verify-pi-resources.cjs');
console.log('JavaScript syntax checks passed.');
