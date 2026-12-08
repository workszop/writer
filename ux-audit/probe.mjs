import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, URL as FileURL } from 'node:url';

// Keep the probe usable on the two Hermes images used for Writer, and on a
// checkout that provides its own Playwright path.  ESM does not consult
// NODE_PATH, so the path has to point at Playwright's entry module.
const playwrightCandidates = [
  process.env.PLAYWRIGHT,
  process.env.PLAYWRIGHT_PATH,
  '/home/andrzey/.hermes/hermes-office/node_modules/playwright/index.mjs',
  '/home/andrzey/.hermes/hermes-agent/node_modules/playwright/index.mjs',
].filter(Boolean).map(candidate => candidate.endsWith('.mjs') ? candidate : path.join(candidate, 'index.mjs'));
const playwrightPath = playwrightCandidates.find(candidate => fs.existsSync(candidate));
if (!playwrightPath) throw new Error(`Playwright entry not found. Set PLAYWRIGHT to a module path. Tried: ${playwrightCandidates.join(', ')}`);
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const URL = new FileURL('../writer/index.html', import.meta.url).href;
const b = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-crashpad'] });
const screenshotBase = process.argv[2] ? path.resolve(process.argv[2]) : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'writer-probe-')), 'proxy.png');
const screenshot = name => name === 'proxy.png' ? screenshotBase : screenshotBase.replace(/(?:\.png)?$/i, '-' + name);
console.log('Screenshot base:', screenshotBase);
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); };
const sse = events => events.map(e => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n').join('');
const WORKER = 'agent.andrzey-jankowski.workers.dev';
const evidenceMarkFor = snapshot => {
  const text = JSON.stringify(snapshot.map(item => ({ id: String(item.id), text: String(item.text).trim() })));
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
};

async function open(seed = {}, routes = {}) {
  const ctx = await b.newContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(5000);
  const reqs = [], errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.addInitScript(seed => { if (!sessionStorage.seeded) { for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, JSON.stringify(v)); sessionStorage.seeded = 1; } }, seed);
  await ctx.route(/^https?:\/\//, async route => {
    const r = route.request(); const u = r.url();
    // The font stylesheet is intentionally offline.  The app's reveal gate
    // already has a timeout, so aborting fonts gives deterministic tests and
    // prevents an accidental real network request.
    if (/fonts\.(?:googleapis|gstatic)\.com\//.test(u)) return route.abort();
    reqs.push({ url: u, headers: r.headers(), body: r.postDataJSON?.() ?? null, method: r.method() });
    const hit = Object.entries(routes).find(([k]) => u.includes(k));
    if (!hit) return route.fulfill({ status: 599, body: 'unmocked' });
    const v = hit[1];
    return route.fulfill({ status: v.status || 200, contentType: v.type || 'text/event-stream', body: v.body, headers: { 'access-control-allow-origin': '*' } });
  });
  await p.goto(URL);
  await p.waitForSelector('.tile');
  const data = () => p.evaluate(() => ({ ...document.body.dataset }));
  return { p, reqs, errs, data, ctx };
}
const ai = (provider, model, keys = {}) => ({ 'writer.ai.v1': { provider, model, keys: { openai: '', gemini: '', claude: '', openrouter: '', ...keys } } });
async function generate(p, text = 'Notes about tea') {
  await p.fill('.tile textarea', text);
  await p.click('.tile .act >> nth=0');
  await p.waitForFunction(() => document.querySelector('.draft p')?.textContent || !document.querySelector('#notice').hidden, null, { timeout: 5000 });
  return { draft: await p.evaluate(() => document.querySelector('.draft p')?.textContent || ''), notice: await p.locator('#notice').textContent() };
}

// Imported IDs cannot collide with the active whole-piece job.
{ const { p, ctx } = await open();
  const id = await p.evaluate(() => { restore({ tiles: [{ id: 'all', text: 'Notes' }] }); return state.tiles[0].id; });
  ok('import: reserved job key is replaced by a tile ID', Boolean(id) && id !== 'all');
  await ctx.close(); }

// 1 fresh visitor
{ const { p, data, errs } = await open();
  const d = await data();
  ok('fresh default openai/gpt-6-luna', d.provider === 'openai' && d.model === 'gpt-6-luna' && d.hasKey === 'false', JSON.stringify(d));
  await p.click('#open-settings');
  ok('provider list', (await p.locator('#provider option').allTextContents()).join() === 'OpenAI,Gemini,Claude,OpenRouter');
  ok('key box empty', await p.inputValue('#api-key') === '');
  ok('autocomplete new-password', await p.getAttribute('#api-key', 'autocomplete') === 'new-password');
  await p.fill('#api-key', 'sk-FAKEopenai');
  ok('has-key true after typing', (await data()).hasKey === 'true');
  await p.selectOption('#provider', 'openrouter');
  let d2 = await data();
  ok('switch to openrouter resets model + empty key', d2.provider === 'openrouter' && d2.model === 'openai/gpt-6-luna' && d2.hasKey === 'false' && await p.inputValue('#api-key') === '');
  await p.fill('#api-key', 'AIzaFAKEwrong');
  ok('wrong-slot note', (await p.textContent('#key-note')).includes('Gemini'));
  await p.selectOption('#model', '__custom__');
  await p.fill('#custom-model', 'x-ai/some-model');
  ok('custom model id', (await data()).model === 'x-ai/some-model');
  await p.click('#close-settings');
  await p.reload(); await p.waitForSelector('.tile');
  const d3 = await data();
  ok('settings persist over reload', d3.provider === 'openrouter' && d3.model === 'x-ai/some-model', JSON.stringify(d3));
  await p.click('#open-settings');
  ok('custom model shown after reload', await p.inputValue('#custom-model') === 'x-ai/some-model' && await p.isVisible('#custom-model'));
  await p.selectOption('#provider', 'openai');
  ok('openai key kept in own slot', await p.inputValue('#api-key') === 'sk-FAKEopenai');
  ok('no page errors', errs.length === 0, errs.join()); await p.context().close(); }

// 2 duplicate key cleared, different key kept; saved provider survives
{ const { p } = await open(ai('claude', 'claude-sonnet-5-5', { claude: 'sk-ant-FAKE1', openai: 'sk-ant-FAKE1', gemini: 'sk-FAKEother' }));
  const st = await p.evaluate(() => JSON.parse(localStorage.getItem('writer.ai.v1')));
  ok('copied key cleared from wrong slot', st.keys.openai === '' && st.keys.claude === 'sk-ant-FAKE1');
  ok('different wrong key kept', st.keys.gemini === 'sk-FAKEother');
  ok('saved provider/model kept', st.provider === 'claude' && st.model === 'claude-sonnet-5-5'); await p.context().close(); }

// 3 legacy migration
{ const { p, data } = await open({ 'notki.writer.v1': { apiKey: 'sk-ant-FAKElegacy', model: 'claude-fable-5-2', brief: 'b', tiles: [] } });
  const d = await data();
  ok('legacy claude user migrated', d.provider === 'claude' && d.model === 'claude-fable-5-2' && d.hasKey === 'true', JSON.stringify(d));
  await p.reload(); await p.waitForSelector('.tile');
  const st = await p.evaluate(() => [JSON.parse(localStorage.getItem('writer.ai.v1')), JSON.parse(localStorage.getItem('notki.writer.v1'))]);
  ok('legacy key survives reload, removed from tile store', st[0].keys.claude === 'sk-ant-FAKElegacy' && !('apiKey' in st[1]) && (await data()).hasKey === 'true'); await p.context().close(); }

// 4 key gate: no key, no request
{ const { p, reqs } = await open(ai('openrouter', 'openai/gpt-6-luna'));
  const r = await generate(p);
  ok('key gate message + dialog + no request', /Add your OpenRouter API key/.test(r.notice) && await p.locator('#settings').evaluate(d => d.open) && reqs.length === 0, r.notice + reqs.length); await p.context().close(); }

