import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const playwrightCandidates = [
  process.env.PLAYWRIGHT_MODULE,
  '/home/andrzey/.hermes/hermes-office/node_modules/playwright/index.mjs',
  '/home/andrzey/.hermes/hermes-agent/node_modules/playwright/index.mjs',
  'playwright',
].filter(Boolean);
let chromium;
for (const candidate of playwrightCandidates) {
  try {
    ({ chromium } = await import(existsSync(candidate) ? pathToFileURL(candidate).href : candidate));
    break;
  } catch { /* try the next local installation */ }
}
if (!chromium) throw new Error('Playwright not found. Set PLAYWRIGHT_MODULE to its index.mjs.');

const PAGE = new URL('../writer/index.html', import.meta.url).href;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-crashpad', '--disable-gpu'],
});

const sse = events => events.map(event => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join('');
const ai = { 'writer.ai.v1': { provider: 'openrouter', model: 'openai/gpt-6-luna', keys: { openrouter: 'sk-or-FAKE', openai: '', gemini: '', claude: '' } } };
const workspace = (draft = 'Original draft.') => ({
  'notki.writer.v1': { brief: 'Krótki tekst po polsku.', humanize: false, tiles: [{ id: 'one', text: 'Notatki do części.', context: false, draft }] },
});

async function open(seed, response) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const requests = [];
  await page.addInitScript(seed => {
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, JSON.stringify(value));
  }, { ...ai, ...seed });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('https://openrouter.ai/')) {
      requests.push(route.request().postDataJSON?.() || null);
      return (async () => {
        if (response.delay) await new Promise(resolveDelay => setTimeout(resolveDelay, response.delay));
        return route.fulfill({
          status: response.status || 200,
          contentType: response.contentType || 'text/event-stream',
          body: response.body,
          headers: { 'access-control-allow-origin': '*' },
        });
      })();
    }
    if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('about:')) return route.continue();
    return route.abort();
  });
  await page.goto(PAGE);
  await page.waitForSelector('.tile');
  return { context, page, requests };
}

async function waitForProposal(page, expected) {
  await page.waitForFunction(text => document.querySelector('.draft-proposal p')?.textContent === text, expected);
}

try {
{
  const { context, page, requests } = await open(workspace(), { body: sse([
    { choices: [{ delta: { content: 'Wersja po korekcie.', }, finish_reason: 'stop' }] },
  ]) });
  await page.click('.revision-polish');
  assert.equal(await page.locator('#revision-dialog').evaluate(dialog => dialog.open), true, 'polish opens a dialog');
  await page.fill('#revision-request', 'Skróć i zachowaj sens.');
  await page.click('#revision-submit');
  await waitForProposal(page, 'Wersja po korekcie.');
  assert.equal(await page.locator('.draft-current p').textContent(), 'Original draft.');
  assert.equal(await page.locator('.draft-proposal p').textContent(), 'Wersja po korekcie.');
  assert.equal(await page.locator('.tile').getAttribute('data-proposal'), 'ready');
  assert.match(requests[0].messages[1].content, /Skróć i zachowaj sens/);
  assert.match(requests[0].messages[1].content, /<draft>\s*Original draft\./);
  await page.click('.proposal-accept');
  assert.equal(await page.locator('.draft p').textContent(), 'Wersja po korekcie.');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage['notki.writer.v1']).tiles[0].draft), 'Wersja po korekcie.');
  await context.close();
}

{
  const { context, page, requests } = await open(workspace(), { body: sse([
    { choices: [{ delta: { content: 'Inna wersja.', }, finish_reason: 'stop' }] },
  ]) });
  await page.click('.revision-alternative');
  await waitForProposal(page, 'Inna wersja.');
  assert.match(requests[0].messages[1].content, /clearly different version/i);
  await page.click('.proposal-reject');
  assert.equal(await page.locator('.draft p').textContent(), 'Original draft.');
  assert.equal(await page.locator('.draft-proposal').count(), 0);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage['notki.writer.v1']).tiles[0].draft), 'Original draft.');
  await context.close();
}

{
  const { context, page } = await open(workspace(), { body: sse([
    { choices: [{ delta: { content: 'Stara propozycja.', }, finish_reason: 'stop' }] },
  ]) });
  await page.click('.revision-alternative');
  await waitForProposal(page, 'Stara propozycja.');
  await page.fill('.tile textarea', 'Zmienione notatki.');
  await page.click('.proposal-accept');
  assert.equal(await page.locator('.draft p').textContent(), 'Original draft.');
  assert.equal(await page.locator('.draft-proposal').count(), 0);
  assert.match(await page.locator('#notice').textContent(), /out of date/i);
  await context.close();
}

{
  const { context, page } = await open(workspace(), { delay: 300, body: sse([
    { choices: [{ delta: { content: 'Powolna propozycja.', }, finish_reason: 'stop' }] },
  ]) });
  await page.click('.revision-alternative');
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.proposal === 'working');
  await page.click('.tile .proposal-stop');
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.proposal === '');
  assert.equal(await page.locator('.draft p').textContent(), 'Original draft.');
  assert.equal(await page.locator('.draft-proposal').count(), 0);
  await context.close();
}

{
  const { context, page } = await open(workspace(), { delay: 100, body: sse([
    { choices: [{ delta: { content: 'Nieaktualna propozycja.', }, finish_reason: 'stop' }] },
  ]) });
  await page.click('.revision-alternative');
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.proposal === 'working');
  await page.fill('.tile textarea', 'Notatki zmienione podczas generowania.');
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.proposal === '');
  assert.equal(await page.locator('.draft p').textContent(), 'Original draft.');
  assert.equal(await page.locator('.draft-proposal').count(), 0);
  await context.close();
}

{
  const { context, page } = await open(workspace(), { status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'failed' } }) });
  await page.click('.revision-alternative');
  await page.waitForFunction(() => !document.querySelector('#notice').hidden);
  assert.match(await page.locator('#notice').textContent(), /error|failed/i);
  assert.equal(await page.locator('.draft p').textContent(), 'Original draft.');
  assert.equal(await page.locator('.draft-proposal').count(), 0);
  await context.close();
}

{
  const { context, page } = await open(workspace(), { body: sse([
    { choices: [{ delta: { content: 'Wersja w edytorze.', }, finish_reason: 'stop' }] },
  ]) });
  await page.click('.tile .expand');
  await page.click('#editor-draft .revision-polish');
  assert.equal(await page.locator('#revision-dialog').evaluate(dialog => dialog.open), true);
  await page.click('#revision-cancel');
  await page.waitForFunction(() => !document.querySelector('#revision-dialog').open);
  assert.equal(await page.locator('#editor').evaluate(dialog => dialog.open), true, 'cancelling the revision keeps the editor open');
  await page.click('#editor-draft .revision-alternative');
  await waitForProposal(page, 'Wersja w edytorze.');
  assert.equal(await page.locator('#editor-draft .draft-current p').textContent(), 'Original draft.');
  assert.equal(await page.locator('#editor-draft .draft-proposal p').textContent(), 'Wersja w edytorze.');
  await page.click('#editor-draft .proposal-accept');
  assert.equal(await page.locator('#editor-draft .draft p').textContent(), 'Wersja w edytorze.');
  assert.equal(await page.locator('#editor').evaluate(dialog => dialog.open), true, 'accepting a proposal keeps the editor open');
  await context.close();
}

}
finally {
  await browser.close();
}
console.log('revision tests passed');
