'use strict';
// Writer: tiles of notes -> AI-assisted article. No build step, no dependencies.
// Talks to the chosen provider straight from the browser with the user's own key.

// ─── AI catalogue ───
// One entry per provider. Model IDs here are a short starting list; "Load models"
// in Settings reads the provider's own models endpoint for the full, current one.
const AI_CATALOG = {
  defaultProvider: 'openai',
  providers: {
    openai: {
      label: 'OpenAI',
      models: ['gpt-6.1-sol', 'gpt-6-luna'],
      defaultModel: 'gpt-6-luna',
      keyPlaceholder: 'sk-…',
      keyPattern: /^sk-(?!ant-|or-)/, // keeps Claude and OpenRouter keys out
      keyUrl: 'https://platform.openai.com/api-keys',
      host: 'api.openai.com',
    },
    gemini: {
      label: 'Gemini',
      models: ['gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'],
      defaultModel: 'gemini-3.6-flash',
      keyPlaceholder: 'AIza…',
      keyPattern: /^AIza/,
      keyUrl: 'https://aistudio.google.com/apikey',
      host: 'generativelanguage.googleapis.com',
    },
    claude: {
      label: 'Claude',
      models: ['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
      defaultModel: 'claude-opus-5-5',
      keyPlaceholder: 'sk-ant-…',
      keyPattern: /^sk-ant-/,
      keyUrl: 'https://platform.claude.com/settings/keys',
      host: 'api.anthropic.com',
    },
    openrouter: {
      label: 'OpenRouter',
      models: [
        'openai/gpt-6-luna', 'openai/gpt-6.2-sol', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-opus-5.5',
        'google/gemini-3.6-flash', 'deepseek/deepseek-v4-pro', 'mistralai/mistral-large-4-0', 'openrouter/auto',
      ],
      defaultModel: 'openai/gpt-6-luna',
      keyPlaceholder: 'sk-or-…',
      keyPattern: /^sk-or-/,
      keyUrl: 'https://openrouter.ai/settings/keys',
      host: 'openrouter.ai',
    },
  },
};
const PROVIDER_IDS = Object.keys(AI_CATALOG.providers);
const PROXY_URL = 'https://agent.andrzey-jankowski.workers.dev/';
const FREE_MODELS = { gemini: ['gemini-3.5-flash-lite'] };
const PROXY_ERRORS = {
  failed: 'The model did not answer. Try again.',
  blocked: 'The model declined this request. Try rephrasing the tile.',
};
const isFreeModel = (provider, model) => (FREE_MODELS[provider] || []).includes(model);

const STORE = 'notki.writer.v1';
const LS_AI = 'writer.ai.v1';
const CUSTOM_MODEL = '__custom__';
const CLAUDE_FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5']);
const SPLIT_SCHEMA = {
  type: 'object',
  properties: { tiles: { type: 'array', items: { type: 'string' } } },
  required: ['tiles'],
  additionalProperties: false,
};

const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['supported', 'refuted', 'undecided'] },
    reason: { type: 'string' },
    source: { type: 'string' },
  },
  required: ['verdict', 'reason', 'source'],
  additionalProperties: false,
};
const CHECK_SYSTEM = `You check one claim from an author's notes against the context the author collected.
Judge only from that context: your own knowledge does not count as evidence.
- "supported": the context states or directly implies the claim.
- "refuted": the context contradicts the claim.
- "undecided": the context does not settle it either way.
Give the reason in one short sentence, in the language of the claim.
If the verdict is "supported" and the context names an external source for the supporting passage (a URL, a publication, a report, an author), copy that source exactly as it is written in the context. Otherwise leave the source empty. Never make a source up.`;
const VERDICTS = {
  supported: { icon: 'check', label: 'Supported by the context' },
  refuted: { icon: 'x', label: 'Contradicted by the context' },
  undecided: { icon: 'question', label: 'The context does not settle this' },
};

const SYSTEM = `You are working inside Writer, an app where an author builds an article out of tiles. The author reads your answer directly in the app and will edit and publish it under their own name, so reply with the requested text only: no preamble, no comments to the author, no closing remarks.

What you receive:
- <brief>: what the piece is, for whom, how long and in what tone. It applies to everything.
- <context>: background tiles with facts, sources, audience and tone notes. Use them as knowledge. Do not turn them into passages of the article.
- <part number="N">: the story tiles, in the order they appear in the article. Each has <notes>, which can be anything from a few keywords to finished paragraphs, and may have a <draft> written earlier from those notes.
- <instructions> inside a part or a context tile: the author's wishes for that tile alone. Where they conflict with the brief, they win for that tile.
- <check> inside a part: the result of checking that part's claim against the context. With verdict "supported" and a source, cite that source where the text makes the claim. With "refuted" or "undecided" the context does not back the claim: keep it, since it is the author's, but present it as the author's view rather than as established fact, and add no evidence for it.

The author's material is the substance and your job is the writing. Every thesis, fact, number, name and quote in your text comes from the notes or the context. When the notes are thin, write less rather than adding material of your own. Name a source only when the context names it.

Write in the language of the author's tiles unless the brief names another one. Where the notes contain the author's own sentences, match their voice and register.`;

// ─── Polish pieces ───
// Polish text, a single part or the whole piece, is written with the humanizer-pl rules (humanizer-pl.js) on top of SYSTEM.
const HUMANIZER_INTRO = `The text is in Polish. Write it following the editorial skill below, in its embedded mode ("Tryb osadzony"): run its draft, audit and rewrite loop internally and reply with the final text only. You cannot run check.sh here; the app applies its punctuation fix to your answer. Its rule against inventing facts covers everything you write.`;
const OTHER_LANGUAGE = /\b(in|into)\s+(english|german|french|spanish|italian|ukrainian|czech)\b|\bpo\s+(angielsku|niemiecku|francusku|hiszpańsku|włosku|ukraińsku|czesku)(?!\p{L})/iu;
const POLISH_ASKED = /\b(in|into)\s+polish\b|\bpo\s+polsku\b/i;
const POLISH_LETTER_SHARE = 0.02; // ą ć ę ł ń ś ź ż are about 6% of the letters in Polish prose

function isPolish(text) {
  const letters = text.match(/\p{L}/gu) || [];
  const polish = text.match(/[ąćęłńśźż]/gi) || [];
  return letters.length > 0 && polish.length / letters.length >= POLISH_LETTER_SHARE;
}
// What the piece will be written in: the brief decides if it names a language, otherwise the tiles do.
function pieceIsPolish(parts) {
  if (OTHER_LANGUAGE.test(state.brief)) return false;
  if (POLISH_ASKED.test(state.brief)) return true;
  return isPolish(parts.map(t => `${t.text} ${t.draft}`).join(' '));
}

