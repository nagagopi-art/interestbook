import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { texts, translate } from '../public/lang.js';

const places = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join();
test('every text has both languages with the same places to fill', () => {
  assert.equal(new Set(texts.map((t) => t[0])).size, texts.length, 'no text twice');
  for (const row of texts) {
    assert.equal(row.length, 3, row[0]);
    for (const text of row.slice(1)) assert.equal(places(text), places(row[0]), `${row[0]} -> ${text}`);
  }
});
test('texts with changing parts are all translated', () => {
  const known = new Set(texts.map((t) => t[0]));
  for (const [file, name] of [['public/app.js', 't'], ['src/chat.js', 'tr']]) {
    const code = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const [, key] of code.matchAll(new RegExp(`(?<![\\w.])${name}\\('([^'\\n]+)'`, 'g'))) assert.ok(known.has(key), `${file}: ${key}`);
  }
  assert.equal(translate('te', 'Unknown {x}', { x: 1 }), 'Unknown 1');
  assert.equal(translate('__proto__', 'Home'), 'Home');
});
