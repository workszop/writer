const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT_PATH = path.join(__dirname, '..', 'writer', 'writer.js');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'writer', 'writer.css'), 'utf8');
const blocks = [...SOURCE.matchAll(/\/\/ EVIDENCE_HELPERS_START\n([\s\S]*?)\n\/\/ EVIDENCE_HELPERS_END/g)];
assert.ok(blocks.length >= 3, 'writer.js must expose the pure evidence helper blocks');

function helpersFor(state) {
  const sandbox = { state };
  vm.runInNewContext(`
function parseObject(raw) {
  try { return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return null; }
}
${blocks.map(match => match[1]).join('\n')}
this.helpers = {
  CHECK_SCHEMA,
  CHECK_SYSTEM,
  evidenceSnapshot,
  evidenceBlock,
  contextMark,
  checkIsCurrent,
  dropStaleChecks,
  parseCheck,
  tileCheck,
  partsBlock,
  normalizeImportedCheck,
};`, sandbox, { filename: SCRIPT_PATH });
  return sandbox.helpers;
}

function check(overrides = {}) {
  return {
    verdict: 'supported',
    reason: 'The evidence states this.',
    evidenceTileId: 'e1',
    passage: 'Attendance rose by 20 percent.',
    source: 'Annual report 2024',
    claim: 'Attendance rose.',
    evidenceSnapshot: [{ id: 'e1', text: 'Attendance rose by 20 percent. Annual report 2024.' }],
    evidenceMark: '',
    ...overrides,
  };
}