// The part of the skill's check.sh --fix that models cannot do by instruction:
// „…" and “…” become „…”, and —, -- and " - " become " – ". Code and links are left alone.
function fixPolishPunctuation(text) {
  let inCode = false;
  return text.split('\n').map(line => {
    if (line.startsWith('```')) { inCode = !inCode; return line; }
    if (inCode) return line;
    return line.split(/(`[^`]*`|https?:\/\/\S+)/).map(part => (/^(`|https?:)/.test(part) ? part : part
      .replace(/„([^„”"\n]*?)"/g, '„$1”')
      .replace(/“([^“”"\n]*?)”/g, '„$1”')
      .replace(/ *— */g, ' – ')
      .replace(/ -- /g, ' – ')
      .replace(/(?<=[^\s>]) - (?=\S)/g, ' – '))).join('');
  }).join('\n');
}

const ICONS = {
  generate: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.2-2.8L3 3"/><path d="m15 9 6-6"/>',
  context: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  expand: '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  tune: '<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  question: '<path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
};
const icon = (name, size = 18, cls = '') =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// ---------- state ----------
const state = load();
const ai = loadAi();
const loadedModels = {}; // provider -> model IDs read from its models endpoint
const history = [];
const busy = new Map(); // tile id (or 'all') -> AbortController
let editingTile = null; // tile id open in the floating editor
let editingNumber = null; // tile id whose number is being typed
let piece = ''; // the finished article; saved beside the tiles, see save() and the init at the end

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* start fresh */ }
  return {
    brief: saved.brief || '',
    humanize: saved.humanize !== false, // Polish pieces use the humanizer-pl rules unless switched off
    tiles: Array.isArray(saved.tiles) && saved.tiles.length ? saved.tiles : [newTile()],
  };
}
// AI settings live in their own entry: { provider, model, keys: { openai, gemini, claude, openrouter } }.
function defaultModelFor(provider) { return AI_CATALOG.providers[provider].defaultModel; }

// A password manager filling the key field can store one key under two providers.
// A slot holding an exact copy of a key that belongs to another provider is emptied.
function clearDuplicateKeys(keys) {
  let cleared = false;
  for (const slot of PROVIDER_IDS) {
    const key = keys[slot];
    if (!key || AI_CATALOG.providers[slot].keyPattern.test(key)) continue;
    const owner = PROVIDER_IDS.find(p => p !== slot && keys[p] === key && AI_CATALOG.providers[p].keyPattern.test(key));
    if (owner) { keys[slot] = ''; cleared = true; }
  }
  return cleared;
}

function loadAi() {
  const keys = Object.fromEntries(PROVIDER_IDS.map(p => [p, '']));
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(LS_AI)); } catch { /* start fresh */ }
  if (raw && AI_CATALOG.providers[raw.provider]) {
    for (const p of PROVIDER_IDS) if (typeof raw.keys?.[p] === 'string') keys[p] = raw.keys[p];
    const settings = {
      provider: raw.provider,
      model: typeof raw.model === 'string' && raw.model ? raw.model : defaultModelFor(raw.provider),
      keys,
    };
    if (clearDuplicateKeys(keys)) localStorage.setItem(LS_AI, JSON.stringify(settings));
    return settings;
  }
  // Earlier versions were Claude-only and kept the key and model beside the tiles.
  let legacy = {};
  try { legacy = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* none */ }
  if (typeof legacy.apiKey === 'string' && legacy.apiKey) {
    keys.claude = legacy.apiKey;
    const settings = { provider: 'claude', model: legacy.model || defaultModelFor('claude'), keys };
    localStorage.setItem(LS_AI, JSON.stringify(settings)); // the old entry drops the key on its next save
    return settings;
  }
  const provider = AI_CATALOG.defaultProvider;
  return { provider, model: defaultModelFor(provider), keys };
}
function saveAi() {
  try { localStorage.setItem(LS_AI, JSON.stringify(ai)); } catch { /* private mode: settings do not persist */ }
  renderAiState();
}
const currentKey = () => (ai.keys[ai.provider] || '').trim();
const hasKey = () => Boolean(currentKey()) || isFreeModel(ai.provider, ai.model);

// Pieces kept in this browser share the storage with the workspace, so it can fill up.
let saveFailed = false;
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...state, piece, pieceHumanized: $('#output').dataset.humanized === 'true' }));
    saveFailed = false;
  } catch {
    if (!saveFailed) notify('This browser could not store the workspace, so the latest changes will not survive a reload. Download the work, or delete pieces kept in this browser (Clear).');
    saveFailed = true;
  }
}
function newTile(text = '', context = false) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  return { id, text, context, draft: '' };
}
// whole: the workspace is about to be replaced, so the brief and the piece are kept with the tiles.
function checkpoint(whole = false) {
  history.push(JSON.stringify(whole ? { tiles: state.tiles, brief: state.brief, piece } : state.tiles));
  if (history.length > 50) history.shift();
  $('#undo').disabled = false;
}

const $ = (sel, root = document) => root.querySelector(sel);
const storyTiles = () => state.tiles.filter(t => !t.context);
const partNumber = tile => storyTiles().indexOf(tile) + 1;

// ---------- rendering ----------
function el(tag, props = {}, html = '') {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (html) node.innerHTML = html;
  return node;
}

// A verdict holds only for what it was checked against: the brief and the context tiles' text and instructions.
function contextMark() {
  const text = [state.brief.trim(), ...state.tiles.filter(t => t.context && t.text.trim()).map(t => t.text.trim() + tilePrompt(t))].join('\u0001');
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}
// Drops the verdicts made against a different context and returns the tiles that lost one.
function dropStaleChecks() {
  const mark = contextMark();
  return state.tiles.filter(tile => {
    if (!tile.check) return false;
    if (tile.check.context === undefined) { tile.check.context = mark; return false; } // saved before marks existed
    if (tile.check.context === mark) return false;
    delete tile.check;
    return true;
  });
}
function unmark(tile) {
  const node = $(`.tile[data-id="${tile.id}"]`);
  if (!node) return;
  node.dataset.check = '';
  node.querySelectorAll('.verdict, .check-note').forEach(n => n.remove());
}

function render() {
  const root = $('#tiles');
  dropStaleChecks();
  root.replaceChildren(...state.tiles.map(renderTile), addButton());
  root.querySelector('.num-input')?.select();
  renderEditor();
  save();
}

