'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');

test('versão do painel (public/shell.js) igual à do package.json', () => {
  const shell = fs.readFileSync(path.join(__dirname, '..', 'public', 'shell.js'), 'utf8');
  const m = shell.match(/const APP_VERSION = '([^']+)'/);
  assert.ok(m, 'APP_VERSION não encontrada em public/shell.js');
  assert.strictEqual(m[1], pkg.version);
});

test('CHANGELOG.md tem uma seção para a versão atual', () => {
  const log = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  assert.match(log, new RegExp(`^## \\[${pkg.version.replace(/\./g, '\\.')}\\]`, 'm'));
});
