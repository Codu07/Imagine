'use strict';
const fs = require('node:fs');
const path = require('node:path');
const providers = require('../../src/shared/providers.cjs');
const prompt = fs.readFileSync(path.join(__dirname, '../../prompts/system.md'), 'utf8');
module.exports = { ...providers, contextFor: (book, documentId, messageId, protocol) => providers.contextFor(book, documentId, messageId, protocol, prompt) };