function renderTile(tile) {
  const working = busy.has(tile.id);
  const node = el('div', { className: 'tile' + (tile.context ? ' is-context' : '') });
  node.dataset.id = tile.id;

  const head = el('div', { className: 'tile-head' });
  const handle = el('span', { className: 'handle', draggable: true, title: 'Drag to rearrange' }, icon('grip', 16));
  const badge = numberControl(tile);
  const remove = el('button', { className: 'icon-btn', title: 'Delete tile', ariaLabel: 'Delete tile' }, icon('x', 16));
  remove.onclick = () => { checkpoint(); cancel(tile.id); cancel(checkId(tile)); state.tiles = state.tiles.filter(t => t !== tile); if (!state.tiles.length) state.tiles = [newTile()]; render(); };
  const expand = el('button', { className: 'icon-btn expand', title: 'Open in a large window', ariaLabel: 'Open in a large window' }, icon('expand', 16));
  expand.onclick = () => openEditor(tile);
  const checking = busy.has(checkId(tile));
  const check = el('button', { className: 'check-btn', title: checking ? 'Stop the check' : 'Check this claim against the context tiles and the brief' },
    checking ? icon('loader', 14, 'icon-spin') + '<span>Stop</span>' : '<span>Check</span>');
  check.disabled = tile.context;
  check.onclick = () => (busy.has(checkId(tile)) ? cancel(checkId(tile)) : checkTile(tile));
  head.append(handle, badge, el('span', { className: 'spacer' }), check);
  if (tile.check) head.append(verdictMark(tile.check));
  head.append(expand, remove);
  node.dataset.check = tile.check?.verdict || '';

  const area = el('textarea', {
    value: tile.text,
    placeholder: tile.context
      ? 'Background the AI should know: facts, audience, tone, sources…'
      : 'Notes for this part of the piece, or paste a long text and press Split…',
    ariaLabel: tile.context ? 'Context text' : `Text of part ${partNumber(tile)}`,
  });
  area.oninput = () => {
    tile.text = area.value;
    if (tile.check) { delete tile.check; unmark(tile); } // the verdict was for the old wording
    if (tile.context) dropStaleChecks().forEach(unmark); // and the others were for the old context
    save();
  };
  node.append(head);
  if (tile.check) node.append(checkNote(tile.check));
  node.append(area);

  if (tile.draft) node.append(renderDraft(tile));

  const actions = el('div', { className: 'tile-actions' });
  const gen = actionButton(working ? 'loader' : 'generate', working ? 'Stop' : 'Generate',
    'Write this part from the tile, using the context tiles');
  gen.disabled = tile.context;
  gen.onclick = () => (busy.has(tile.id) ? cancel(tile.id) : generateTile(tile));
  const split = actionButton('split', 'Split', 'Split into one tile per thesis or topic');
  split.disabled = working;
  split.onclick = () => splitTile(tile);
  const ctx = actionButton('context', 'Context', 'Use as background only; no text is written directly from it');
  ctx.setAttribute('aria-pressed', String(tile.context));
  ctx.onclick = () => { checkpoint(); cancel(tile.id); tile.context = !tile.context; render(); };
  const prefs = actionButton('tune', 'Settings', tile.prompt ? 'This tile has its own instructions. Click to change them.' : 'Settings of this tile: its own instructions for the model');
  prefs.classList.add('tile-prefs');
  prefs.setAttribute('aria-pressed', String(Boolean(tile.prompt)));
  prefs.onclick = () => openTileSettings(tile);
  actions.append(gen, split, ctx, prefs);
  node.dataset.hasPrompt = String(Boolean(tile.prompt));
  node.append(actions);

  wireDrag(node, handle, tile);
  return node;
}

// ---------- claim check ----------
const checkId = tile => 'check:' + tile.id;
function verdictMark(check) {
  const { icon: name, label } = VERDICTS[check.verdict];
  const mark = el('span', { className: 'verdict is-' + check.verdict, title: label, role: 'img', ariaLabel: label }, icon(name, 14));
  return mark;
}
// One line under the tile head: the reason, and the source when the claim is supported.
function checkNote(check) {
  const note = el('div', { className: 'check-note', title: [check.reason, check.source].filter(Boolean).join(' – ') });
  if (check.source) {
    note.append(el('span', { className: 'label', textContent: 'Source' }));
    const url = check.source.match(/https?:\/\/[^\s<>"')\]]+/)?.[0].replace(/[.,;:]+$/, '');
    note.append(url
      ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: check.source })
      : el('span', { textContent: check.source }));
  } else {
    note.append(el('span', { textContent: check.reason || VERDICTS[check.verdict].label }));
  }
  return note;
}

function actionButton(iconName, label, title) {
  return el('button', { className: 'act', title },
    icon(iconName, 18, iconName === 'loader' ? 'icon-spin' : '') + `<span>${label}</span>`);
}

function renderDraft(tile) {
  const box = el('div', { className: 'draft' });
  box.tabIndex = 0; // scrolls inside the tile, so it must be reachable by keyboard
  box.append(el('span', { className: 'label', textContent: 'Draft' }), el('p', { textContent: tile.draft }));
  if (!busy.has(tile.id)) {
    const use = el('button', { className: 'link-btn', textContent: 'Use as text', title: 'Replace the tile text with this draft' });
    use.onclick = () => { checkpoint(); tile.text = tile.draft; tile.draft = ''; render(); };
    const discard = el('button', { className: 'link-btn', textContent: 'Discard' });
    discard.onclick = () => { checkpoint(); tile.draft = ''; render(); };
    const row = el('div', { className: 'flex' });
    row.append(use, discard);
    box.append(row);
  }
  return box;
}

// ---------- floating editor ----------
// A tile keeps its size in the grid; the editor is the same tile in a large window.
function openEditor(tile) {
  editingTile = tile.id;
  renderEditor();
  $('#editor').showModal();
  $('#editor-text').focus();
}
function renderEditor() {
  const dialog = $('#editor');
  const tile = state.tiles.find(t => t.id === editingTile);
  if (!tile) {
    editingTile = null;
    if (dialog.open) dialog.close();
    return;
  }
  dialog.classList.toggle('is-context', tile.context);
  $('#editor-badge').textContent = tile.context ? 'Context' : `Part ${partNumber(tile)}`;
  const area = $('#editor-text');
  if (area.value !== tile.text) area.value = tile.text; // typing keeps them equal, so the caret stays put
  area.placeholder = tile.context ? 'Background the AI should know: facts, audience, tone, sources…' : 'Notes for this part of the piece…';
  const gen = $('#editor-generate');
  const working = busy.has(tile.id);
  gen.hidden = tile.context;
  gen.innerHTML = icon(working ? 'loader' : 'generate', 18, working ? 'icon-spin' : '') + `<span>${working ? 'Stop' : 'Generate'}</span>`;
  $('#editor-draft').replaceChildren(...(tile.check ? [checkNote(tile.check)] : []), ...(tile.draft ? [renderDraft(tile)] : []));
}
function editedTile() { return state.tiles.find(t => t.id === editingTile); }

// The badge in the tile head: shows which part of the story the tile is; click to type a new position.
function numberControl(tile) {
  if (tile.context) return el('span', { className: 'badge', textContent: 'Context' });
  if (editingNumber === tile.id) {
    const input = el('input', { className: 'num-input', type: 'number', min: 1, max: storyTiles().length, value: partNumber(tile), ariaLabel: 'Part number' });
    const done = commit => {
      if (editingNumber !== tile.id) return;
      editingNumber = null;
      if (commit) moveToPart(tile, Number(input.value));
      render();
    };
    input.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    input.onblur = () => done(true);
    return input;
  }
  const btn = el('button', { className: 'badge badge-btn', textContent: `Part ${partNumber(tile)}`, title: 'Which part of the story this is. Click to change the number.' });
  btn.onclick = () => { editingNumber = tile.id; render(); };
  return btn;
}

