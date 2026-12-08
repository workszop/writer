import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const WRITER_DIR = path.resolve(import.meta.dirname, '..', 'writer');
const SCRIPT_PATH = path.join(WRITER_DIR, 'writer.js');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');
const block = SOURCE.match(/\/\/ LANGUAGE_HELPERS_START\n([\s\S]*?)\n\/\/ LANGUAGE_HELPERS_END/);
assert.ok(block, 'writer.js must expose the pure language helper block');

const sandbox = {};
vm.runInNewContext(`${block[1]}
this.helpers = {
  OUTPUT_LANGUAGE_IDS,
  normalizeOutputLanguage,
  normalizeCustomLanguage,
  detectBriefOutputLanguage,
  resolveOutputLanguage,
  outputLanguageInstruction,
};`, sandbox, { filename: SCRIPT_PATH });
const {
  OUTPUT_LANGUAGE_IDS,
  normalizeOutputLanguage,
  normalizeCustomLanguage,
  detectBriefOutputLanguage,
  resolveOutputLanguage,
  outputLanguageInstruction,
} = sandbox.helpers;

test('keeps the explicit language choices and sanitises custom language', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(OUTPUT_LANGUAGE_IDS)), ['auto', 'polish', 'english', 'other']);
  assert.equal(normalizeOutputLanguage('English'), 'english');
  assert.equal(normalizeOutputLanguage('not-a-language'), 'auto');
  assert.equal(normalizeCustomLanguage('  Traditional   Chinese  '), 'Traditional Chinese');
  assert.equal(normalizeCustomLanguage(''), '');
});

test('Auto chooses the article language, not the language of source material', () => {
  const mixed = 'Use the English-language sources in English, but write the article in Polish.';
  assert.deepEqual(JSON.parse(JSON.stringify(detectBriefOutputLanguage(mixed))), { id: 'polish', name: 'Polish' });
  assert.equal(resolveOutputLanguage({ mode: 'auto', brief: mixed }).id, 'polish');

  const reverse = 'Write the article in English, using Polish-language sources.';
  assert.equal(resolveOutputLanguage({ mode: 'auto', brief: reverse }).id, 'english');
  assert.equal(resolveOutputLanguage({ mode: 'auto', brief: 'Napisz artykuł w języku polskim.' }).id, 'polish');
  assert.equal(resolveOutputLanguage({ mode: 'auto', brief: 'Use sources in English.' }).id, 'auto');

  const unknown = resolveOutputLanguage({ mode: 'auto', brief: 'Write the article in Japanese.', parts: ['The notes are in English.'] });
  assert.equal(unknown.id, 'auto', 'an unrecognised requested language must defer to the model');
  assert.equal(unknown.defer, true);
});

test('Auto can fall back to the language of story notes', () => {
  assert.equal(resolveOutputLanguage({ mode: 'auto', parts: ['To jest krótka wiadomość z ą i ę.'] }).id, 'polish');
  assert.equal(resolveOutputLanguage({ mode: 'auto', parts: ['A short note in plain English.'] }).id, 'english');
  assert.equal(resolveOutputLanguage({ mode: 'auto', parts: ['La canción continúa después del verano.'] }).id, 'auto', 'Spanish ó is not a Polish signal');
});

test('explicit choices override the brief and produce one writing instruction', () => {
  const polish = resolveOutputLanguage({ mode: 'polish', brief: 'Write in English.' });
  assert.deepEqual(JSON.parse(JSON.stringify(polish)), { id: 'polish', name: 'Polish' });
  assert.match(outputLanguageInstruction(polish), /Polish/);

  const custom = resolveOutputLanguage({ mode: 'other', customLanguage: '  Welsh  ' });
  assert.deepEqual(JSON.parse(JSON.stringify(custom)), { id: 'other', name: 'Welsh' });
  assert.match(outputLanguageInstruction(custom), /Welsh/);
  assert.deepEqual(JSON.parse(JSON.stringify(resolveOutputLanguage({ mode: 'other', customLanguage: 'Polish' }))), { id: 'polish', name: 'Polish' });
  assert.deepEqual(JSON.parse(JSON.stringify(resolveOutputLanguage({ mode: 'other', customLanguage: 'polski' }))), { id: 'polish', name: 'Polish' });
  assert.match(outputLanguageInstruction({ id: 'other', name: 'Other' }), /custom language/i);
});

test('the custom field keeps spaces while typing and generation rejects a blank Other', () => {
  assert.match(SOURCE, /state\.customLanguage = e\.target\.value;/, 'oninput must not trim the live field');
  assert.match(SOURCE, /Enter a custom output language in Settings before generating\./);
});
