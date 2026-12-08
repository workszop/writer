import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const WRITER_DIR = path.resolve(import.meta.dirname, '..', 'writer');
const SCRIPT_PATH = path.join(WRITER_DIR, 'writer.js');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');
const block = SOURCE.match(/\/\/ SPLIT_HELPERS_START\n([\s\S]*?)\n\/\/ SPLIT_HELPERS_END/);
assert.ok(block, 'writer.js must expose the pure split helper block');

const sandbox = {};
vm.runInNewContext(`${block[1]}
this.helpers = {
  numberSplitUnits,
  parseSplitBoundaries,
  splitTileVersionMatches,
  splitOriginalText,
  unfenceSplitReply,
};`, sandbox, { filename: SCRIPT_PATH });
const { numberSplitUnits, parseSplitBoundaries, splitTileVersionMatches, splitOriginalText, unfenceSplitReply } = sandbox.helpers;

test('numbers sentence and paragraph units without dropping source whitespace', () => {
  const source = '  First sentence.  Second sentence.\n\nThird paragraph';
  const units = numberSplitUnits(source);

  assert.deepEqual(JSON.parse(JSON.stringify(units)), [
    { id: 'u1', start: 0, end: 19, text: '  First sentence.  ' },
    { id: 'u2', start: 19, end: 37, text: 'Second sentence.\n\n' },
    { id: 'u3', start: 37, end: source.length, text: 'Third paragraph' },
  ]);
  assert.equal(units.map(unit => unit.text).join(''), source);
});

test('uses blank paragraphs as units when punctuation gives no sentence boundary', () => {
  const source = 'A topic with no full stop\n\nAnother topic with no full stop';
  const units = numberSplitUnits(source);

  assert.deepEqual(JSON.parse(JSON.stringify(units.map(unit => unit.text))), [
    'A topic with no full stop\n\n',
    'Another topic with no full stop',
  ]);
  assert.equal(units.map(unit => unit.text).join(''), source);
});

test('attaches leading blank lines to the first real unit instead of making a whitespace tile', () => {
  const source = '\n\nFirst topic.\n\nSecond topic.';
  const units = numberSplitUnits(source);

  assert.deepEqual(JSON.parse(JSON.stringify(units.map(unit => unit.text))), [
    '\n\nFirst topic.\n\n',
    'Second topic.',
  ]);
  assert.equal(units.map(unit => unit.text).join(''), source);
});

test('accepts only strictly sorted known interior boundary IDs', () => {
  const units = numberSplitUnits('One. Two. Three.');

  assert.deepEqual(JSON.parse(JSON.stringify(parseSplitBoundaries('{"boundaries":["u2"]}', units))), ['u2']);
  assert.deepEqual(JSON.parse(JSON.stringify(parseSplitBoundaries('{"boundaries":[]}', units))), []);

  for (const raw of [
    '{"boundaries":["u1"]}',
    '{"boundaries":["u2","u2"]}',
    '{"boundaries":["u3","u2"]}',
    '{"boundaries":["u4"]}',
    '{"boundaries":[2]}',
    '{"boundaries":["u2"],"tiles":[]}',
    '["u2"]',
    '```json\n{"boundaries":["u2"]}\n```',
  ]) {
    assert.throws(() => parseSplitBoundaries(raw, units), /usable split|boundar/i, raw);
  }
  assert.throws(() => parseSplitBoundaries({ boundaries: ['u2'] }, units), /usable split|boundar/i);
});

test('unwraps an outer code fence and leaves the strict check to the parser', () => {
  const units = numberSplitUnits('One. Two. Three.');
  const object = '{"boundaries":["u2"]}';

  for (const raw of [
    '```json\n' + object + '\n```',
    '```\n' + object + '\n```',
    '  ```JSON\r\n' + object + '\r\n```  \n',
    '```json\n' + object + '```',
  ]) {
    assert.equal(unfenceSplitReply(raw), object, raw);
    assert.deepEqual(JSON.parse(JSON.stringify(parseSplitBoundaries(unfenceSplitReply(raw), units))), ['u2']);
  }

  assert.equal(unfenceSplitReply(object), object);
  assert.equal(unfenceSplitReply(undefined), undefined);
  for (const raw of [
    'Here is the split:\n```json\n' + object + '\n```',
    '```json\n' + object + '\n```\nDone.',
    '```json\n{"boundaries":["u1"]}\n```',
    '```json\n["u2"]\n```',
  ]) {
    assert.throws(() => parseSplitBoundaries(unfenceSplitReply(raw), units), /usable split|boundar/i, raw);
  }
});

test('reconstructs exact original substrings at accepted boundaries', () => {
  const source = '\nFirst.  Second.\n\nThird!  ';
  const units = numberSplitUnits(source);
  const pieces = splitOriginalText(source, units, ['u2', 'u3']);

  assert.deepEqual(JSON.parse(JSON.stringify(pieces)), ['\nFirst.  ', 'Second.\n\n', 'Third!  ']);
  assert.equal(pieces.join(''), source);
});

test('rejects a stale tile version before applying a model response', () => {
  const tile = { text: 'First. Second.', context: false, draft: '', prompt: '' };
  const original = { ...tile };

  assert.equal(splitTileVersionMatches(tile, original, [tile]), true);
  tile.text = 'Edited while the model was answering.';
  assert.equal(splitTileVersionMatches(tile, original, [tile]), false);
  tile.text = original.text;
  assert.equal(splitTileVersionMatches(tile, original, []), false);
});