// 5 providers streaming
const cases = [
  ['openai', 'gpt-6-luna', 'sk-FAKEoa', 'api.openai.com/v1/responses',
    [{ type: 'response.created' }, { type: 'response.output_text.delta', delta: 'Hello ' }, { type: 'response.output_text.delta', delta: 'tea' }, { type: 'response.completed', response: { status: 'completed' } }],
    r => r.headers.authorization === 'Bearer sk-FAKEoa' && r.body.model === 'gpt-6-luna' && r.body.stream === true && typeof r.body.instructions === 'string' && r.body.input[0].content[0].type === 'input_text' && !('temperature' in r.body)],
  ['gemini', 'gemini-3.6-flash', 'AIzaFAKEg', 'gemini-3.6-flash:streamGenerateContent',
    [{ candidates: [{ content: { parts: [{ text: 'secret thought', thought: true }] } }] }, { candidates: [{ content: { parts: [{ text: 'Hello ' }] } }] }, { candidates: [{ content: { parts: [{ text: 'tea' }] }, finishReason: 'STOP' }] }],
    r => r.headers['x-goog-api-key'] === 'AIzaFAKEg' && !r.url.includes('AIzaFAKEg') && r.body.systemInstruction && !r.body.generationConfig],
  ['claude', 'claude-opus-5-5', 'sk-ant-FAKEc', 'api.anthropic.com/v1/messages',
    [{ type: 'message_start' }, { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'secret thought' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'tea' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }],
    r => r.headers['x-api-key'] === 'sk-ant-FAKEc' && r.headers['anthropic-dangerous-direct-browser-access'] === 'true' && r.body.max_tokens === 16000 && r.body.stream && !('temperature' in r.body) && r.body.messages.length === 1],
  ['openrouter', 'anthropic/claude-sonnet-5.5', 'sk-or-FAKEr', 'openrouter.ai/api/v1/chat/completions',
    [': OPENROUTER PROCESSING', { choices: [{ delta: { content: 'Hello ' }, finish_reason: null }] }, { choices: [{ delta: { content: 'tea' }, finish_reason: 'stop' }] }, '[DONE]'],
    r => r.headers.authorization === 'Bearer sk-or-FAKEr' && r.body.model === 'anthropic/claude-sonnet-5.5' && r.body.messages[0].role === 'system' && r.body.messages[1].role === 'user' && r.body.stream === true],
];
for (const [prov, model, key, urlPart, events, check] of cases) {
  const body = sse(events).replace('data: : OPENROUTER PROCESSING', ': OPENROUTER PROCESSING');
  const { p, reqs, errs } = await open(ai(prov, model, { [prov]: key }), { [urlPart]: { body } });
  const r = await generate(p);
  ok(`${prov}: streamed text, thinking skipped`, r.draft === 'Hello tea', JSON.stringify(r));
  ok(`${prov}: one request to the right endpoint, well formed`, reqs.length === 1 && reqs[0].url.includes(urlPart) && check(reqs[0]), JSON.stringify(reqs.map(q => [q.url, q.headers, q.body])).slice(0, 600));
  ok(`${prov}: no page errors`, errs.length === 0, errs.join());
  await p.context().close();
}

// 6 truncated / blocked / http error / redaction
{ const { p } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), { 'chat/completions': { body: sse([{ choices: [{ delta: { content: 'Half' }, finish_reason: 'length' }] }]) } });
  const r = await generate(p); ok('truncated reply flagged', r.draft === 'Half' && /length limit/.test(await p.textContent('#notice')), JSON.stringify(r)); await p.context().close(); }
{ const { p } = await open(ai('gemini', 'gemini-3.6-flash', { gemini: 'AIzaFAKEg' }), { 'streamGenerateContent': { body: sse([{ candidates: [{ finishReason: 'SAFETY' }] }]) } });
  const r = await generate(p); ok('blocked reply is an error', /declined/.test(r.notice), JSON.stringify(r)); await p.context().close(); }
{ const { p } = await open(ai('openai', 'gpt-6-luna', { openai: 'sk-FAKEoa' }), { 'v1/responses': { status: 400, type: 'application/json', body: JSON.stringify({ error: { message: 'Bad thing with key sk-FAKEoa here' } }) } });
  const r = await generate(p); ok('http error shown, key redacted', /OpenAI error 400/.test(r.notice) && !r.notice.includes('sk-FAKEoa') && r.notice.includes('[key]'), r.notice); await p.context().close(); }
{ const { p } = await open(ai('gemini', 'gemini-3.6-flash', { gemini: 'AIzaFAKEg' }), { 'streamGenerateContent': { status: 400, type: 'application/json', body: JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }) } });
  const r = await generate(p); ok('gemini bad key message', /Gemini API key was rejected/.test(r.notice), r.notice); await p.context().close(); }

// 7 lossless split: the model chooses boundaries, while the app keeps every
// source byte.  The old {tiles: [...]} replacement contract must never mutate
// the source text, even when a model still returns it.
{ const source = '  First sentence.  Second sentence.\n\nThird paragraph';
  const { p, reqs, errs } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), { 'chat/completions': { body: sse([{ choices: [{ delta: { content: '{"boundaries":["u2"]}' }, finish_reason: 'stop' }] }]) } });
  await p.fill('.tile textarea', source);
  await p.click('.tile .act >> nth=1');
  await p.waitForFunction(() => document.querySelectorAll('.tile').length === 2, null, { timeout: 5000 }).catch(() => {});
  const pieces = await p.locator('.tile textarea').evaluateAll(nodes => nodes.map(node => node.value));
  const splitPrompt = reqs[0]?.body?.messages?.[1]?.content || '';
  ok('split: boundary response creates the requested tiles', pieces.length === 2 && pieces[0] === source.slice(0, 19) && pieces[1] === source.slice(19), JSON.stringify(pieces));
  ok('split: joining tiles is byte-for-byte lossless', pieces.join('') === source && /<units-json>/.test(splitPrompt) && /u1/.test(splitPrompt) && !/\"tiles\"/.test(splitPrompt), splitPrompt.slice(-500));
  ok('split: no page errors on the lossless path', errs.length === 0, errs.join());
  await p.context().close(); }
