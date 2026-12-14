'use strict';
// Reuse the exact desktop artwork; Android handles scaling/masking in XML.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const target = path.join(root, 'mobile/android/app/src/main/res/drawable-nodpi/imagine_icon.png');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(path.join(root, 'assets/icon.png'), target);
console.log('Synced Android launcher artwork from the desktop assets/icon.png.');