// ---------- tile settings ----------
let settingsTile = null; // tile id open in the tile settings window
function openTileSettings(tile) {
  settingsTile = tile.id;
  $('#tile-settings-title').textContent = tile.context ? 'Context tile settings' : `Part ${partNumber(tile)} settings`;
  $('#tile-prompt').value = tile.prompt || '';
  $('#tile-settings').showModal();
  $('#tile-prompt').focus();
}

function moveToPart(tile, n) {
  const count = storyTiles().length;
  if (!Number.isInteger(n) || n === partNumber(tile)) return;
  n = Math.min(Math.max(n, 1), count);
  checkpoint();
  const rest = state.tiles.filter(t => t !== tile);
  const story = rest.filter(t => !t.context);
  // Before the story tile that now holds slot n, or right after the last story tile.
  const at = n <= story.length ? rest.indexOf(story[n - 1]) : rest.indexOf(story[story.length - 1]) + 1;
  rest.splice(at, 0, tile);
  state.tiles = rest;
}

function addButton() {
  const btn = el('button', { className: 'add-tile' }, icon('plus', 22) + '<span>Add tile</span>');
  btn.onclick = () => {
    checkpoint();
    const tile = newTile();
    state.tiles.push(tile);
    render();
    $(`[data-id="${tile.id}"] textarea`).focus();
  };
  return btn;
}

// ---------- drag to rearrange ----------
let dragged = null;
function wireDrag(node, handle, tile) {
  handle.ondragstart = e => {
    dragged = tile;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', tile.id);
    e.dataTransfer.setDragImage(node, 20, 20);
    requestAnimationFrame(() => node.classList.add('is-dragging'));
  };
  handle.ondragend = () => { dragged = null; render(); };
  node.ondragover = e => {
    if (!dragged || dragged === tile) return;
    e.preventDefault();
    const box = node.getBoundingClientRect();
    const after = e.clientX > box.left + box.width / 2;
    node.classList.toggle('drop-after', after);
    node.classList.toggle('drop-before', !after);
  };
  node.ondragleave = () => node.classList.remove('drop-before', 'drop-after');
  node.ondrop = e => {
    if (!dragged || dragged === tile) return;
    e.preventDefault();
    const after = node.classList.contains('drop-after');
    checkpoint();
    const moving = dragged;
    const rest = state.tiles.filter(t => t !== moving);
    rest.splice(rest.indexOf(tile) + (after ? 1 : 0), 0, moving);
    state.tiles = rest;
  };
}

// ---------- model calls ----------
function notify(message, ok = false) {
  const box = $('#notice');
  box.textContent = message || '';
  box.hidden = !message;
  box.classList.toggle('is-ok', ok);
  const inEditor = $('#editor-notice'); // the page notice sits behind the open editor
  inEditor.textContent = message || '';
  inEditor.hidden = !message || ok;
}
function cancel(id) { busy.get(id)?.abort(); }

// The split answer must be JSON. Claude takes a schema; the others are asked in the prompt.
const JSON_ONLY = '\n\nReply with a single JSON object and nothing else, in this shape: ';
const SPLIT_JSON = { schema: SPLIT_SCHEMA, hint: JSON_ONLY + '{"tiles": ["first tile text", "second tile text"]}' };
const CHECK_JSON = { schema: CHECK_SCHEMA, hint: JSON_ONLY + '{"verdict": "supported" | "refuted" | "undecided", "reason": "one sentence", "source": "copied from the context, or empty"}' };

// Each provider: build() returns the streaming request, chunk() pulls new text out of
// one server-sent event, and models() describes its "list models" endpoint.
const PROVIDER_REQUESTS = {
  openai: {
    build: ({ key, model, system, prompt, json }) => ({
      url: 'https://api.openai.com/v1/responses',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: {
        model, stream: true, instructions: system,
        input: [{ role: 'user', content: [{ type: 'input_text', text: prompt + (json ? json.hint : '') }] }],
      },
    }),
    chunk: data => (data.type === 'response.output_text.delta' ? data.delta || '' : ''),
    models: key => ({
      url: 'https://api.openai.com/v1/models',
      headers: { Authorization: 'Bearer ' + key },
      pick: data => (data.data || []).map(m => m.id)
        .filter(id => /^gpt-/.test(id) && !/image|audio|tts|realtime|transcribe|search|embedding/.test(id)),
    }),
  },
  gemini: {
    build: ({ key, model, system, prompt, json }) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt + (json ? json.hint : '') }] }],
        ...(json ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
      },
    }),
    chunk: data => (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join(''),
    models: key => ({
      url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
      headers: { 'x-goog-api-key': key },
      pick: data => (data.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => String(m.name).replace(/^models\//, ''))
        .filter(id => /^gemini-/.test(id) && !/image|tts|audio|embedding/.test(id)),
    }),
  },
  claude: {
    build: ({ key, model, system, prompt, json, maxTokens }) => {
      const headers = {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
        'anthropic-dangerous-direct-browser-access': 'true',
      };
      const body = { model, max_tokens: maxTokens, stream: true, system, messages: [{ role: 'user', content: prompt }] };
      // If a safety classifier declines the request, let the API retry it on a fallback model.
      if (CLAUDE_FALLBACK_MODELS.has(model)) {
        headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
        body.fallbacks = 'default';
      }
      if (json) body.output_config = { format: { type: 'json_schema', schema: json.schema } };
      return { url: 'https://api.anthropic.com/v1/messages', headers, body };
    },
    chunk: data => (data.type === 'content_block_delta' && data.delta?.type === 'text_delta' ? data.delta.text || '' : ''),
    models: key => ({
      url: 'https://api.anthropic.com/v1/models?limit=1000',
      headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' },
      pick: data => (data.data || []).map(m => m.id),
    }),
  },
  openrouter: {
    build: ({ key, model, system, prompt, json }) => ({
      url: 'https://openrouter.ai/api/v1/chat/completions',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: {
        model, stream: true,
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt + (json ? json.hint : '') }],
      },
    }),
    chunk: data => data.choices?.[0]?.delta?.content || '',
    // OpenRouter's model list is public, so it loads without a key.
    // ':batch' entries are served by the Batch API only and fail in a live request, so they are left out.
    models: () => ({
      url: 'https://openrouter.ai/api/v1/models',
      headers: {},
      keyless: true,
      pick: data => (data.data || [])
        .filter(m => (m.architecture?.output_modalities || ['text']).includes('text') && !m.id.endsWith(':batch'))
        .map(m => m.id).sort(),
    }),
  },
};