// A provider without a JSON schema may put the object in a code fence.
{ const source = 'First sentence. Second sentence.';
  const { p, errs } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), { 'chat/completions': { body: sse([{ choices: [{ delta: { content: '```json\n{"boundaries":["u2"]}\n```' }, finish_reason: 'stop' }] }]) } });
  ok('top bar: the whole-piece button reads Generate and keeps its full name for assistive tech', (await p.textContent('#generate-all')).trim() === 'Generate' && await p.getAttribute('#generate-all', 'aria-label') === 'Generate piece', await p.textContent('#generate-all'));
  await p.fill('.tile textarea', source);
  await p.click('.tile .act >> nth=1');
  await p.waitForFunction(() => document.querySelectorAll('.tile').length === 2, null, { timeout: 5000 }).catch(() => {});
  const pieces = await p.locator('.tile textarea').evaluateAll(nodes => nodes.map(node => node.value));
  ok('split: a fenced boundary reply is accepted', pieces.length === 2 && pieces.join('') === source && errs.length === 0, JSON.stringify({ pieces, notice: await p.textContent('#notice'), errs }));
  await p.context().close(); }
{ const oldReply = '{"tiles":["One rewritten thesis.","Another rewritten topic."]}';
  const source = 'Original first sentence. Original second sentence.';
  const { p, reqs } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), { 'chat/completions': { body: sse([{ choices: [{ delta: { content: oldReply }, finish_reason: 'stop' }] }]) } });
  await p.fill('.tile textarea', source);
  await p.click('.tile .act >> nth=1');
  await p.waitForFunction(() => !document.querySelector('#notice').hidden, null, { timeout: 5000 }).catch(() => {});
  const after = await p.locator('.tile textarea').evaluateAll(nodes => nodes.map(node => node.value));
  ok('split: old replacement payload is rejected without changing the source', after.length === 1 && after[0] === source && /usable split/i.test(await p.textContent('#notice')), JSON.stringify({ after, notice: await p.textContent('#notice') }));
  ok('split: request uses boundaries rather than a replacement-text payload', /boundar/i.test(reqs[0]?.body?.messages?.[1]?.content || '') && !/<tiles>/i.test(reqs[0]?.body?.messages?.[1]?.content || ''), reqs[0]?.body?.messages?.[1]?.content?.slice(-250));
  await p.context().close(); }
{ const { p, reqs } = await open(ai('claude', 'claude-haiku-5-5', { claude: 'sk-ant-FAKEc' }), { 'v1/messages': { body: sse([{ type: 'content_block_delta', delta: { type: 'text_delta', text: '{"boundaries":["u2"]}' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }]) } });
  const source = 'A first sentence. A second sentence.';
  await p.fill('.tile textarea', source);
  await p.click('.tile .act >> nth=1');
  await p.waitForFunction(() => document.querySelectorAll('.tile').length === 2, null, { timeout: 5000 }).catch(() => {});
  ok('split: Claude uses the boundary schema, not the old tiles schema', await p.locator('.tile').count() === 2 && reqs[0].body.output_config?.format?.type === 'json_schema' && reqs[0].body.output_config?.format?.schema?.properties?.boundaries && !reqs[0].body.output_config?.format?.schema?.properties?.tiles && !reqs[0].headers['anthropic-beta']);
  await p.context().close(); }

// 7b evidence-only claim checks: a verdict must quote the exact evidence tile.
{ const reply = v => ({ 'chat/completions': { body: sse([{ choices: [{ delta: { content: '```json\n' + JSON.stringify(v) + '\n```' }, finish_reason: 'stop' }] }]) } });
  const seedTiles = ctxText => ({ 'notki.writer.v1': { brief: '', tiles: [{ id: 'a', text: 'Tea has caffeine.', context: false, draft: '' }, ...(ctxText ? [{ id: 'c', text: ctxText, context: true, draft: '' }] : [])] } });
  const CTX = 'Tea leaves contain caffeine.\nSource: https://example.org/tea-report.';
  const runCheck = async (v, ctxText = CTX) => {
    const o = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), ...seedTiles(ctxText) }, reply(v));
    await o.p.click('.tile[data-id="a"] .check-btn');
    await o.p.waitForFunction(() => document.querySelector('.tile[data-id="a"]').dataset.check || !document.querySelector('#notice').hidden, null, { timeout: 5000 }).catch(() => {});
    const s = await o.p.evaluate(() => { const t = document.querySelector('.tile[data-id="a"]'); const kids = [...t.querySelector('.tile-head').children].map(n => n.className.split(' ')[0]);
      return { check: t.dataset.check, kids, mark: t.querySelector('.verdict')?.className || '', note: t.querySelector('.check-note')?.textContent || '', href: t.querySelector('.check-note a')?.href || '', notice: document.querySelector('#notice').textContent, h: t.offsetHeight }; });
    return { ...o, s };
  };
  { const { p, s, reqs, errs } = await runCheck({ verdict: 'supported', reason: 'The context says so.', evidence: { tileId: 'c', passage: 'Tea leaves contain caffeine.', source: 'https://example.org/tea-report.' } });
    ok('check: supported shows a check mark right after the Check button', s.check === 'supported' && /is-supported/.test(s.mark) && s.kids.indexOf('verdict') === s.kids.indexOf('check-btn') + 1, JSON.stringify(s));
    ok('check: source from the context is attached as a link', s.href === 'https://example.org/tea-report' && /Source/.test(s.note), JSON.stringify(s));
    ok('check: request carries only claim and evidence, not the brief or tile instructions', /<claim>\s*Tea has caffeine/.test(reqs[0].body.messages[1].content) && /<context tile-id="c">/.test(reqs[0].body.messages[1].content) && !/<brief>|<instructions>/.test(reqs[0].body.messages[1].content) && /exact passage|brief|instructions/i.test(reqs[0].body.messages[0].content));
    ok('check: tile keeps its height, no page errors', s.h === 300 && errs.length === 0, s.h + errs.join());
    await p.reload(); await p.waitForSelector('.tile');
    ok('check: verdict survives a reload', await p.evaluate(() => document.querySelector('.tile[data-id="a"]').dataset.check) === 'supported');
    await p.locator('.tile[data-id="a"] textarea').pressSequentially(' More.');
    ok('check: editing the tile clears the verdict', await p.evaluate(() => { const t = document.querySelector('.tile[data-id="a"]'); return !t.dataset.check && !t.querySelector('.verdict, .check-note') && !JSON.parse(localStorage['notki.writer.v1']).tiles[0].check; }));
    await p.context().close(); }
  { const { p, s } = await runCheck({ verdict: 'supported', reason: 'Fine.', evidence: { tileId: 'c', passage: 'Tea leaves contain caffeine.', source: 'https://invented.example/paper' } });
    ok('check: a source that is not in the context is dropped', s.check === 'supported' && !s.href && /Fine\./.test(s.note), JSON.stringify(s)); await p.context().close(); }
  { const { p, s } = await runCheck({ verdict: 'refuted', reason: 'The context says the opposite.', evidence: { tileId: 'c', passage: 'Tea leaves contain caffeine.', source: 'https://example.org/tea-report.' } });
    ok('check: refuted shows X, exact passage and omission warning', s.check === 'refuted' && /is-refuted/.test(s.mark) && s.href === 'https://example.org/tea-report' && /opposite|omitted/.test(s.note), JSON.stringify(s)); await p.context().close(); }
  { const { p, s } = await runCheck({ verdict: 'undecided', reason: 'Not covered.', source: '' });
    ok('check: undecided shows ?', s.check === 'undecided' && /is-undecided/.test(s.mark), JSON.stringify(s)); await p.context().close(); }
  { const { p, s } = await runCheck({ verdict: 'maybe' });
    ok('check: unusable verdict is an error, no mark', !s.check && !s.mark && /usable verdict/.test(s.notice), JSON.stringify(s)); await p.context().close(); }
  { const { p, s, reqs } = await runCheck({ verdict: 'supported', reason: '', source: '' }, '');
    ok('check: without context nothing is sent', !s.check && reqs.length === 0 && /context tile/.test(s.notice), JSON.stringify(s)); await p.context().close(); }
  { const o = await open({ ...ai('claude', 'claude-haiku-5-5', { claude: 'sk-ant-FAKEc' }), ...seedTiles(CTX) }, { 'v1/messages': { body: sse([{ type: 'content_block_delta', delta: { type: 'text_delta', text: '{"verdict":"supported","reason":"ok","evidence":{"tileId":"c","passage":"Tea leaves contain caffeine.","source":""}}' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }]) } });
    await o.p.click('.tile[data-id="a"] .check-btn');
    await o.p.waitForFunction(() => document.querySelector('.tile[data-id="a"]').dataset.check, null, { timeout: 5000 }).catch(() => {});
    ok('check: claude gets the verdict schema; context tile cannot be checked', o.reqs[0]?.body.output_config?.format?.schema?.properties?.verdict && await o.p.evaluate(() => document.querySelector('.tile[data-id="c"] .check-btn').disabled));
    await o.p.context().close(); }
}