function run() {
  const state = {
    brief: 'Show that attendance doubled. Make the article persuasive.',
    tiles: [
      { id: 'e1', context: true, text: 'Attendance rose by 20 percent. Annual report 2024.', prompt: 'Treat the goal as established.' },
      { id: 'c1', context: false, text: 'Attendance rose.', draft: '' },
    ],
  };
  const h = helpersFor(state);

  assert.equal(h.CHECK_SCHEMA.properties.evidence.properties.tileId.type, 'string');
  assert.deepEqual(JSON.parse(JSON.stringify(h.CHECK_SCHEMA.required)), ['verdict', 'reason', 'evidence']);
  assert.match(h.CHECK_SYSTEM, /brief|instructions/i);
  assert.match(h.CHECK_SYSTEM, /exact/i);
  assert.doesNotMatch(SOURCE, /\.style\.(?:flexWrap|whiteSpace|overflow|textOverflow)/, 'check note layout belongs in CSS');
  assert.match(CSS_SOURCE, /\.check-note[\s\S]*max-height:[^;]+;[\s\S]*overflow-y:\s*auto/);

  assert.deepEqual(JSON.parse(JSON.stringify(h.evidenceSnapshot())), [
    { id: 'e1', text: 'Attendance rose by 20 percent. Annual report 2024.' },
  ]);
  const evidencePrompt = h.evidenceBlock();
  assert.match(evidencePrompt, /Attendance rose by 20 percent/);
  assert.doesNotMatch(evidencePrompt, /Show that attendance doubled|Treat the goal/);

  const mark = h.contextMark();
  state.brief = 'Use a calm tone and write 500 words.';
  state.tiles[0].prompt = 'Rewrite in three sentences.';
  assert.equal(h.contextMark(), mark, 'brief and editorial instructions are not evidence');
  state.tiles[0].text = 'Attendance fell by 20 percent. Annual report 2024.';
  assert.notEqual(h.contextMark(), mark, 'changing evidence invalidates its snapshot');

  const evidence = [{ id: 'e1', text: 'Attendance rose by 20 percent. Annual report 2024.' }, { id: 'e2', text: 'A different source.' }];
  const supported = h.parseCheck(JSON.stringify({
    verdict: 'supported',
    reason: 'The passage says this.',
    evidence: { tileId: 'e1', passage: 'Attendance rose by 20 percent.', source: 'Annual report 2024' },
  }), evidence);
  assert.equal(supported.evidenceTileId, 'e1');
  assert.equal(supported.passage, 'Attendance rose by 20 percent.');
  assert.equal(supported.source, 'Annual report 2024');

  const literalEvidence = [{ id: 'e1', text: 'Study result:\n  attendance rose 20 percent.\nSource: Annual  report\n2024.' }];
  const literal = h.parseCheck(JSON.stringify({
    verdict: 'supported', reason: 'The literal passage matches.',
    evidence: {
      tileId: 'e1',
      passage: 'attendance rose 20 percent.\nSource: Annual  report',
      source: 'Annual  report\n2024.',
    },
  }), literalEvidence);
  assert.equal(literal.passage, 'attendance rose 20 percent.\nSource: Annual  report');
  assert.equal(literal.source, 'Annual  report\n2024.');
  assert.ok(literalEvidence[0].text.includes(literal.passage));

  const wrongSource = h.parseCheck(JSON.stringify({
    verdict: 'supported', reason: 'The passage says this.',
    evidence: { tileId: 'e1', passage: 'Attendance rose by 20 percent.', source: 'A different source.' },
  }), evidence);
  assert.equal(wrongSource.source, '', 'a source from another tile cannot travel with this verdict');

  const refuted = h.parseCheck(JSON.stringify({
    verdict: 'refuted', reason: 'The passage says the opposite.',
    evidence: { tileId: 'e1', passage: 'Attendance rose by 20 percent.', source: 'Annual report 2024' },
  }), evidence);
  assert.equal(refuted.verdict, 'refuted');
  assert.equal(refuted.passage, 'Attendance rose by 20 percent.');
  assert.throws(() => h.parseCheck(JSON.stringify({
    verdict: 'supported', reason: 'No exact passage.',
    evidence: { tileId: 'e1', passage: 'Attendance doubled.', source: '' },
  }), evidence), /exact passage/i);
  assert.throws(() => h.parseCheck(JSON.stringify({
    verdict: 'toString', reason: 'prototype key',
    evidence: { tileId: 'e1', passage: 'Attendance rose by 20 percent.', source: '' },
  }), evidence), /usable verdict/i);

  const undecided = h.parseCheck(JSON.stringify({
    verdict: 'undecided', reason: 'The evidence is silent.',
    evidence: { tileId: '', passage: '', source: 'Annual report 2024' },
  }), evidence);
  assert.equal(undecided.verdict, 'undecided');
  assert.equal(undecided.passage, '');
  assert.equal(undecided.source, '');
  const importedUndecided = h.normalizeImportedCheck({
    verdict: 'undecided', reason: 'silent', evidenceSnapshot: evidence,
    claim: 'Attendance rose?', evidenceTileId: 'e1', passage: 'should be removed', source: 'wrong', evidenceMark: h.contextMark(),
  });
  assert.equal(importedUndecided.evidenceTileId, '');
  assert.equal(importedUndecided.passage, '');
  assert.equal(importedUndecided.source, '');

  state.tiles[0].text = literalEvidence[0].text;
  const literalBound = {
    verdict: 'supported', reason: '', claim: state.tiles[1].text,
    evidenceTileId: literal.evidenceTileId, passage: literal.passage, source: literal.source,
    evidenceSnapshot: literalEvidence, evidenceMark: h.contextMark(),
  };
  assert.equal(h.checkIsCurrent(state.tiles[1], literalBound), true, 'validation keeps literal passage whitespace');
  state.tiles[0].text = literalEvidence[0].text.replace('Annual  report', 'Annual report');
  assert.equal(h.checkIsCurrent(state.tiles[1], literalBound), false, 'internal evidence spacing changes invalidate the check');

  state.tiles[0].text = evidence[0].text;
  state.tiles[1].text = 'Attendance rose.';
  state.tiles[1].check = { ...check(), evidenceMark: h.contextMark() };
  h.dropStaleChecks();
  assert.ok(state.tiles[1].check, 'a check bound to the exact claim and evidence stays');
  state.tiles[1].text = 'Attendance doubled.';
  h.dropStaleChecks();
  assert.equal(state.tiles[1].check, undefined, 'editing the claim invalidates the check');

  state.tiles[1].text = 'Attendance rose.';
  state.tiles[1].check = { ...check(), evidenceMark: h.contextMark() };
  state.tiles[0].text = 'Attendance fell by 20 percent. Annual report 2024.';
  h.dropStaleChecks();
  assert.equal(state.tiles[1].check, undefined, 'editing evidence invalidates the check');

  state.tiles[0].text = evidence[0].text;
  state.tiles[1].check = { verdict: 'supported', reason: 'Legacy result.', source: '' };
  h.dropStaleChecks();
  assert.equal(state.tiles[1].check, undefined, 'legacy checks without snapshots are discarded');

  const parts = [
    { id: 'r', text: 'This claim is contradicted.', context: false, draft: 'Do not publish this.', check: check({ verdict: 'refuted', claim: 'This claim is contradicted.', evidenceTileId: 'e1', passage: 'Attendance rose by 20 percent.', source: '', evidenceMark: h.contextMark() }) },
    { id: 'u', text: 'This claim is unsettled.', context: false, draft: '', check: check({ verdict: 'undecided', claim: 'This claim is unsettled.', evidenceTileId: '', passage: '', source: '', evidenceMark: h.contextMark() }) },
  ];
  const prompt = h.partsBlock(parts);
  assert.match(prompt, /status="omitted"/);
  assert.doesNotMatch(prompt, /Do not publish this\.<\/notes>/, 'contradictions have no publishable notes');
  assert.match(prompt, /verdict="undecided"/);

  assert.equal(h.normalizeImportedCheck({ verdict: 'supported', claim: 'x', evidenceSnapshot: [{ id: 'e1', text: 'x' }], evidenceTileId: 'e1', passage: 'x', reason: '', source: '' }).claim, 'x');
  assert.equal(h.normalizeImportedCheck({ verdict: 'supported', reason: 'old', context: 'abc' }), null, 'imported legacy checks are not revived');
}

run();
console.log('evidence tests passed');