// Why the model stopped, across providers: '' (fine), 'truncated' or 'blocked'.
function stopReason(data) {
  const raw = data?.type === 'message_delta' ? data.delta?.stop_reason                        // Claude
    : data?.type === 'response.incomplete' ? data.response?.incomplete_details?.reason      // OpenAI
      : Array.isArray(data?.choices) ? data.choices[0]?.finish_reason                       // OpenRouter, proxy
        : data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason;         // Gemini
  switch (String(raw ?? '').toLowerCase()) {
    case 'max_tokens': case 'max_output_tokens': case 'length':
      return 'truncated';
    case 'refusal': case 'safety': case 'recitation': case 'blocklist': case 'prohibited_content':
    case 'content_filter': case 'other':
      return 'blocked';
    default:
      return '';
  }
}
function streamError(data) {
  if (data?.type === 'response.failed') return data.response?.error?.message || 'the request failed';
  if (data?.type === 'error' || data?.error) return data.error?.message || data.message || 'the stream failed';
  return '';
}

// Provider error text can echo the key back; never show it.
function redact(text) {
  let out = String(text ?? '');
  for (const key of Object.values(ai.keys)) if (key) out = out.split(key).join('[key]');
  return out;
}
async function failure(res, label) {
  const detail = await res.json().catch(() => null);
  const error = Array.isArray(detail) ? detail[0]?.error : detail?.error;
  const reason = redact(error?.message || detail?.message || res.statusText || 'request failed');
  if (res.status === 401 || res.status === 403 || /api key not valid/i.test(reason)) {
    return new Error(`The ${label} API key was rejected. Check it in Settings.`);
  }
  if (res.status === 429) return new Error('Rate limit reached. Wait a moment and try again.');
  return new Error(`${label} error ${res.status}: ${reason}`);
}

function parseSse(buffer) {
  const frames = buffer.split(/\r?\n\r?\n/);
  const rest = frames.pop();
  const events = [];
  for (const frame of frames) {
    const data = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') continue;
    try { events.push(JSON.parse(data)); } catch { /* keep-alive or partial line */ }
  }
  return { events, rest };
}

async function callProxy({ model, system, prompt, json, signal }) {
  let res;
  let data = null;
  try {
    res = await fetch(PROXY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: `${system}\n\n${prompt}${json ? json.hint : ''}` }] }),
      signal,
    });
    data = await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error(PROXY_ERRORS.failed);
  }
  if (!res.ok || !data || data.error) throw new Error(PROXY_ERRORS.failed);
  const stop = stopReason(data);
  if (stop === 'blocked') throw new Error(PROXY_ERRORS.blocked);
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error(PROXY_ERRORS.failed);
  return { text, stop };
}

async function callModel({ prompt, maxTokens, signal, onText, json = false, system = SYSTEM }) {
  const { provider, model } = ai;
  const label = AI_CATALOG.providers[provider].label;
  if (!hasKey()) {
    openSettings();
    throw new Error(`Add your ${label} API key in Settings first.`);
  }
  let text = '';
  let stop = '';
  if (isFreeModel(provider, model)) {
    ({ text, stop } = await callProxy({ model, system, prompt, json, signal }));
    onText?.(text);
  } else {
    const spec = PROVIDER_REQUESTS[provider];
    const { url, headers, body } = spec.build({ key: currentKey(), model, system, prompt, json, maxTokens });
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!res.ok) throw await failure(res, label);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      const parsed = parseSse(buffer + (done ? '\n\n' : value));
      buffer = parsed.rest;
      for (const event of parsed.events) {
        const problem = streamError(event);
        if (problem) throw new Error(`${label} error: ${redact(problem)}`);
        const delta = spec.chunk(event);
        if (delta) { text += delta; onText?.(text); }
        stop = stopReason(event) || stop;
      }
      if (done) break;
    }
  }
  if (stop === 'blocked') throw new Error('The model declined this request. Try rephrasing the tile.');
  if (!text.trim()) throw new Error('The model returned no text. Try again or pick another model.');
  if (stop === 'truncated') notify('The answer hit the length limit and may be cut off.');
  return text;
}

// Models asked for JSON in the prompt may wrap it in a code fence or a sentence.
function parseObject(raw) {
  try { return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return null; }
}
function parseTiles(raw) {
  const tiles = parseObject(raw)?.tiles;
  if (Array.isArray(tiles)) return tiles.map(s => String(s).trim()).filter(Boolean);
  throw new Error('The model did not return a usable split. Try again or pick another model.');
}
const squash = text => text.replace(/\s+/g, ' ').trim();
// A source counts only when it is supported and written in the context word for word.
function parseCheck(raw, context) {
  const data = parseObject(raw);
  const verdict = String(data?.verdict ?? '').toLowerCase();
  if (!VERDICTS[verdict]) throw new Error('The model did not return a usable verdict. Try again or pick another model.');
  const source = squash(String(data.source ?? ''));
  const quoted = verdict === 'supported' && source && squash(context).includes(source);
  return { verdict, reason: squash(String(data.reason ?? '')), source: quoted ? source : '' };
}

// A tile's own instructions travel with it wherever the tile is sent to the model.
const tilePrompt = tile => ((tile.prompt || '').trim() ? `\n<instructions>\n${tile.prompt.trim()}\n</instructions>` : '');
// A check verdict travels with its part, so a claim the context does not back is not written as fact.
const attr = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function tileCheck(tile) {
  const check = tile.check;
  if (!check) return '';
  const source = check.source ? ` source="${attr(check.source)}"` : '';
  return `\n<check verdict="${check.verdict}"${source}>${check.reason}</check>`;
}
// Polish text gets the humanizer-pl rules and the punctuation fix, unless switched off in the settings.
function polishRules(parts) {
  const on = state.humanize && pieceIsPolish(parts);
  return {
    on,
    system: on ? `${SYSTEM}\n\n${HUMANIZER_INTRO}\n\n${HUMANIZER_PL.text}` : SYSTEM,
    finish: on ? fixPolishPunctuation : text => text,
  };
}
// Where the part sits decides how it may begin and end.
function positionLine(n, total) {
  if (total === 1) return 'This is the only part of the article: start straight with the subject and end on its own final point.';
  if (n === 1) return 'This part opens the article: start straight with the subject.';
  if (n === total) return 'This part closes the article: end on its own final point without recapping the earlier parts.';
  return `This part sits mid-article: do not introduce the topic again and do not summarise. Pick up where part ${n - 1} ends and stop where part ${n + 1} can follow.`;
}
function contextBlock() {
  const brief = state.brief.trim();
  const context = state.tiles.filter(t => t.context && t.text.trim());
  return [
    brief && `<brief>\n${brief}\n</brief>`,
    ...context.map(t => `<context>\n${t.text.trim()}${tilePrompt(t)}\n</context>`),
  ].filter(Boolean).join('\n\n');
}

function partsBlock(parts) {
  return parts.map((t, i) => {
    const draft = t.draft.trim() ? `\n<draft>\n${t.draft.trim()}\n</draft>` : '';
    return `<part number="${i + 1}">\n<notes>\n${t.text.trim()}\n</notes>${tilePrompt(t)}${tileCheck(t)}${draft}\n</part>`;
  }).join('\n\n');
}