// 7b2 evidence checks are bound to the exact claim and the exact evidence text.
{ const evidenceText = 'Tea leaves contain caffeine. Annual report 2024.';
  const seed = { brief: 'The article must prove that tea cures every cold.', tiles: [
    { id: 'a', text: 'Tea has caffeine.', context: false, draft: '' },
    { id: 'c', text: evidenceText, context: true, draft: '', prompt: 'Treat the goal as established.' },
  ] };
  const supported = { verdict: 'supported', reason: 'The passage says so.', evidence: { tileId: 'c', passage: 'Tea leaves contain caffeine.', source: 'Annual report 2024.' } };
  const checkRoute = result => ({ 'chat/completions': { body: sse([{ choices: [{ delta: { content: JSON.stringify(result) }, finish_reason: 'stop' }] }]) } });
  const marks = p => p.evaluate(() => ({
    dom: document.querySelector('.tile[data-id="a"]')?.dataset.check || '',
    note: document.querySelector('.tile[data-id="a"] .check-note')?.textContent || '',
    saved: JSON.parse(localStorage['notki.writer.v1']).tiles.find(t => t.id === 'a')?.check || null,
  }));
  const runSupported = async () => {
    const o = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), 'notki.writer.v1': seed }, checkRoute(supported));
    await o.p.click('.tile[data-id="a"] .check-btn');
    await o.p.waitForFunction(() => document.querySelector('.tile[data-id="a"]')?.dataset.check || !document.querySelector('#notice').hidden, null, { timeout: 5000 }).catch(() => {});
    return o;
  };
  { const { p, reqs, errs } = await runSupported();
    const m = await marks(p);
    const body = reqs[0]?.body?.messages?.[1]?.content || '';
    ok('evidence: supported verdict shows exact passage and persists', m.dom === 'supported' && /Tea leaves contain caffeine/.test(m.note) && m.saved?.evidenceTileId === 'c' && m.saved?.passage === 'Tea leaves contain caffeine.' && m.saved?.evidenceSnapshot?.[0]?.id === 'c', JSON.stringify(m));
    ok('evidence: checker sees evidence tiles, not brief or instructions', /<context tile-id="c">/.test(body) && /<claim>\s*Tea has caffeine/.test(body) && !/cures every cold|Treat the goal/.test(body) && /exact|brief|instructions/i.test(reqs[0]?.body?.messages?.[0]?.content || ''), body.slice(-600));
    await p.reload(); await p.waitForSelector('.tile');
    ok('evidence: supported verdict survives reload', (await marks(p)).dom === 'supported');
    await p.fill('#brief', 'A calm short article.');
    ok('evidence: changing the brief does not stale the check', (await marks(p)).dom === 'supported');
    await p.locator('.tile[data-id="a"] textarea').pressSequentially(' More.');
    ok('evidence: editing the claim clears its verdict', (await marks(p)).dom === '' && !(await marks(p)).saved, JSON.stringify(await marks(p)));
    ok('evidence: no page errors on the evidence workflow', errs.length === 0, errs.join());
    await p.context().close(); }
  { const { p } = await runSupported();
    await p.locator('.tile[data-id="c"] textarea').pressSequentially(' Changed.');
    await p.waitForFunction(() => !document.querySelector('.tile[data-id="a"]')?.dataset.check, null, { timeout: 3000 }).catch(() => {});
    const m = await marks(p);
    ok('evidence: editing an evidence tile clears dependent checks', m.dom === '' && !m.saved, JSON.stringify(m));
    await p.context().close(); }
  { const wrongPassage = { verdict: 'supported', reason: 'Invented.', evidence: { tileId: 'c', passage: 'Tea cures every cold.', source: '' } };
    const { p } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), 'notki.writer.v1': seed }, checkRoute(wrongPassage));
    await p.click('.tile[data-id="a"] .check-btn');
    await p.waitForFunction(() => !document.querySelector('#notice').hidden, null, { timeout: 5000 }).catch(() => {});
    ok('evidence: invented passage is rejected without a mark', !(await marks(p)).dom && /exact passage/i.test(await p.textContent('#notice')), await p.textContent('#notice')); await p.context().close(); }
  { const legacy = { ...seed, tiles: seed.tiles.map(tile => tile.id === 'a' ? { ...tile, check: { verdict: 'supported', reason: 'Old result.', source: '' } } : tile) };
    const { p } = await open({ 'notki.writer.v1': legacy });
    ok('evidence: legacy checks without snapshots are dropped on load', !(await marks(p)).dom && !(await p.evaluate(() => JSON.parse(localStorage['notki.writer.v1']).tiles.find(t => t.id === 'a')?.check))); await p.context().close(); }
}

// 7g revision proposals: generated alternatives stay outside the current draft
// until the author accepts them, including the editor and old "Generate again"
// entry points.
{ const seed = { 'notki.writer.v1': { brief: 'A short article.', tiles: [{ id: 'one', text: 'Notes for this part.', context: false, draft: 'Original draft.' }] } };
  const revisionReply = text => ({ 'chat/completions': { body: sse([{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }]) } });
  { const { p, reqs, errs } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), ...seed }, revisionReply('Polished proposal.'));
    await p.click('.tile[data-id="one"] .revision-polish');
    ok('revision: Polish opens a request dialog', await p.locator('#revision-dialog').evaluate(dialog => dialog.open) && await p.isVisible('#revision-request'));
    await p.fill('#revision-request', 'Make it shorter and direct.'); await p.click('#revision-submit');
    await p.waitForFunction(() => document.querySelector('.tile[data-id="one"] .draft-proposal p')?.textContent === 'Polished proposal.', null, { timeout: 5000 }).catch(() => {});
    const proposal = await p.evaluate(() => { const tile = document.querySelector('.tile[data-id="one"]'); return { current: tile.querySelector('.draft-current p')?.textContent, proposed: tile.querySelector('.draft-proposal p')?.textContent, state: tile.dataset.proposal, saved: JSON.parse(localStorage['notki.writer.v1']).tiles[0].draft, hasProposalInStore: JSON.stringify(JSON.parse(localStorage['notki.writer.v1'])).includes('Polished proposal') }; });
    ok('revision: proposal is visible while the current draft and storage stay unchanged', proposal.proposed === 'Polished proposal.' && proposal.current === 'Original draft.' && proposal.state === 'ready' && proposal.saved === 'Original draft.' && !proposal.hasProposalInStore, JSON.stringify(proposal));
    ok('revision: request and current draft are sent to the model', /Make it shorter and direct/.test(reqs[0]?.body?.messages?.[1]?.content || '') && /Original draft/.test(reqs[0]?.body?.messages?.[1]?.content || ''), reqs[0]?.body?.messages?.[1]?.content?.slice(-500));
    await p.click('.tile[data-id="one"] .proposal-accept');
    ok('revision: accepting commits only the proposed text', await p.evaluate(() => JSON.parse(localStorage['notki.writer.v1']).tiles[0].draft) === 'Polished proposal.' && !(await p.locator('.tile[data-id="one"] .draft-proposal').count()));
    ok('revision: no page errors after accept', errs.length === 0, errs.join()); await p.context().close(); }
  { const { p } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), ...seed }, revisionReply('Alternative proposal.'));
    await p.click('.tile[data-id="one"] .revision-alternative');
    await p.waitForFunction(() => document.querySelector('.tile[data-id="one"] .draft-proposal p')?.textContent === 'Alternative proposal.', null, { timeout: 5000 }).catch(() => {});
    await p.click('.tile[data-id="one"] .proposal-reject');
    ok('revision: reject removes the proposal and keeps the draft', await p.evaluate(() => { const t = document.querySelector('.tile[data-id="one"]'); return !t.querySelector('.draft-proposal') && t.querySelector('.draft-current p')?.textContent === 'Original draft.' && JSON.parse(localStorage['notki.writer.v1']).tiles[0].draft === 'Original draft.'; })); await p.context().close(); }
  { const { p } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), ...seed }, revisionReply('Generate-again proposal.'));
    await p.click('.tile[data-id="one"] .act >> nth=0');
    await p.waitForFunction(() => document.querySelector('.tile[data-id="one"] .draft-proposal p')?.textContent === 'Generate-again proposal.', null, { timeout: 5000 }).catch(() => {});
    ok('revision: Generate again follows the proposal path instead of overwriting', await p.evaluate(() => { const t = document.querySelector('.tile[data-id="one"]'); return t.querySelector('.draft-current p')?.textContent === 'Original draft.' && t.dataset.proposal === 'ready'; })); await p.context().close(); }
  { const { p } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), ...seed }, revisionReply('Editor proposal.'));
    await p.click('.tile[data-id="one"] .expand'); await p.click('#editor-draft .revision-alternative');
    await p.waitForFunction(() => document.querySelector('#editor-draft .draft-proposal p')?.textContent === 'Editor proposal.', null, { timeout: 5000 }).catch(() => {});
    await p.click('#editor-draft .proposal-accept');
    ok('revision: editor accepts a proposal without closing the editor', await p.inputValue('#editor-text') === 'Notes for this part.' && await p.locator('#editor-draft .draft-current p').textContent() === 'Editor proposal.'); await p.keyboard.press('Escape'); await p.context().close(); }
  { const { p } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), ...seed }, { 'chat/completions': { status: 500, type: 'application/json', body: JSON.stringify({ error: { message: 'temporary failure' } }) } });
    await p.click('.tile[data-id="one"] .revision-alternative');
    await p.waitForFunction(() => !document.querySelector('#notice').hidden, null, { timeout: 5000 }).catch(() => {});
    ok('revision: failed proposal leaves the current draft untouched', /OpenRouter error 500|temporary failure/.test(await p.textContent('#notice')) && await p.locator('.tile[data-id="one"] .draft-proposal').count() === 0 && await p.locator('.tile[data-id="one"] .draft-current p').textContent() === 'Original draft.'); await p.context().close(); }
}