async function run(id, task) {
  if (busy.has(id)) return;
  const controller = new AbortController();
  busy.set(id, controller);
  notify('');
  try {
    await task(controller.signal);
  } catch (err) {
    if (err.name !== 'AbortError') notify(err.message);
  } finally {
    busy.delete(id);
    render();
    renderAllButton();
  }
}

function generateTile(tile) {
  if (!tile.text.trim()) return notify('Write something in the tile first.');
  return run(tile.id, async signal => {
    const parts = storyTiles().filter(t => t.text.trim());
    const n = parts.indexOf(tile) + 1;
    const redo = tile.draft.trim()
      ? `\n- The <draft> in part ${n} is an earlier attempt the author wants replaced. Write a clearly different version, not a polish of it.`
      : '';
    const prompt = `${contextBlock()}

Here are all the parts of the article, in order:

${partsBlock(parts)}

Write part ${n} of ${parts.length}. The other parts are there so you know what comes before and after: do not write them and do not repeat what they cover.

- Turn the notes of part ${n} into finished prose. Keep every point they make, in the author's order, and keep the author's phrasing where it already works. If the notes are already finished prose, edit them lightly instead of rewriting.
- ${positionLine(n, parts.length)}
- Length: if the brief gives a length for the whole piece, write this part's share of it, judged by how much its notes hold compared with the other parts. Otherwise write one to three paragraphs.
- Plain paragraphs only: no title, no heading, no Markdown. Use a list only if the notes are a list or the instructions ask for one.${redo}`;
    const { system, finish } = polishRules(parts);
    tile.draft = '';
    render();
    const draftText = () => $(`[data-id="${tile.id}"] .draft p`);
    const editorDraft = () => (editingTile === tile.id ? $('#editor-draft .draft p') : null);
    tile.draft = finish(await callModel({
      prompt, maxTokens: 16000, signal, system,
      onText: text => {
        tile.draft = finish(text);
        if (!draftText() || (editingTile === tile.id && !editorDraft())) render();
        else { draftText().textContent = tile.draft; if (editorDraft()) editorDraft().textContent = tile.draft; }
      },
    }));
  });
}

function splitTile(tile) {
  if (!tile.text.trim()) return notify('Write or paste something in the tile first.');
  return run(tile.id, async signal => {
    render();
    const prompt = `Split the text below into separate tiles, one per distinct thesis or topic.

Keep the author's wording: cut the text at its natural seams, do not rewrite, summarise or add anything, and do not drop any content. If the text is about a single thesis, return it as one tile.

<text>
${tile.text.trim()}
</text>`;
    const raw = await callModel({
      prompt, maxTokens: 16000, signal,
      json: SPLIT_JSON,
    });
    const pieces = parseTiles(raw);
    if (pieces.length < 2) return notify('This tile already holds a single topic, so it was left as it is.');
    checkpoint();
    const at = state.tiles.indexOf(tile);
    if (at < 0) return;
    state.tiles.splice(at, 1, ...pieces.map(text => newTile(text, tile.context)));
  });
}

function checkTile(tile) {
  const claim = tile.text.trim();
  if (!claim) return notify('Write the claim in the tile first.');
  const context = contextBlock();
  if (!context) return notify('Add a context tile or a brief first: the check reads the claim against them.');
  return run(checkId(tile), async signal => {
    delete tile.check;
    render();
    const mark = contextMark(); // if the context changes while the model answers, the verdict is dropped
    const prompt = `${context}

Check this claim against the brief and context above:

<claim>
${claim}
</claim>`;
    const raw = await callModel({ prompt, maxTokens: 8000, signal, json: CHECK_JSON, system: CHECK_SYSTEM });
    if (tile.text.trim() === claim) tile.check = { ...parseCheck(raw, context), context: mark };
  });
}

function generateAll() {
  if (busy.has('all')) return cancel('all');
  const parts = storyTiles().filter(t => t.text.trim() || t.draft.trim());
  if (!parts.length) return notify('Add at least one tile with text that is not marked as context.');
  const output = $('#output');
  const target = $('#output-text');
  const job = run('all', async signal => {
    const prompt = `${contextBlock()}

Here are the parts of the article, in the order they must appear:

${partsBlock(parts)}

Write the complete article.

- Follow the parts in this order and cover each one. Do not add a thesis, example or section that no part contains. You may add connecting sentences, and a short opening or closing if the first or last part does not already provide one.
- Where a part has a draft, the author has already seen that text: keep its content and wording, and change only what is needed to join it to its neighbours and remove repetition. If the notes say something the draft lacks or contradicts, the notes win. Where a part has only notes, develop them to the same depth as the drafted parts.
- The result reads as one text by one author: one voice, one person and tense, terms used the same way throughout, and no point made twice because two parts touch it.
- Length: follow the brief. If it gives none, let the material decide and do not pad.
- Format: the first line is the title as plain text. Then a blank line and the article. Use "##" subheadings only if the piece runs past roughly 800 words or the brief asks for them. No bold, and lists only where a part's notes or instructions call for one.`;
    const { on: humanize, system, finish } = polishRules(parts);
    piece = '';
    target.textContent = '';
    setPieceEditable(false);
    setHumanized(humanize);
    output.hidden = false;
    output.scrollIntoView({ behavior: 'smooth', block: 'start' });
    piece = finish(await callModel({
      prompt, maxTokens: 64000, signal, system,
      onText: text => { piece = finish(text); target.textContent = piece; },
    }));
    target.textContent = piece;
  });
  job.finally(() => setPieceEditable(true));
  renderAllButton();
  return job;
}

function renderAllButton() {
  const btn = $('#generate-all');
  const working = busy.has('all');
  btn.ariaLabel = working ? 'Stop' : 'Generate piece';
  btn.innerHTML = icon(working ? 'loader' : 'generate', 18, working ? 'icon-spin' : '') +
    `<span>${working ? 'Stop' : 'Generate piece'}</span>`;
}

// ---------- page wiring ----------
$('#generate-all').onclick = generateAll;
$('#undo').onclick = () => {
  const previous = history.pop();
  if (previous) {
    const was = JSON.parse(previous);
    if (Array.isArray(was)) {
      state.tiles = was;
    } else { // the workspace was cleared or replaced: its brief and piece come back with the tiles
      [...busy.keys()].forEach(cancel);
      state.tiles = was.tiles;
      state.brief = was.brief;
      $('#brief').value = state.brief;
      showPiece(was.piece);
    }
  }
  $('#undo').disabled = !history.length;
  render();
};
$('#brief').value = state.brief;
$('#brief').oninput = e => { state.brief = e.target.value; dropStaleChecks().forEach(unmark); save(); };

// ---------- settings: provider, model, key ----------
// Every change applies at once; there is nothing to save or cancel.
function modelOptions(provider) {
  return [...new Set([...AI_CATALOG.providers[provider].models, ...(loadedModels[provider] || [])])];
}