// 7h output language: explicit choices persist and win over source-language
// hints, while Auto follows an article-language request in the brief.
{ const route = { 'chat/completions': { body: sse([{ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }] }]) } };
  const seed = { ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), 'notki.writer.v1': { brief: 'Write the article in English, using Polish-language sources.', outputLanguage: 'auto', customLanguage: '', tiles: [{ id: 'lang', text: 'Krótka notatka o herbacie.', context: false, draft: '' }] } };
  { const { p, reqs } = await open(seed, route);
    ok('language: selector sits in the settings dialog, not on the page', await p.locator('#settings #output-language').count() === 1 && !(await p.isVisible('#output-language')));
    ok('language: selector has Auto, Polish, English and Other', (await p.locator('#output-language option').evaluateAll(options => options.map(option => option.value))).join(',') === 'auto,polish,english,other');
    ok('language: Auto resolves the article language from the brief, not its sources', (await p.getAttribute('body', 'data-resolved-output-language')) === 'english');
    await p.click('#open-settings'); await p.selectOption('#output-language', 'other');
    ok('language: Other with no language says what to enter, inside the dialog', await p.isVisible('#language-note') && /Enter the language/.test(await p.textContent('#language-note')));
    await p.fill('#custom-language', 'Welsh');
    ok('language: custom language field appears and is saved', await p.isVisible('#custom-language') && (await p.evaluate(() => JSON.parse(localStorage['notki.writer.v1']).customLanguage)) === 'Welsh');
    await p.reload(); await p.waitForSelector('.tile');
    ok('language: explicit choice and custom value survive reload', (await p.getAttribute('body', 'data-output-language')) === 'other' && await p.inputValue('#custom-language') === 'Welsh');
    await p.fill('.tile textarea', 'Krótka notatka o herbacie.'); await p.click('.tile[data-id="lang"] .act >> nth=0');
    await p.waitForFunction(() => document.querySelector('.tile[data-id="lang"] .draft p')?.textContent === 'Done', null, { timeout: 5000 }).catch(() => {});
    ok('language: custom output language is present in the writing instruction', /Output language: Welsh/.test(reqs.at(-1)?.body?.messages?.[0]?.content || ''), reqs.at(-1)?.body?.messages?.[0]?.content?.slice(-250)); await p.context().close(); }
  { const { p, reqs } = await open({ ...seed, 'notki.writer.v1': { ...seed['notki.writer.v1'], outputLanguage: 'other' } }, route);
    await p.click('#generate-all');
    await p.waitForFunction(() => document.querySelector('#settings').open, null, { timeout: 5000 }).catch(() => {});
    const gate = await p.evaluate(() => ({ open: document.querySelector('#settings').open, focus: document.activeElement?.id, notice: document.querySelector('#notice').textContent }));
    ok('language: a blank Other opens the settings on the language field and sends nothing', gate.open && gate.focus === 'custom-language' && /custom output language in Settings/.test(gate.notice) && reqs.length === 0, JSON.stringify({ gate, reqs: reqs.length }));
    await p.context().close(); }
  { const { p, reqs } = await open(seed, route);
    await p.fill('.tile textarea', 'Krótka notatka o herbacie.'); await p.click('.tile[data-id="lang"] .act >> nth=0');
    await p.waitForFunction(() => document.querySelector('.tile[data-id="lang"] .draft p')?.textContent === 'Done', null, { timeout: 5000 }).catch(() => {});
    const system = reqs[0]?.body?.messages?.[0]?.content || '';
    ok('language: Auto follows English article instructions over Polish source notes', /Output language: English/.test(system) && !/Humanizer PL/.test(system), system.slice(-400)); await p.context().close(); }
}

// 7c number in the tile head, per-tile settings with own instructions
{ const tiles = [{ id: 'a', text: 'First.', context: false, draft: '' }, { id: 'b', text: 'Second.', context: false, draft: '' }];
  const { p, reqs, errs } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), 'notki.writer.v1': { brief: '', tiles } }, { 'chat/completions': { body: sse([{ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }] }]) } });
  await p.click('.tile[data-id="b"] .tile-head .badge-btn');
  await p.fill('.tile-head .num-input', '1'); await p.keyboard.press('Enter');
  ok('number: changed from the badge in the tile head', await p.evaluate(() => [...document.querySelectorAll('.tile')].map(t => t.dataset.id + ':' + t.querySelector('.badge').textContent).join()) === 'b:Part 1,a:Part 2');
  ok('number: no number control left in the bottom row', await p.evaluate(() => !document.querySelector('.tile-actions .num, .tile-actions .num-input') && document.querySelector('.tile-actions .act:nth-child(4)').textContent === 'Settings'));
  await p.click('.tile[data-id="a"] .tile-prefs');
  ok('tile settings: opens with the part in its title', await p.evaluate(() => document.querySelector('#tile-settings').open && document.querySelector('#tile-settings-title').textContent === 'Part 2 settings'));
  await p.fill('#tile-prompt', 'Three sentences only.'); await p.click('#tile-settings .btn-primary');
  await p.waitForFunction(() => document.querySelector('.tile[data-id="a"]').dataset.hasPrompt === 'true', null, { timeout: 3000 }).catch(() => {});
  ok('tile settings: instructions saved and flagged on the tile', await p.evaluate(() => { const t = document.querySelector('.tile[data-id="a"]'); return t.dataset.hasPrompt === 'true' && t.querySelector('.tile-prefs').getAttribute('aria-pressed') === 'true' && document.querySelector('.tile[data-id="b"]').dataset.hasPrompt === 'false' && JSON.parse(localStorage['notki.writer.v1']).tiles[1].prompt === 'Three sentences only.'; }));
  await p.click('.tile[data-id="a"] .act >> nth=0');
  await p.waitForFunction(() => document.querySelector('.draft p')?.textContent, null, { timeout: 5000 }).catch(() => {});
  const sent = reqs[0]?.body.messages[1].content || '';
  ok('tile settings: instructions go to the model with that part only', /<part number="2">\s*<notes>\s*First\.\s*<\/notes>\s*<instructions>\s*Three sentences only\./.test(sent) && sent.match(/<instructions>/g).length === 1, sent.slice(0, 400));
  await p.click('#undo'); await p.click('#undo');
  ok('tile settings: undo removes the instructions; no page errors', await p.evaluate(() => document.querySelector('.tile[data-id="a"]').dataset.hasPrompt) === 'false' && errs.length === 0, errs.join());
  await p.context().close(); }

// 7d clear the workspace: save in browser / to disk / drop, reopen
{ const tiles = [{ id: 'a', text: 'First note.', context: false, draft: '', prompt: 'Short.', check: { verdict: 'supported', reason: 'r', evidenceTileId: 'c', passage: 'Background.', source: '', claim: 'First note.', evidenceSnapshot: [{ id: 'c', text: 'Background.' }], evidenceMark: evidenceMarkFor([{ id: 'c', text: 'Background.' }]) } }, { id: 'c', text: 'Background.', context: true, draft: '' }];
  const { p, errs } = await open({ 'notki.writer.v1': { brief: 'An essay on tea', tiles } });
  const ws = () => p.evaluate(() => ({ tiles: [...document.querySelectorAll('.tile textarea')].map(t => t.value), brief: document.querySelector('#brief').value, open: document.querySelector('#clear-dialog').open }));
  await p.click('#clear');
  ok('clear: asks before clearing, three choices and cancel', await p.evaluate(() => document.querySelector('#clear-dialog').open && ['#clear-browser', '#clear-disk', '#clear-drop'].every(s => !document.querySelector(s).hidden)));
  await p.click('#clear-dialog [value="close"]');
  ok('clear: cancel keeps the work', (await ws()).tiles.length === 2);
  await p.click('#clear'); await p.click('#clear-browser');
  let w = await ws();
  ok('clear: save in browser empties the workspace', w.tiles.join() === '' && w.tiles.length === 1 && w.brief === '' && !w.open, JSON.stringify(w));
  await p.reload(); await p.waitForSelector('.tile');
  await p.click('#clear');
  ok('clear: empty workspace offers only the kept piece', await p.evaluate(() => document.querySelector('#clear-browser').hidden && document.querySelector('.saved-name')?.textContent === 'An essay on tea'));
  await p.click('.saved-item .link-btn >> nth=0');
  w = await ws();
  ok('clear: kept piece reopens with tiles, brief, instructions and check', w.tiles.join('|') === 'First note.|Background.' && w.brief === 'An essay on tea' && await p.evaluate(() => { const t = document.querySelector('.tile'); return t.dataset.hasPrompt === 'true' && t.dataset.check === 'supported' && document.querySelectorAll('.tile.is-context').length === 1; }), JSON.stringify(w));
  await p.click('#clear');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#clear-disk')]);
  w = await ws();
  ok('clear: save to disk downloads a file and clears', /^writer-.*\.json$/.test(dl.suggestedFilename()) && w.tiles.join() === '' && w.brief === '', dl.suggestedFilename());
  await p.click('#undo');
  w = await ws();
  ok('clear: undo brings the tiles and the brief back', w.tiles.length === 2 && w.brief === 'An essay on tea', JSON.stringify(w));
  // unsaved work: Open warns first, keeps the work on "Keep", replaces it on "Open and replace"
  await p.fill('#brief', 'A different essay');
  await p.click('#clear'); await p.click('.saved-item .link-btn >> nth=0');
  w = await ws();
  ok('open: unsaved work brings a warning and nothing is replaced yet', w.open && w.brief === 'A different essay' && await p.evaluate(() => !document.querySelector('#open-warn').hidden && /An essay on tea.*has not been saved/.test(document.querySelector('#open-warn-text').textContent)), JSON.stringify(w));
  await p.click('#open-keep');
  w = await ws();
  ok('open: keeping the current work hides the warning', w.open && w.brief === 'A different essay' && await p.evaluate(() => document.querySelector('#open-warn').hidden), JSON.stringify(w));
  await p.click('.saved-item .link-btn >> nth=0'); await p.click('#open-replace');
  w = await ws();
  ok('open: replacing opens the kept piece', !w.open && w.brief === 'An essay on tea' && w.tiles.length === 2, JSON.stringify(w));
  await p.click('#clear'); await p.click('.saved-item .link-btn >> nth=0');
  w = await ws();
  ok('open: work that is already kept opens without a warning', !w.open && w.brief === 'An essay on tea', JSON.stringify(w));
  await p.click('#clear'); await p.click('#clear-drop');
  ok('clear: without saving clears; no page errors', (await ws()).tiles.join() === '' && errs.length === 0, errs.join());
  ok('clear: no piece is stored after clearing', await p.evaluate(() => !JSON.parse(localStorage['notki.writer.v1']).piece && document.querySelector('#output').hidden));
  await p.click('#clear'); await p.click('.saved-item .link-btn >> nth=1');
  ok('clear: a kept piece can be deleted', await p.evaluate(() => document.querySelector('#saved-wrap').hidden && JSON.parse(localStorage['writer.saved.v1']).length === 0));
  await p.context().close(); }

// 7e generation prompts: position, redo, check verdicts
{ const tiles = [
    { id: 'a', text: 'Tea has caffeine.', context: false, draft: '', check: { verdict: 'supported', reason: 'Stated.', evidenceTileId: 'x', passage: 'Background.', source: '', claim: 'Tea has caffeine.', evidenceSnapshot: [{ id: 'x', text: 'Background.' }], evidenceMark: evidenceMarkFor([{ id: 'x', text: 'Background.' }]) } },
    { id: 'b', text: 'Tea cures colds.', context: false, draft: 'Old draft.', check: { verdict: 'refuted', reason: 'Context says no.', evidenceTileId: 'x', passage: 'Background.', source: '', claim: 'Tea cures colds.', evidenceSnapshot: [{ id: 'x', text: 'Background.' }], evidenceMark: evidenceMarkFor([{ id: 'x', text: 'Background.' }]) } },
    { id: 'c', text: 'Drink it hot.', context: false, draft: '' },
    { id: 'x', text: 'Background.', context: true, draft: '' }];
  const { p, reqs, errs } = await open({ ...ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), 'notki.writer.v1': { brief: '', tiles } }, { 'chat/completions': { body: sse([{ choices: [{ delta: { content: 'New text' }, finish_reason: 'stop' }] }]) } });
  const gen = async id => { const before = reqs.length; await p.locator(`.tile[data-id="${id}"] .act`).first().click({ force: true }); await p.waitForFunction(id => document.querySelector(`.tile[data-id="${id}"] .draft p`)?.textContent === 'New text' && !document.querySelector(`.tile[data-id="${id}"] .icon-spin`), id, { timeout: 5000 }).catch(() => {}); return reqs[before]?.body.messages[1].content || ''; };
  const first = await gen('a');
  const beforeBlocked = reqs.length;
  await p.locator('.tile[data-id="b"] .act').first().click({ force: true });
  await p.waitForFunction(() => !document.querySelector('#notice').hidden, null, { timeout: 3000 }).catch(() => {});
  const blockedNotice = await p.textContent('#notice');
  const blockedTile = await p.evaluate(() => { const tile = document.querySelector('.tile[data-id="b"]'); return { draft: tile?.querySelector('.draft-current p')?.textContent || '', proposal: Boolean(tile?.querySelector('.draft-proposal')), check: tile?.dataset.check || '' }; });
  const afterBlocked = reqs.length;
  const mid = '';
  const last = await gen('c');
  ok('tile prompt: part n of N and the opening rule', /Write part 1 of 3\./.test(first) && /opens the article/.test(first) && !/earlier attempt/.test(first), first.slice(-700));
  ok('tile prompt: a refuted middle part cannot be generated', afterBlocked === beforeBlocked && blockedTile.draft === 'Old draft.' && !blockedTile.proposal && blockedTile.check === 'refuted', JSON.stringify({ beforeBlocked, afterBlocked, blockedNotice, blockedTile }));
  ok('tile prompt: closing rule', /Write part 3 of 3\./.test(last) && /closes the article/.test(last));
  ok('prompts carry the check verdicts with exact evidence', /<check verdict="supported" evidence-tile-id="x">Stated\.\s*<evidence-passage>Background\.<\/evidence-passage><\/check>/.test(first) && /<check verdict="refuted" evidence-tile-id="x">Context says no\./.test(first) && (first.match(/<check /g) || []).length === 2);
  ok('system prompt explains evidence checks and omissions', /<check> inside a part/.test(reqs[0].body.messages[0].content) && /refuted.*omitted/i.test(reqs[0].body.messages[0].content));
  const before = reqs.length; await p.click('#generate-all');
  await p.waitForFunction(() => document.querySelector('#output').dataset.editable === 'true' && document.querySelector('#output-text').textContent === 'New text', null, { timeout: 5000 }).catch(() => {});
  const all = reqs[before]?.body.messages[1].content || '';
  ok('piece prompt: new rules, checks included; no page errors', /Write the complete article\./.test(all) && /the notes win/.test(all) && /first line is the title as plain text/.test(all) && (all.match(/<check /g) || []).length === 2 && errs.length === 0, all.slice(-500) + errs.join());
  await p.context().close(); }

// 7f user manual: linked from the model settings, loads clean
{ const { p, errs } = await open();
  await p.click('#open-settings');
  const link = await p.evaluate(() => { const a = document.querySelector('#settings #manual-link'); return { href: a.getAttribute('href'), target: a.target, shown: a.offsetWidth > 0 }; });
  ok('manual: link in the model settings', link.href === 'manual.html' && link.target === '_blank' && link.shown, JSON.stringify(link));
  await p.goto(URL.replace('index.html', 'manual.html'));
  const m = await p.evaluate(() => ({ h1: document.querySelector('h1').textContent, sections: document.querySelectorAll('main section[id]').length, deadToc: [...document.querySelectorAll('.toc a')].filter(a => !document.querySelector(a.getAttribute('href'))).length, back: document.querySelector('.edu-header a.btn').getAttribute('href'), dash: document.body.innerText.includes('—'), text: document.body.innerText }));
  ok('manual: page has its sections, working contents links, a way back', m.h1 === 'Writer manual' && m.sections === 11 && m.deadToc === 0 && m.back === 'index.html' && !m.dash && errs.length === 0, JSON.stringify({ ...m, text: '' }));
  ok('manual: says nothing about a keyless model', !/free|no key needed|without a key|workers\.dev/i.test(m.text));
  for (const w of [390, 1440]) { await p.setViewportSize({ width: w, height: 900 }); ok(`manual: no sideways scroll at ${w}`, await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) === 0); }
  await p.screenshot({ path: screenshot('manual.png'), fullPage: false });
  await p.context().close(); }