// DOM contract: the page root says which provider and model are active and whether they can run.
function renderAiState() {
  const info = AI_CATALOG.providers[ai.provider];
  Object.assign(document.body.dataset, { provider: ai.provider, model: ai.model, hasKey: String(hasKey()) });
  $('#model-name').textContent = ai.model;
  $('#open-settings').title = `${info.label} · ${ai.model}`;
}

function renderSettings({ custom = false } = {}) {
  const info = AI_CATALOG.providers[ai.provider];
  const providers = $('#provider');
  providers.replaceChildren(...PROVIDER_IDS.map(id => new Option(AI_CATALOG.providers[id].label, id)));
  providers.value = ai.provider;

  const known = modelOptions(ai.provider);
  const isCustom = custom || !known.includes(ai.model);
  const models = $('#model');
  models.replaceChildren(...known.map(id => new Option(id, id)), new Option('Custom model ID…', CUSTOM_MODEL));
  models.value = isCustom ? CUSTOM_MODEL : ai.model;
  $('#custom-model-wrap').hidden = !isCustom;
  $('#custom-model').value = isCustom ? ai.model : '';

  const key = $('#api-key');
  key.value = ai.keys[ai.provider] || '';
  key.placeholder = info.keyPlaceholder;
  $('#api-key-label').textContent = `${info.label} API key`;
  $('#key-host').textContent = info.host;
  Object.assign($('#key-link'), { href: info.keyUrl, textContent: new URL(info.keyUrl).host });
  renderKeyNote();
  $('#models-status').textContent = '';
}

// A key that fits another provider's shape is kept, but pointed out.
function renderKeyNote() {
  const key = currentKey();
  const fits = id => AI_CATALOG.providers[id].keyPattern.test(key);
  const other = key && !fits(ai.provider) ? PROVIDER_IDS.find(fits) : null;
  const note = $('#key-note');
  note.textContent = other ? `This looks like a ${AI_CATALOG.providers[other].label} key.` : '';
  note.hidden = !other;
}

function openSettings() {
  renderSettings();
  $('#humanize').checked = state.humanize;
  if (!$('#settings').open) $('#settings').showModal();
}

async function loadModels() {
  const provider = ai.provider;
  const info = AI_CATALOG.providers[provider];
  const request = PROVIDER_REQUESTS[provider].models(currentKey());
  const status = $('#models-status');
  if (!request.keyless && !currentKey()) {
    status.textContent = `Add your ${info.label} API key first.`;
    return;
  }
  status.textContent = 'Loading models…';
  try {
    const res = await fetch(request.url, { headers: request.headers });
    if (!res.ok) throw await failure(res, info.label);
    const ids = request.pick(await res.json());
    if (!ids.length) throw new Error('The list came back empty.');
    loadedModels[provider] = ids;
    if (ai.provider !== provider) return;
    renderSettings();
    $('#models-status').textContent = `${modelOptions(provider).length} models available.`;
  } catch (err) {
    if (ai.provider === provider) status.textContent = redact(err.message);
  }
}

$('#open-settings').onclick = openSettings;
$('#provider').onchange = e => {
  ai.provider = e.target.value;
  ai.model = defaultModelFor(ai.provider);
  saveAi();
  renderSettings();
};
$('#model').onchange = e => {
  if (e.target.value === CUSTOM_MODEL) {
    renderSettings({ custom: true });
    $('#custom-model').focus();
    return;
  }
  ai.model = e.target.value;
  saveAi();
  renderSettings();
};
$('#custom-model').oninput = e => {
  ai.model = e.target.value.trim() || defaultModelFor(ai.provider);
  saveAi();
};
$('#api-key').oninput = e => {
  ai.keys[ai.provider] = e.target.value.trim();
  saveAi();
  renderKeyNote();
};
$('#load-models').onclick = loadModels;
$('#humanize').onchange = e => { state.humanize = e.target.checked; save(); };

$('#editor-text').oninput = e => {
  const tile = editedTile();
  if (!tile) return;
  tile.text = e.target.value;
  if (tile.check) { delete tile.check; $('#editor-draft .check-note')?.remove(); } // the grid redraws when the editor closes
  if (tile.context) dropStaleChecks();
  save();
};
$('#editor-generate').onclick = () => {
  const tile = editedTile();
  if (tile) busy.has(tile.id) ? cancel(tile.id) : generateTile(tile);
};
$('#editor').onclose = () => { editingTile = null; render(); };
$('#tile-settings').onclose = () => {
  const tile = state.tiles.find(t => t.id === settingsTile);
  settingsTile = null;
  const prompt = $('#tile-prompt').value.trim();
  if (!tile || prompt === (tile.prompt || '')) return;
  checkpoint();
  tile.prompt = prompt;
  render();
};
$('#settings').onclose = () => notify('');