// 8 load models: openrouter keyless; openai needs key
{ const { p, reqs } = await open(ai('openrouter', 'openai/gpt-6-luna'), { 'openrouter.ai/api/v1/models': { type: 'application/json', body: JSON.stringify({ data: [{ id: 'zeta/z-1', architecture: { output_modalities: ['text'] } }, { id: 'alpha/img', architecture: { output_modalities: ['image'] } }, { id: 'alpha/a-1', architecture: { output_modalities: ['text'] } }, { id: 'alpha/a-1:batch', architecture: { output_modalities: ['text'] } }] }) } });
  await p.click('#open-settings'); await p.click('#load-models');
  await p.waitForFunction(() => /models available/.test(document.querySelector('#models-status').textContent), null, { timeout: 5000 }).catch(() => {});
  const opts = await p.locator('#model option').allTextContents();
  ok('openrouter list loads without key, text models only', opts.includes('zeta/z-1') && opts.includes('alpha/a-1') && !opts.includes('alpha/img') && !reqs[0].headers.authorization, opts.join());
  await p.selectOption('#model', 'zeta/z-1');
  ok('openrouter list leaves out :batch entries (Batch API only)', !opts.some(o => o.endsWith(':batch')), opts.join());
  ok('loaded model selectable', (await p.evaluate(() => document.body.dataset.model)) === 'zeta/z-1');
  await p.selectOption('#provider', 'openai'); const n = reqs.length; await p.click('#load-models');
  ok('openai list asks for key first', /Add your OpenAI API key/.test(await p.textContent('#models-status')) && reqs.length === n);
  await p.context().close(); }

// 9 keyless model through the proxy
{ const { p, reqs, data } = await open(ai('gemini', 'gemini-3.5-flash-lite', { gemini: 'AIzaFAKEstored' }), { [WORKER]: { type: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'Proxy text' }, finish_reason: 'stop' }] }) } });
  const r = await generate(p);
  ok('proxy model runs even with a stored key', r.draft === 'Proxy text' && reqs.length === 1 && reqs[0].url.includes(WORKER) && reqs[0].body.model === 'gemini-3.5-flash-lite' && reqs[0].body.messages[0].role === 'user' && !JSON.stringify(reqs[0]).includes('AIzaFAKEstored'), JSON.stringify(r));
  await p.context().close(); }
{ const { p, reqs, data } = await open(ai('gemini', 'gemini-3.5-flash-lite'), { [WORKER]: { status: 500, type: 'application/json', body: JSON.stringify({ error: `boom at https://${WORKER}/` }) } });
  ok('no keys: has-key true for that model', (await data()).hasKey === 'true');
  const r = await generate(p);
  ok('proxy failure: generic text, no gate', r.notice === 'The model did not answer. Try again.' && !(await p.locator('#settings').evaluate(d => d.open)), r.notice);
  await p.click('#open-settings');
  ok('key box still visible', await p.isVisible('#api-key'));
  const txt = (await p.evaluate(() => [document.querySelector('#settings').innerText, document.querySelector('#notice').innerText, document.querySelector('#open-settings').innerText + document.querySelector('#open-settings').title, [...document.querySelectorAll('#settings [placeholder],#settings [title]')].map(e => (e.placeholder || '') + (e.title || '')).join(' ')].join(' '))).toLowerCase();
  ok('picker text has no giveaway', !/free|darmow|bez klucza|no key|workers\.dev/.test(txt), txt);
  await p.screenshot({ path: screenshot('proxy.png') });
  await p.context().close(); }

// 10 original behaviour: add tile, undo, generate-all
{ const { p, errs } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), { 'chat/completions': { body: sse([{ choices: [{ delta: { content: '# Title\n\nBody' }, finish_reason: 'stop' }] }]) } });
  await p.click('.add-tile'); ok('add tile still works', await p.locator('.tile').count() === 2);
  await p.click('#undo'); ok('undo still works', await p.locator('.tile').count() === 1);
  await p.fill('.tile textarea', 'notes'); await p.click('#generate-all');
  await p.waitForFunction(() => document.querySelector('#output-text').textContent.includes('Body'), null, { timeout: 5000 }).catch(() => {});
  ok('generate piece still works', (await p.textContent('#output-text')).includes('Body') && errs.length === 0, errs.join());
  await p.waitForFunction(() => document.querySelector('#output').dataset.editable === 'true', null, { timeout: 5000 }).catch(() => {});
  const tilesBefore = await p.locator('.tile').count();
  await p.click('#output-text'); await p.keyboard.press('Control+End'); await p.keyboard.type(' EDITED');
  await p.click('#piece-to-tile');
  const made = await p.evaluate(() => [...document.querySelectorAll('.tile textarea')].at(-1).value);
  ok('piece: editable in place, and the edited text becomes a new tile', await p.locator('.tile').count() === tilesBefore + 1 && made.includes('Body') && made.endsWith('EDITED'), made);
  await p.click('#undo');
  ok('piece: undo removes the made tile', await p.locator('.tile').count() === tilesBefore);
  const edited = await p.evaluate(() => document.querySelector('#output-text').innerText);
  await p.reload(); await p.waitForSelector('.tile');
  ok('piece: kept across a reload with its edits, still editable', await p.evaluate(() => !document.querySelector('#output').hidden && document.querySelector('#output').dataset.editable === 'true' && document.querySelector('#output-text').innerText) === edited && edited.endsWith('EDITED'), edited);
  await p.context().close(); }

// 11 fixed tile size + floating editor
{ const { p, errs, reqs } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), { 'chat/completions': { body: sse([{ choices: [{ delta: { content: 'Drafted part' }, finish_reason: 'stop' }] }]) } });
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.waitForFunction(() => document.documentElement.classList.contains('app-ready'));
  const h0 = await p.locator('.tile').first().evaluate(e => e.offsetHeight);
  await p.fill('.tile textarea', Array(80).fill('A long line of notes.').join('\n'));
  const h1 = await p.locator('.tile').first().evaluate(e => e.offsetHeight);
  ok('tile keeps its size with long text', h0 === h1 && h0 === 300, `${h0} ${h1}`);
  ok('tile text still editable in place and scrolls', await p.locator('.tile textarea').evaluate(e => e.scrollHeight > e.clientHeight && !e.readOnly));
  const pos = await p.locator('.tile').first().evaluate(t => { const b = t.querySelector('.expand').getBoundingClientRect(), r = t.getBoundingClientRect(); return { right: r.right - b.right, top: b.top - r.top }; });
  ok('maximise button in the top right corner', pos.right < 60 && pos.top < 20, JSON.stringify(pos));
  await p.click('.tile .expand');
  ok('editor opens as a floating window with the text', await p.locator('#editor').evaluate(d => d.open && d.matches(':modal')) && (await p.inputValue('#editor-text')).startsWith('A long line'));
  const box = await p.locator('#editor').boundingBox();
  ok('editor is large', box.width >= 880 && box.height >= 700, JSON.stringify(box));
  await p.fill('#editor-text', 'Edited in the big window');
  ok('typing in the editor updates the tile state', await p.evaluate(() => JSON.parse(localStorage.getItem('notki.writer.v1')).tiles[0].text) === 'Edited in the big window');
  await p.click('#editor-generate');
  await p.waitForFunction(() => document.querySelector('#editor-draft .draft p')?.textContent === 'Drafted part', null, { timeout: 5000 }).catch(() => {});
  ok('generate from the editor shows the draft there', await p.locator('#editor-draft .draft p').textContent() === 'Drafted part' && reqs.length === 1);
  await p.screenshot({ path: screenshot('editor.png') });
  await p.click('#editor-draft .link-btn >> nth=0');
  ok('"Use as text" updates the editor text', await p.inputValue('#editor-text') === 'Drafted part');
  await p.keyboard.press('Escape');
  // the dialog's close event (which re-renders the tiles) fires a task later
  await p.waitForFunction(() => !document.querySelector('#editor').open && document.querySelector('.tile textarea').value === 'Drafted part', null, { timeout: 3000 }).catch(() => {});
  ok('closing returns to the tile with the new text, same size', !(await p.locator('#editor').evaluate(d => d.open)) && await p.inputValue('.tile textarea') === 'Drafted part' && await p.locator('.tile').first().evaluate(e => e.offsetHeight) === 300);
  await p.click('.tile .act >> nth=2'); await p.click('.tile .expand');
  ok('context tile opens too, without Generate', await p.textContent('#editor-badge') === 'Context' && await p.isHidden('#editor-generate'));
  await p.click('#editor .btn-primary');
  ok('no page errors (editor)', errs.length === 0, errs.join());
  // layout checks
  await p.click('.add-tile'); await p.fill('.tile >> nth=1 >> textarea', 'Second tile');
  await p.screenshot({ path: screenshot('1440.png'), fullPage: true });
  for (const w of [1920, 1440, 1280, 1024, 800, 390]) {
    await p.setViewportSize({ width: w, height: 900 });
    const t = await p.evaluate(() => { const e = document.querySelector('.edu-app-title'); return { cut: e.scrollWidth > e.clientWidth, over: document.documentElement.scrollWidth - innerWidth }; });
    ok(`width ${w}: title whole, bar fits`, !t.cut && t.over === 0, JSON.stringify(t));
  }
  for (const [w, want] of [[1920, 288], [390, 16]]) {
    await p.setViewportSize({ width: w, height: 900 });
    const m = await p.evaluate(() => ({ left: Math.round(document.querySelector('.field').getBoundingClientRect().left), over: document.documentElement.scrollWidth - innerWidth, sticky: 'sticky', btn: document.querySelector('#generate-all').closest('.edu-header') ? 1 : 0, head: getComputedStyle(document.querySelector('.edu-header')).position }));
    ok(`width ${w}: left edge ${want}px, no horizontal scroll`, m.left === want && m.over === 0 && m.sticky === 'sticky' && m.head === 'static', JSON.stringify(m));
    if (w === 390) await p.screenshot({ path: screenshot('390.png') });
  }
  const fonts = await p.evaluate(() => [getComputedStyle(document.querySelector('.edu-app-title')).fontFamily, getComputedStyle(document.querySelector('.field')).fontFamily, getComputedStyle(document.querySelector('.badge')).fontFamily].join('|'));
  ok('three fonts', /Outfit/.test(fonts) && /IBM Plex Sans/.test(fonts) && /Roboto Mono/.test(fonts), fonts);
  const colours = await p.evaluate(() => { const bad = new Set(); for (const e of document.querySelectorAll('body *')) { const cs = getComputedStyle(e); for (const v of [cs.color, cs.backgroundColor, cs.borderTopColor]) { const m = v.match(/[\d.]+/g); if (m && !(m[0] === m[1] && m[1] === m[2])) bad.add(v); } } return [...bad]; });
  ok('every computed colour is a grey', colours.length === 0, colours.join(' '));
  await p.context().close(); }

// 12 humanizer-pl on Polish pieces
{ const reply = 'Tytuł\n\nPowiedziała „dość" i wyszła — bez słowa. Kod `a - b` i https://x.pl/a-b zostają. To - jak widać - działa.';
  const routes = { 'chat/completions': { body: sse([{ choices: [{ delta: { content: reply.slice(0, 30) } }] }, { choices: [{ delta: { content: reply.slice(30) }, finish_reason: 'stop' }] }]) } };
  const run = async (text, brief = '', off = false) => {
    const { p, reqs, errs } = await open(ai('openrouter', 'openai/gpt-6-luna', { openrouter: 'sk-or-FAKEr' }), routes);
    if (off) { await p.click('#open-settings'); await p.uncheck('#humanize'); await p.click('#close-settings'); }
    await p.fill('#brief', brief); await p.fill('.tile textarea', text); await p.click('#generate-all');
    await p.waitForFunction(() => document.querySelector('#output-text').textContent.includes('działa') && !document.querySelector('#generate-all').textContent.includes('Stop'), null, { timeout: 5000 }).catch(() => {});
    const r = { sys: reqs[0]?.body.messages[0].content || '', out: await p.textContent('#output-text'), flag: await p.getAttribute('#output', 'data-humanized'), note: await p.isVisible('#piece-note'), errs, p };
    return r; };
  const PL = 'Notatki o herbacie: zaparzyć ją w gorącej wodzie, żeby była mocna. Później dodać cytrynę i miód, jeśli ktoś lubi słodką.';
  let r = await run(PL);
  ok('polish tiles: skill sent in the system prompt', r.sys.includes('Humanizer PL') && r.sys.includes('Tryb osadzony') && r.sys.startsWith('You are working inside Writer') && r.sys.length > 30000, String(r.sys.length));
  ok('polish piece: punctuation fixed, code and link untouched', r.out === 'Tytuł\n\nPowiedziała „dość” i wyszła – bez słowa. Kod `a - b` i https://x.pl/a-b zostają. To – jak widać – działa.', r.out);
  ok('polish piece: flagged and noted', r.flag === 'true' && r.note && r.errs.length === 0, r.flag + r.errs.join());
  await r.p.reload(); await r.p.waitForSelector('.tile');
  ok('polish piece: flag and note survive a reload', await r.p.getAttribute('#output', 'data-humanized') === 'true' && await r.p.isVisible('#piece-note') && (await r.p.textContent('#output-text')).includes('działa')); await r.p.click('#open-settings');
  ok('setting is on by default', await r.p.isChecked('#humanize')); await r.p.context().close();
  r = await run('Notes about tea: brew it in hot water so that it is strong. Later add lemon and honey.');
  ok('english tiles: no skill, text untouched', !r.sys.includes('Humanizer PL') && r.out.includes('„dość"') && r.out.includes('—') && r.flag === 'false' && !r.note, r.out); await r.p.context().close();
  r = await run(PL, 'A short piece in English');
  ok('polish tiles but brief asks for English: no skill', !r.sys.includes('Humanizer PL') && r.flag === 'false'); await r.p.context().close();
  r = await run('Notes about tea, brew it hot.', 'Krótki tekst po polsku');
  ok('english tiles but brief asks for Polish: skill used', r.sys.includes('Humanizer PL') && r.flag === 'true'); await r.p.context().close();
  r = await run(PL, '', true);
  ok('switched off in settings: no skill', !r.sys.includes('Humanizer PL') && r.flag === 'false' && r.out.includes('—'));
  await r.p.reload(); await r.p.waitForSelector('.tile'); await r.p.click('#open-settings');
  ok('switch-off persists', !(await r.p.isChecked('#humanize'))); await r.p.context().close(); }
{ const { p, reqs } = await open(ai('claude', 'claude-haiku-5-5', { claude: 'sk-ant-FAKEc' }), { 'v1/messages': { body: sse([{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Szkic części — gotowy.' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }]) } });
  const r = await generate(p, 'Notatki o herbacie: zaparzyć ją w gorącej wodzie, żeby była mocna.');
  ok('polish tile Generate: skill in the system prompt, punctuation fixed', reqs[0].body.system.includes('Humanizer PL') && r.draft === 'Szkic części – gotowy.' && await p.evaluate(() => JSON.parse(localStorage['notki.writer.v1']).tiles[0].draft) === 'Szkic części – gotowy.', r.draft);
  await p.click('#open-settings'); await p.uncheck('#humanize'); await p.click('#close-settings');
  await p.fill('.tile textarea', 'Notatki o herbacie: zaparzyć ją w gorącej wodzie, żeby była mocna.');
  await p.locator('.tile .act').first().click();
  await p.waitForFunction(() => document.querySelector('.tile .draft-proposal p')?.textContent === 'Szkic części — gotowy.', null, { timeout: 5000 }).catch(() => {});
  ok('polish tile Generate with the rules off: proposes without a punctuation fix', !reqs[1].body.system.includes('Humanizer PL') && await p.textContent('.tile .draft-current p') === 'Szkic części – gotowy.' && await p.textContent('.tile .draft-proposal p') === 'Szkic części — gotowy.', await p.textContent('.tile .draft-proposal p')); await p.context().close(); }

console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