// ---------- download / upload the whole state ----------
// The file holds the brief, every tile (text, context flag, draft, own instructions, check) and the piece.
// The API keys and model choice stay out of it, so the file is safe to share.
function download(name, text, type) {
  const link = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  link.click();
  URL.revokeObjectURL(link.href);
}
// A snapshot holds the brief, every tile (text, context flag, draft, own instructions, check) and the piece.
function snapshot() {
  return {
    app: 'notki-writer', version: 1, savedAt: new Date().toISOString(),
    brief: state.brief,
    tiles: state.tiles.map(({ text, context, draft, prompt, check }) => ({ text, context, draft, ...(prompt ? { prompt } : {}), ...(check ? { check } : {}) })),
    piece,
  };
}
const saveToDisk = (data = snapshot()) => download(`writer-${data.savedAt.slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
function restore(data) {
  [...busy.keys()].forEach(cancel);
  checkpoint(true); // Undo brings the previous tiles, brief and piece back
  state.tiles = (Array.isArray(data.tiles) ? data.tiles : []).filter(t => t && typeof t === 'object').map(t => ({
    ...newTile(String(t.text ?? ''), Boolean(t.context)),
    draft: String(t.draft ?? ''),
    ...(t.prompt ? { prompt: String(t.prompt) } : {}),
    // As in parseCheck: only a known verdict counts, and only a supported claim carries a source.
    ...(Object.hasOwn(VERDICTS, t.check?.verdict) ? { check: { verdict: t.check.verdict, reason: String(t.check.reason ?? ''), source: t.check.verdict === 'supported' ? String(t.check.source ?? '') : '', ...(typeof t.check.context === 'string' ? { context: t.check.context } : {}) } } : {}),
  }));
  if (!state.tiles.length) state.tiles = [newTile()];
  state.brief = String(data.brief ?? '');
  $('#brief').value = state.brief;
  showPiece(String(data.piece ?? ''));
  render();
}
$('#save-state').onclick = () => saveToDisk();
$('#load-state').onclick = () => $('#state-file').click();
$('#state-file').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = ''; // so the same file can be chosen again
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
    if (data.app !== 'notki-writer' || !Array.isArray(data.tiles)) throw new Error('not a writer file');
  } catch {
    return notify(`"${file.name}" is not a Writer state file.`);
  }
  restore(data);
  notify(`Loaded ${state.tiles.length} tile${state.tiles.length === 1 ? '' : 's'} from "${file.name}".`, true);
};

// ---------- clear the workspace, pieces kept in this browser ----------
const LS_SAVED = 'writer.saved.v1'; // [{ name, ...snapshot }], newest first
function savedPieces() {
  try {
    const list = JSON.parse(localStorage.getItem(LS_SAVED));
    return Array.isArray(list) ? list.filter(item => item && typeof item === 'object') : [];
  } catch { return []; }
}
function storeSaved(list) { localStorage.setItem(LS_SAVED, JSON.stringify(list)); }
const hasWork = () => Boolean(state.brief.trim() || piece.trim() || state.tiles.some(t => t.text.trim() || t.draft.trim() || (t.prompt || '').trim()));
// What a workspace holds, without its name and date: two snapshots are the same work when this matches.
const workOf = data => JSON.stringify([data.brief ?? '', data.tiles ?? [], data.piece ?? '']);
// Work that opening another piece would lose: there is some, and no kept piece holds exactly it.
function hasUnsavedWork() {
  if (!hasWork()) return false;
  const now = workOf(snapshot());
  return !savedPieces().some(item => workOf(item) === now);
}
function pieceName(data) {
  const first = [data.piece, data.brief, ...data.tiles.map(t => t.text)].map(t => String(t || '').trim()).find(Boolean) || '';
  // The first line that still says something once a Markdown heading mark is taken off.
  const line = first.split('\n').map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean) || 'Untitled';
  return line.length > 60 ? line.slice(0, 57) + '…' : line;
}
function clearWorkspace() {
  restore({ tiles: [], brief: '', piece: '' });
  $('#clear-dialog').close();
}
function renderSaved() {
  const list = savedPieces();
  $('#saved-wrap').hidden = !list.length;
  $('#open-warn').hidden = true;
  $('#saved-list').replaceChildren(...list.map(item => {
    const name = String(item.name || 'Untitled');
    const row = el('li', { className: 'saved-item' });
    const open = el('button', { type: 'button', className: 'link-btn', textContent: 'Open' });
    const openIt = () => { restore(item); $('#clear-dialog').close(); notify(`Opened "${name}".`, true); };
    // Opening replaces the workspace, so unsaved work is named first and the user decides.
    open.onclick = () => {
      if (!hasUnsavedWork()) return openIt();
      $('#open-warn-text').textContent = `Opening "${name}" will replace the current work, which has not been saved. Save it with a button above first, or replace it.`;
      $('#open-replace').onclick = openIt;
      $('#open-warn').hidden = false;
      $('#open-keep').focus();
    };
    const remove = el('button', { type: 'button', className: 'link-btn', textContent: 'Delete' });
    // The list is read again and matched by content: another tab may have added or removed pieces since.
    const same = JSON.stringify(item);
    remove.onclick = () => {
      const now = savedPieces();
      const at = now.findIndex(other => JSON.stringify(other) === same);
      if (at >= 0) { now.splice(at, 1); storeSaved(now); }
      renderSaved();
    };
    row.append(el('span', { className: 'saved-name', textContent: name, title: name }),
      el('span', { className: 'saved-date', textContent: String(item.savedAt || '').slice(0, 10) }), open, remove);
    return row;
  }));
}
$('#clear').onclick = () => {
  const work = hasWork();
  $('#clear-lead').textContent = work
    ? 'Would you like to keep the current work before the workspace is cleared?'
    : 'The workspace is empty. You can open a piece kept in this browser.';
  for (const id of ['#clear-browser', '#clear-disk', '#clear-drop']) $(id).hidden = !work;
  $('#clear-error').hidden = true;
  renderSaved();
  $('#clear-dialog').showModal();
};
$('#clear-browser').onclick = () => {
  const data = snapshot();
  try {
    storeSaved([{ name: pieceName(data), ...data }, ...savedPieces()]);
  } catch {
    $('#clear-error').hidden = false; // storage full or unavailable: nothing is cleared
    return;
  }
  clearWorkspace();
  notify('Saved in this browser. Open it again from Clear.', true);
};
$('#clear-disk').onclick = () => { saveToDisk(); clearWorkspace(); notify('Saved to a file. Open it again with Upload.', true); };
$('#clear-drop').onclick = clearWorkspace;
$('#open-keep').onclick = () => { $('#open-warn').hidden = true; };
// DOM contract: the output says whether the piece was written with the humanizer-pl rules.
function setHumanized(on) {
  $('#output').dataset.humanized = String(on);
  $('#piece-note').hidden = !on;
}
function showPiece(text) {
  setHumanized(false);
  piece = text;
  $('#output-text').textContent = text;
  $('#output').hidden = !text;
}

$('#copy-output').onclick = async e => {
  await navigator.clipboard.writeText(piece);
  e.target.textContent = 'Copied';
  setTimeout(() => { e.target.textContent = 'Copy'; }, 1500);
};
// The finished piece can be edited in place; Copy, Download and "Make a tile" use the edited text.
function setPieceEditable(on) {
  const target = $('#output-text');
  target.contentEditable = on ? 'plaintext-only' : 'false';
  if (on && target.contentEditable !== 'plaintext-only') target.contentEditable = 'true'; // older browsers
  $('#output').dataset.editable = String(on);
  $('#piece-to-tile').disabled = !on;
}
$('#output-text').oninput = e => { piece = e.target.innerText.replace(/\n$/, ''); save(); };
$('#piece-to-tile').onclick = () => {
  if (!piece.trim()) return notify('There is no piece to turn into a tile yet.');
  checkpoint();
  const tile = newTile(piece.trim());
  state.tiles.push(tile);
  render();
  $(`[data-id="${tile.id}"]`).scrollIntoView({ behavior: 'smooth', block: 'center' });
};
setPieceEditable(true);
$('#download-output').onclick = () => download('piece.md', piece, 'text/markdown');

renderAiState();
// The piece from the last visit comes back with the tiles.
try {
  const saved = JSON.parse(localStorage.getItem(STORE)) || {};
  if (typeof saved.piece === 'string' && saved.piece) { showPiece(saved.piece); setHumanized(saved.pieceHumanized === true); }
} catch { /* nothing saved */ }
render();

// ─── Reveal ───
// The page is built by script, so it stays hidden until the first render and the fonts are in.
const FONT_WAIT_MS = 1500;
const BRAND_FONTS = ['400 1em Outfit', '700 1em Outfit', '400 1em "IBM Plex Sans"', '600 1em "IBM Plex Sans"', '400 1em "Roboto Mono"'];
Promise.race([
  Promise.all(BRAND_FONTS.map(f => document.fonts.load(f).catch(() => null))),
  new Promise(r => setTimeout(r, FONT_WAIT_MS)),
]).then(() => {
  document.documentElement.classList.add('app-ready');
});
