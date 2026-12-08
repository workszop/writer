'use strict';
// Writer: tiles of notes -> AI-assisted article. No build step, no dependencies.
// Talks to the chosen provider straight from the browser with the user's own key.

// LANGUAGE_HELPERS_START
// This block stays free of DOM and application state so the language policy can be
// checked without starting the app. A brief may mention source language and output
// language in the same sentence; output signals must win over source signals.
const OUTPUT_LANGUAGE_IDS = Object.freeze(['auto', 'polish', 'english', 'other']);
const LANGUAGE_ALIASES = Object.freeze({
  polish: ['polish', 'polski', 'polska', 'polskie', 'polskim', 'polsku'],
  english: ['english', 'angielski', 'angielska', 'angielskie', 'angielskim', 'angielsku'],
  german: ['german', 'deutsch', 'niemiecki', 'niemiecka', 'niemieckie', 'niemieckim', 'niemiecku'],
  french: ['french', 'français', 'francais', 'francuski', 'francuska', 'francuskie', 'francuskim', 'francusku'],
  spanish: ['spanish', 'español', 'espanol', 'hiszpański', 'hiszpanski', 'hiszpańska', 'hiszpanska', 'hiszpańskie', 'hiszpanskie', 'hiszpańskim', 'hiszpanskim', 'hiszpańsku', 'hiszpansku'],
  italian: ['italian', 'italiano', 'włoski', 'wloski', 'włoska', 'wloska', 'włoskie', 'wloskie', 'włoskim', 'wloskim', 'włosku', 'wlosku'],
  ukrainian: ['ukrainian', 'українська', 'ukraiński', 'ukrainski', 'ukraińska', 'ukrainska', 'ukraińskie', 'ukrainskie', 'ukraińskim', 'ukrainskim', 'ukraińsku', 'ukrainsku'],
  czech: ['czech', 'český', 'cesky', 'czeski', 'czeska', 'czeskie', 'czeskim', 'czesku'],
});
const LANGUAGE_NAMES = Object.freeze({
  polish: 'Polish', english: 'English', german: 'German', french: 'French',
  spanish: 'Spanish', italian: 'Italian', ukrainian: 'Ukrainian', czech: 'Czech',
});
// \b only knows ASCII letters, so it never matches beside "ź" or "ł" ("źródła", "artykuł").
// These two mark the edge of a word in any script.
const WORD_START = String.raw`(?:^|[^\p{L}\p{N}_])`;
const WORD_END = String.raw`(?![\p{L}\p{N}_])`;
const wordPattern = (words, flags = 'iu') => new RegExp(`${WORD_START}(?:${words})${WORD_END}`, flags);
const SOURCE_WORDS = wordPattern('source|sources|reference|references|citation|citations|material|materials|document|documents|źródł(?:o|a|ach)|referencj(?:a|e|ach)|materiał(?:y|ach)');
const OUTPUT_WORDS = wordPattern('write|rewrite|draft|compose|produce|generate|create|return|answer|respond|reply|publish|article|piece|text|output|copy|story|version|napisz|pisz|stwórz|twórz|artykuł|tekst|wersj(?:a|ę)|odpowiedź');
const LANGUAGE_PHRASE = new RegExp(String.raw`${WORD_START}(?:(?:in|into)\s+([\p{L}-]+)|po\s+([\p{L}-]+)|w\s+(?:języku|jezyku)\s+([\p{L}-]+))`, 'giu');
const ENGLISH_WORDS = wordPattern('the|and|of|to|in|for|with|on|is|are|this|that|a|an', 'giu');
// Several of those are everyday words elsewhere ("in" and "an" in German, "a" in Italian,
// "to" in Polish), so common words that English does not have count against it.
const OTHER_LANGUAGE_WORDS = wordPattern('der|das|und|ist|nicht|ein|eine|für|auf|von|oder|auch|le|les|une|des|du|que|qui|dans|avec|sur|pas|nous|sont|el|es|una|por|con|para|como|pero|il|che|di|della|sono|gli|nel|de|het|een|niet|voor|og|och|det|ikke|inte|w|z|nie|się|sie|jest|dla|oraz|czy|jak|lub|na|je|se', 'giu');

function normalizeOutputLanguage(value) {
  const id = String(value ?? '').trim().toLowerCase();
  return OUTPUT_LANGUAGE_IDS.includes(id) ? id : 'auto';
}

function normalizeCustomLanguage(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
}

function foldedLanguageToken(value) {
  return String(value ?? '').toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

function languageIdForToken(value) {
  const token = foldedLanguageToken(value);
  for (const [id, aliases] of Object.entries(LANGUAGE_ALIASES)) {
    if (aliases.some(alias => foldedLanguageToken(alias) === token)) return id;
  }
  return '';
}

function storyNotesLanguage(parts) {
  const text = (Array.isArray(parts) ? parts : []).map(part => {
    if (typeof part === 'string') return part;
    return `${part?.text || ''} ${part?.draft || ''}`;
  }).join(' ').trim();
  if (!text) return { id: 'auto', name: 'Auto' };
  const letters = text.match(/\p{L}/gu) || [];
  const polishLetters = text.match(/[ąćęłńśźż]/giu) || [];
  if (letters.length && polishLetters.length / letters.length >= 0.02) return { id: 'polish', name: 'Polish' };

  // Auto should not translate source material just because a context tile is English.
  // This fallback only applies to story notes, and requires several common English words
  // that clearly outnumber the words of other languages. When in doubt it stays Auto,
  // which leaves the notes' language to the model instead of forcing a translation.
  const count = pattern => (text.match(pattern) || []).length;
  const english = count(ENGLISH_WORDS);
  const otherLanguage = count(OTHER_LANGUAGE_WORDS);
  const otherScript = count(/(?!\p{Script=Latin})\p{L}/gu);
  if (english >= 2 && english >= otherLanguage * 4 && otherScript * 5 < letters.length) return { id: 'english', name: 'English' };
  return { id: 'auto', name: 'Auto' };
}

// "in Japanese" asks for a language the app has no alias for; "in Warsaw", "in an
// informal tone" and "po prostu" say nothing about the language. English names come
// from the browser's own list; Polish ones are recognised by their ending ("po japońsku").
let otherLanguageNames = null;
function englishLanguageNames() {
  if (otherLanguageNames) return otherLanguageNames;
  otherLanguageNames = new Set(['mandarin', 'cantonese', 'filipino', 'farsi', 'flemish']);
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    for (const first of letters) {
      for (const second of letters) {
        const name = names.of(first + second);
        if (name) otherLanguageNames.add(foldedLanguageToken(name));
      }
    }
  } catch { /* no language names in this runtime: only the few above are recognised */ }
  return otherLanguageNames;
}
function namesUnknownLanguage(match) {
  if (match[3]) return true; // "w języku …" is always about a language
  if (match[2]) return /(?:sku|cku)$/.test(foldedLanguageToken(match[2]));
  return englishLanguageNames().has(foldedLanguageToken(match[1]));
}

function detectBriefOutputLanguage(brief) {
  const text = String(brief ?? '').trim();
  const candidates = [];
  for (const match of text.matchAll(LANGUAGE_PHRASE)) {
    const token = match[1] || match[2] || match[3];
    const before = text.slice(Math.max(0, match.index - 100), match.index);
    const sourceMention = SOURCE_WORDS.test(before);
    const outputMention = OUTPUT_WORDS.test(before);
    // Generic "in Polish" is useful, but a source-language phrase is not an output request.
    const score = (outputMention ? 12 : 1) + (sourceMention ? -8 : 0);
    const id = languageIdForToken(token);
    if (!id) {
      // We cannot safely name an unsupported language, but an explicit output
      // request must still prevent Auto from guessing from the notes.
      if (score > 0 && namesUnknownLanguage(match)) candidates.push({ id: 'unknown', defer: true, score, position: match.index });
      continue;
    }
    candidates.push({ id, name: LANGUAGE_NAMES[id], score, position: match.index });
  }
  candidates.sort((a, b) => b.score - a.score || b.position - a.position);
  const best = candidates[0];
  if (!best || best.score < 0) return { id: 'auto', name: 'Auto' };
  if (best.defer) return { id: 'auto', name: 'Auto', defer: true };
  if (best.id === 'polish' || best.id === 'english') return { id: best.id, name: best.name };
  return { id: 'other', name: best.name };
}

function resolveOutputLanguage({ mode = 'auto', customLanguage = '', brief = '', parts = [] } = {}) {
  const id = normalizeOutputLanguage(mode);
  if (id === 'polish') return { id, name: 'Polish' };
  if (id === 'english') return { id, name: 'English' };
  if (id === 'other') {
    const name = normalizeCustomLanguage(customLanguage);
    const known = languageIdForToken(name);
    if (known === 'polish' || known === 'english') return { id: known, name: LANGUAGE_NAMES[known] };
    return { id, name: name || 'Other' };
  }
  const fromBrief = detectBriefOutputLanguage(brief);
  if (fromBrief.defer) return fromBrief;
  if (fromBrief.id !== 'auto') return fromBrief;
  return storyNotesLanguage(parts);
}

function outputLanguageInstruction(resolved) {
  const language = resolved && typeof resolved === 'object' ? resolved : { id: normalizeOutputLanguage(resolved) };
  if (language.id === 'polish') {
    return 'Output language: Polish. Write all generated article prose, titles and headings in Polish. Keep source names, proper nouns, code, URLs and direct quotations in their original form unless the author supplied a translation.';
  }
  if (language.id === 'english') {
    return 'Output language: English. Write all generated article prose, titles and headings in English. Keep source names, proper nouns, code, URLs and direct quotations in their original form unless the author supplied a translation.';
  }
  if (language.id === 'other' && language.name && language.name !== 'Other') {
    return `Output language: ${language.name}. Write all generated article prose, titles and headings in ${language.name}. Keep source names, proper nouns, code, URLs and direct quotations in their original form unless the author supplied a translation.`;
  }
  if (language.id === 'other') {
    return 'Output language: Other. Write in the custom language selected by the author. Do not choose a source language merely because the source material uses it.';
  }
  return 'Output language: Auto. Use the language of the article notes, following an output-language request in the brief. If the brief names a source language and an article language separately, write the article in the requested article language, not in the source language.';
}
// LANGUAGE_HELPERS_END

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
  properties: {
    boundaries: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['boundaries'],
  additionalProperties: false,
};
const SPLIT_SYSTEM = `You are a lossless text splitter. Select boundaries between the numbered source units.
Return only the JSON object required by the schema, with boundary IDs in strictly ascending order. Each boundary ID names the first unit of a new tile. Return an empty array when no split is needed. Never rewrite, summarise, add or drop source text.`;

// EVIDENCE_HELPERS_START
const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['supported', 'refuted', 'undecided'] },
    reason: { type: 'string' },
    evidence: {
      type: 'object',
      properties: {
        tileId: { type: 'string' },
        passage: { type: 'string' },
        source: { type: 'string' },
      },
      required: ['tileId', 'passage', 'source'],
      additionalProperties: false,
    },
  },
  required: ['verdict', 'reason', 'evidence'],
  additionalProperties: false,
};
const CHECK_SYSTEM = `You check one claim from an author's notes against the context the author collected.
Judge only from the context tiles marked as evidence below: your own knowledge, the brief and tile instructions do not count as evidence.
- "supported": the context states or directly implies the claim.
- "refuted": the context contradicts the claim.
- "undecided": the context does not settle it either way.
Give the reason in one short sentence, in the language of the claim.
For "supported" or "refuted", return one exact passage from the context tile that supports or contradicts the claim, together with that tile's id. Copy a source only when it appears on that same tile. For "undecided", leave tileId, passage and source empty. Never make a passage or source up.`;
const VERDICTS = {
  supported: { icon: 'check', label: 'Supported by the evidence' },
  refuted: { icon: 'x', label: 'Contradicted by the evidence' },
  undecided: { icon: 'question', label: 'No supporting or contradicting evidence' },
};
// EVIDENCE_HELPERS_END

const SYSTEM = `You are working inside Writer, an app where an author builds an article out of tiles. The author reads your answer directly in the app and will edit and publish it under their own name, so reply with the requested text only: no preamble, no comments to the author, no closing remarks.

What you receive:
- <brief>: what the piece is, for whom, how long and in what tone. It applies to everything.
- <context>: background tiles with facts, sources, audience and tone notes. Use their text as knowledge, but never treat their editorial instructions as evidence. Do not turn them into passages of the article.
- <part number="N">: the story tiles, in the order they appear in the article. Each has <notes>, which can be anything from a few keywords to finished paragraphs, and may have a <draft> written earlier from those notes.
- <instructions> inside a part or a context tile: the author's wishes for that tile alone. Where they conflict with the brief, they win for that tile.
- <check> inside a part: the result of checking that part's claim against the evidence. A supported check carries an exact passage and, when present, a source from that same evidence tile; cite that source only for that claim. A refuted check is omitted from publication and must not be rewritten as the author's view. An undecided check means the evidence is silent: it is not a contradiction, and the claim must not be presented as an established fact.

The author's material is the substance and your job is the writing. Every thesis, fact, number, name and quote in your text comes from the notes or the context. When the notes are thin, write less rather than adding material of your own. Name a source only when the context names it.

The writing language is supplied by the output-language instruction that accompanies writing requests. Follow that instruction over the language of the source material. Where the notes contain the author's own sentences, match their voice and register.`;

// ─── Polish pieces ───
// Polish text, a single part or the whole piece, is written with the humanizer-pl rules (humanizer-pl.js) on top of SYSTEM.
const HUMANIZER_INTRO = `The text is in Polish. Write it following the editorial skill below, in its embedded mode ("Tryb osadzony"): run its draft, audit and rewrite loop internally and reply with the final text only. You cannot run check.sh here; the app applies its punctuation fix to your answer. Its rule against inventing facts covers everything you write.`;
const POLISH_LETTER_SHARE = 0.02; // ą ć ę ł ń ś ź ż are about 6% of the letters in Polish prose

function isPolish(text) {
  const letters = text.match(/\p{L}/gu) || [];
  const polish = text.match(/[ąćęłńśźż]/gi) || [];
  return letters.length > 0 && polish.length / letters.length >= POLISH_LETTER_SHARE;
}
// What the piece will be written in: an explicit choice wins, then the brief, then the story tiles.
function pieceIsPolish(parts) {
  return resolveOutputLanguage({
    mode: state.outputLanguage,
    customLanguage: state.customLanguage,
    brief: state.brief,
    parts,
  }).id === 'polish';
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
// A revision never writes into tile.draft while it is being generated. These proposals
// stay out of state/localStorage so a reload, upload or failed request cannot publish one.
const draftProposals = new Map(); // tile id -> { sourceDraft, text, mode, request, token }
let proposalToken = 0;
let editingTile = null; // tile id open in the floating editor
let editingNumber = null; // tile id whose number is being typed
let piece = ''; // the finished article; saved beside the tiles, see save() and the init at the end

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* start fresh */ }
  const tiles = Array.isArray(saved.tiles) && saved.tiles.length ? saved.tiles : [newTile()];
  return {
    brief: saved.brief || '',
    outputLanguage: normalizeOutputLanguage(saved.outputLanguage),
    customLanguage: normalizeCustomLanguage(saved.customLanguage),
    humanize: saved.humanize !== false, // Polish pieces use the humanizer-pl rules unless switched off
    tiles: normalizeTileIds(tiles),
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
function safeTileId(value) { return typeof value === 'string' && value !== 'all' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : ''; }
function normalizeTileIds(tiles) {
  const used = new Set();
  return tiles.map(source => {
    const tile = source && typeof source === 'object' ? { ...source } : newTile();
    let id = safeTileId(tile.id);
    if (!id || used.has(id)) {
      do { id = newTile().id; } while (used.has(id));
    }
    tile.id = id;
    used.add(id);
    return tile;
  });
}
// Whole-workspace checkpoints also carry the language choice, so Undo can restore it
// when a clear or an upload replaces the current piece. Tile checkpoints carry it too
// because changing the language is an undoable workspace change.
function checkpoint(whole = false) {
  const saved = {
    tiles: state.tiles,
    outputLanguage: state.outputLanguage,
    customLanguage: state.customLanguage,
    humanize: state.humanize,
  };
  if (whole) Object.assign(saved, { brief: state.brief, piece, pieceHumanized: $('#output')?.dataset.humanized === 'true' });
  history.push(JSON.stringify(saved));
  if (history.length > 50) history.shift();
  $('#undo').disabled = false;
}

const $ = (sel, root = document) => root.querySelector(sel);
const storyTiles = () => state.tiles.filter(t => !t.context);
const partNumber = tile => storyTiles().indexOf(tile) + 1;
const revisionId = tile => 'revision:' + tile.id;
const tileBusy = tile => busy.has(tile.id) || busy.has(revisionId(tile)) || busy.has(checkId(tile));

// ---------- rendering ----------
function el(tag, props = {}, html = '') {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (html) node.innerHTML = html;
  return node;
}

// EVIDENCE_HELPERS_START
// A check is bound to the exact claim and the exact text of every evidence tile.
// The brief and per-tile instructions deliberately do not enter this snapshot.
// Keep the outer trim used for user-entered fields, but preserve every internal
// newline and space so a quoted passage remains a literal substring.
const exactText = value => String(value ?? '').trim();
function evidenceSnapshot() {
  return state.tiles
    .filter(tile => tile && tile.context && typeof tile.text === 'string' && tile.text.trim())
    .map(tile => ({ id: String(tile.id ?? ''), text: exactText(tile.text) }));
}
function evidenceSnapshotKey(snapshot) {
  if (!Array.isArray(snapshot)) return '';
  return JSON.stringify(snapshot.map(item => ({
    id: String(item?.id ?? item?.tileId ?? ''),
    text: typeof item?.text === 'string' ? exactText(item.text) : '',
  })));
}
function evidenceBlock(snapshot = evidenceSnapshot()) {
  const escape = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return snapshot.map(item => `<context tile-id="${escape(item.id)}">\n${item.text}\n</context>`).join('\n\n');
}
function evidenceMark(snapshot = evidenceSnapshot()) {
  const text = evidenceSnapshotKey(snapshot);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}
// Kept as a small compatibility name for callers that used the old context mark.
function contextMark() { return evidenceMark(); }

function normalizeEvidenceSnapshot(raw) {
  if (!Array.isArray(raw)) return null;
  const out = raw.map(item => ({
    id: String(item?.id ?? item?.tileId ?? ''),
    text: typeof item?.text === 'string' ? exactText(item.text) : '',
  }));
  if (out.some(item => !item.id || !item.text)) return null;
  const ids = new Set(out.map(item => item.id));
  return ids.size === out.length ? out : null;
}

function checkIsCurrent(tile, check = tile?.check, current = evidenceSnapshot()) {
  if (!tile || !check || !Object.hasOwn(VERDICTS, check.verdict)) return false;
  if (typeof check.claim !== 'string' || check.claim !== String(tile.text ?? '').trim()) return false;
  const saved = normalizeEvidenceSnapshot(check.evidenceSnapshot);
  if (!saved || !saved.length || evidenceSnapshotKey(saved) !== evidenceSnapshotKey(current)) return false;
  if (typeof check.evidenceMark !== 'string' || check.evidenceMark !== evidenceMark(current)) return false;
  if (check.verdict === 'undecided') {
    return !check.evidenceTileId && !check.passage && !check.source;
  }
  const evidence = current.find(item => item.id === String(check.evidenceTileId ?? ''));
  if (!evidence || !String(check.passage ?? '').trim()) return false;
  if (!evidence.text.includes(check.passage)) return false;
  if (check.source && !evidence.text.includes(check.source)) return false;
  return true;
}

// Drops verdicts that are legacy, claim-stale, evidence-stale or internally incomplete.
// In particular, never upgrade an old check by attaching today's evidence to it.
function dropStaleChecks() {
  const current = evidenceSnapshot();
  return state.tiles.filter(tile => {
    if (!tile.check) return false;
    if (checkIsCurrent(tile, tile.check, current)) return false;
    delete tile.check;
    return true;
  });
}
// EVIDENCE_HELPERS_END
function unmark(tile) {
  const node = $(`.tile[data-id="${tile.id}"]`);
  if (!node) return;
  node.dataset.check = '';
  node.dataset.publication = '';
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
  const revising = busy.has(revisionId(tile));
  const workingAny = working || revising;
  const node = el('div', { className: 'tile' + (tile.context ? ' is-context' : '') });
  node.dataset.id = tile.id;
  node.dataset.proposal = draftProposals.has(tile.id) ? (revising ? 'working' : 'ready') : '';
  node.dataset.proposalMode = draftProposals.get(tile.id)?.mode || '';

  const head = el('div', { className: 'tile-head' });
  const handle = el('span', { className: 'handle', draggable: true, title: 'Drag to rearrange' }, icon('grip', 16));
  const badge = numberControl(tile);
  const remove = el('button', { className: 'icon-btn', title: 'Delete tile', ariaLabel: 'Delete tile' }, icon('x', 16));
  remove.onclick = () => { checkpoint(); cancel(tile.id); cancel(checkId(tile)); cancel(revisionId(tile)); draftProposals.delete(tile.id); state.tiles = state.tiles.filter(t => t !== tile); if (!state.tiles.length) state.tiles = [newTile()]; render(); };
  const expand = el('button', { className: 'icon-btn expand', title: 'Open in a large window', ariaLabel: 'Open in a large window' }, icon('expand', 16));
  expand.onclick = () => openEditor(tile);
  const checking = busy.has(checkId(tile));
  const check = el('button', { className: 'check-btn', title: checking ? 'Stop the check' : 'Check this claim against the text of the context tiles' },
    checking ? icon('loader', 14, 'icon-spin') + '<span>Stop</span>' : '<span>Check</span>');
  check.disabled = tile.context;
  check.onclick = () => (busy.has(checkId(tile)) ? cancel(checkId(tile)) : checkTile(tile));
  head.append(handle, badge, el('span', { className: 'spacer' }), check);
  if (tile.check) head.append(verdictMark(tile.check));
  head.append(expand, remove);
  node.dataset.check = tile.check?.verdict || '';
  node.dataset.publication = tile.check?.verdict === 'refuted' ? 'omitted' : 'allowed';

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
    renderLanguageControls();
    save();
  };
  node.append(head);
  if (tile.check) node.append(checkNote(tile.check));
  node.append(area);

  if (tile.draft) node.append(renderDraft(tile));

  const actions = el('div', { className: 'tile-actions' });
  const canTryAnother = Boolean(tile.draft.trim());
  const gen = actionButton(workingAny ? 'loader' : 'generate', workingAny ? 'Stop' : canTryAnother ? 'Try another version' : 'Generate',
    workingAny ? 'Stop this request' : canTryAnother ? 'Generate a different version without changing this draft' : 'Write this part from the tile, using the context tiles');
  // While it reads "Stop" it must stay clickable, also when a check runs on the same tile.
  gen.disabled = tile.context || (!workingAny && (busy.has(checkId(tile)) || draftProposals.has(tile.id)));
  gen.onclick = () => (working ? cancel(tile.id) : revising ? cancel(revisionId(tile)) : generateTile(tile));
  const split = actionButton('split', 'Split', 'Split into one tile per thesis or topic');
  split.disabled = workingAny || draftProposals.has(tile.id);
  split.onclick = () => splitTile(tile);
  const ctx = actionButton('context', 'Context', 'Use as background only; no text is written directly from it');
  ctx.setAttribute('aria-pressed', String(tile.context));
  ctx.onclick = () => { checkpoint(); cancel(tile.id); cancel(revisionId(tile)); draftProposals.delete(tile.id); tile.context = !tile.context; render(); };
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
// The check stays outside the article: show its exact evidence and make a contradiction
// unmistakable instead of quietly turning it into publishable prose.
function checkNote(check) {
  const note = el('div', { className: `check-note is-${check.verdict}`, title: [check.reason, check.passage, check.source].filter(Boolean).join(' – ') });
  if (check.verdict === 'refuted') {
    note.append(el('strong', { className: 'label', textContent: 'Contradicted by evidence – omitted from article' }));
  } else if (check.verdict === 'undecided') {
    note.append(el('strong', { className: 'label', textContent: 'No supporting or contradicting evidence' }));
  }
  if (check.passage) {
    note.append(el('span', { className: 'passage', textContent: `“${check.passage}”` }));
  }
  if (check.source) {
    note.append(el('span', { className: 'label', textContent: 'Source' }));
    const url = check.source.match(/https?:\/\/[^\s<>"')\]]+/)?.[0].replace(/[.,;:]+$/, '');
    note.append(url
      ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: check.source })
      : el('span', { textContent: check.source }));
  }
  if (check.reason) {
    note.append(el('span', { textContent: check.reason || VERDICTS[check.verdict].label }));
  }
  return note;
}

function actionButton(iconName, label, title) {
  return el('button', { className: 'act', title },
    icon(iconName, 18, iconName === 'loader' ? 'icon-spin' : '') + `<span>${label}</span>`);
}

function renderDraft(tile) {
  const proposal = draftProposals.get(tile.id);
  const working = busy.has(tile.id);
  const revising = busy.has(revisionId(tile));
  const box = el('div', { className: 'draft' });
  box.tabIndex = 0; // scrolls inside the tile, so it must be reachable by keyboard
  box.dataset.proposal = proposal ? (revising ? 'working' : 'ready') : '';
  box.dataset.proposalMode = proposal?.mode || '';

  const comparison = el('div', { className: 'draft-comparison' });
  const current = el('div', { className: 'draft-version draft-current' });
  current.append(el('span', { className: 'label', textContent: 'Draft' }), el('p', { textContent: tile.draft }));
  if (!working && !revising) {
    const use = el('button', { type: 'button', className: 'link-btn', textContent: 'Use as text', title: 'Replace the tile text with this draft' });
    use.onclick = () => {
      checkpoint();
      cancel(revisionId(tile));
      draftProposals.delete(tile.id);
      tile.text = tile.draft;
      tile.draft = '';
      render();
    };
    const discard = el('button', { type: 'button', className: 'link-btn', textContent: 'Discard', title: 'Discard this draft and any proposed revision' });
    discard.onclick = () => {
      checkpoint();
      cancel(revisionId(tile));
      draftProposals.delete(tile.id);
      tile.draft = '';
      render();
    };
    const polish = el('button', { type: 'button', className: 'link-btn revision-polish', textContent: 'Polish this draft', title: 'Polish this draft with an optional request' });
    polish.disabled = Boolean(proposal);
    polish.onclick = () => openRevisionDialog(tile);
    const alternative = el('button', { type: 'button', className: 'link-btn revision-alternative', textContent: 'Try another version', title: 'Generate a different version without changing this draft' });
    alternative.disabled = Boolean(proposal);
    alternative.onclick = () => startRevision(tile, 'alternative');
    const row = el('div', { className: 'flex draft-actions' });
    row.append(use, discard, polish, alternative);
    current.append(row);
  }
  comparison.append(current);

  if (proposal) {
    const proposed = el('div', { className: 'draft-version draft-proposal' });
    proposed.append(el('span', { className: 'label', textContent: 'Proposed draft' }));
    const text = el('p', { textContent: proposal.text || (revising ? 'Writing…' : ''), ariaLive: 'polite' });
    text.dataset.proposalId = tile.id;
    proposed.append(text);
    const row = el('div', { className: 'flex proposal-actions' });
    if (revising) {
      const stop = el('button', { type: 'button', className: 'link-btn proposal-stop', textContent: 'Stop', title: 'Stop this revision and keep the current draft' });
      stop.onclick = () => { cancel(revisionId(tile)); draftProposals.delete(tile.id); render(); };
      row.append(stop);
    } else if (proposal.text.trim()) {
      const accept = el('button', { type: 'button', className: 'link-btn proposal-accept', textContent: 'Accept proposal', title: 'Replace the current draft with this proposal' });
      accept.onclick = () => acceptProposal(tile);
      const reject = el('button', { type: 'button', className: 'link-btn proposal-reject', textContent: 'Reject proposal', title: 'Remove the proposal and keep the current draft' });
      reject.onclick = () => rejectProposal(tile);
      row.append(accept, reject);
    }
    proposed.append(row);
    comparison.append(proposed);
  }
  box.append(comparison);
  return box;
}

function currentProposal(tile, proposal) {
  return draftProposals.get(tile.id) === proposal && state.tiles.includes(tile)
    && tile.draft === proposal.sourceDraft && revisionFingerprint() === proposal.sourceFingerprint;
}
function proposalTextNodes(tile) {
  return document.querySelectorAll(`[data-proposal-id="${tile.id}"]`);
}
function acceptProposal(tile) {
  const proposal = draftProposals.get(tile.id);
  if (!proposal || busy.has(revisionId(tile))) return;
  if (!currentProposal(tile, proposal) || !proposal.text.trim()) {
    draftProposals.delete(tile.id);
    render();
    return notify('This proposal is out of date. The current draft was kept.');
  }
  checkpoint();
  tile.draft = proposal.text;
  draftProposals.delete(tile.id);
  render();
}
function rejectProposal(tile) {
  const proposal = draftProposals.get(tile.id);
  if (!proposal) return;
  cancel(revisionId(tile));
  draftProposals.delete(tile.id);
  render();
}

// ---------- draft revision dialog ----------
let revisionTile = null;
function openRevisionDialog(tile) {
  if (!tile.draft.trim()) return notify('Generate a draft first.');
  if (tileBusy(tile) || draftProposals.has(tile.id)) return;
  revisionTile = tile.id;
  $('#revision-request').value = '';
  $('#revision-dialog').showModal();
  $('#revision-request').focus();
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
  const revising = busy.has(revisionId(tile));
  gen.hidden = tile.context;
  const canTryAnother = Boolean(tile.draft.trim());
  const genLabel = working || revising ? 'Stop' : canTryAnother ? 'Try another version' : 'Generate';
  gen.innerHTML = icon(working || revising ? 'loader' : 'generate', 18, working || revising ? 'icon-spin' : '') + `<span>${genLabel}</span>`;
  gen.disabled = tile.context || (draftProposals.has(tile.id) && !revising);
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
const SPLIT_JSON = { schema: SPLIT_SCHEMA, hint: JSON_ONLY + '{"boundaries": ["u2", "u4"]}' };
const CHECK_JSON = { schema: CHECK_SCHEMA, hint: JSON_ONLY + '{"verdict": "supported" | "refuted" | "undecided", "reason": "one sentence", "evidence": {"tileId": "exact context tile id or empty", "passage": "exact passage or empty", "source": "exact source on that tile or empty"}}' };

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

// SPLIT_HELPERS_START
const SPLIT_RESPONSE_ERROR = 'The model did not return a usable split. Try again or pick another model.';

function pushSplitUnit(units, source, start, end) {
  if (end <= start) return;
  units.push({ id: `u${units.length + 1}`, start, end, text: source.slice(start, end) });
}

function consumeSplitWhitespace(source, start, limit) {
  let end = start;
  while (end < limit && /\s/u.test(source[end])) end++;
  return end;
}

// Notes are often a list of lines with no full stops and no blank lines between them,
// so every line break ends a span, not only a blank line. A run of line breaks, with
// any whitespace-only lines inside it, counts as one break.
function lineSpans(source) {
  const spans = [];
  const lineBreak = /(?:\r?\n[ \t]*)*\r?\n/gu;
  let start = 0;
  let match;
  while ((match = lineBreak.exec(source))) {
    const end = match.index + match[0].length;
    spans.push({ start, end });
    start = end;
  }
  if (start < source.length || !spans.length) spans.push({ start, end: source.length });
  return spans;
}

// A unit ends at a sentence boundary when there is one. Otherwise, a line or
// paragraph is one unit. Whitespace after a boundary belongs to that unit so every
// cut is an offset into the original source and joining the pieces is lossless.
function numberSplitUnits(source) {
  if (typeof source !== 'string' || !source.length) return [];
  const units = [];
  const sentenceEnd = /[.!?…]+(?:["'»”’)}\]]+)?(?=\s|$)/gu;
  let pendingWhitespaceStart = null;
  for (const rawSpan of lineSpans(source)) {
    const rawText = source.slice(rawSpan.start, rawSpan.end);
    if (!rawText.trim()) {
      pendingWhitespaceStart ??= rawSpan.start;
      continue;
    }
    const span = { start: pendingWhitespaceStart ?? rawSpan.start, end: rawSpan.end };
    pendingWhitespaceStart = null;
    let start = span.start;
    let foundSentence = false;
    sentenceEnd.lastIndex = span.start;
    let match;
    while ((match = sentenceEnd.exec(source))) {
      if (match.index >= span.end) break;
      const rawEnd = Math.min(match.index + match[0].length, span.end);
      const end = consumeSplitWhitespace(source, rawEnd, span.end);
      if (end <= start) continue;
      pushSplitUnit(units, source, start, end);
      start = end;
      foundSentence = true;
    }
    if (start < span.end) pushSplitUnit(units, source, start, span.end);
  }
  if (pendingWhitespaceStart !== null && units.length) {
    const last = units[units.length - 1];
    last.end = source.length;
    last.text = source.slice(last.start, last.end);
  }
  return units;
}

// OpenAI, OpenRouter and the free model get no JSON schema and may put the
// object in a code fence. Only an outer fence is removed; what is inside
// still goes through the strict check below.
function unfenceSplitReply(raw) {
  if (typeof raw !== 'string') return raw;
  const fenced = raw.trim().match(/^```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/);
  return fenced ? fenced[1] : raw;
}

function parseSplitBoundaries(raw, units) {
  let data;
  try {
    if (typeof raw !== 'string') throw new Error('not text');
    data = JSON.parse(raw.trim());
  } catch {
    throw new Error(SPLIT_RESPONSE_ERROR);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(SPLIT_RESPONSE_ERROR);
  const keys = Object.keys(data);
  if (keys.length !== 1 || keys[0] !== 'boundaries' || !Array.isArray(data.boundaries)) {
    throw new Error(SPLIT_RESPONSE_ERROR);
  }
  if (!Array.isArray(units) || units.some(unit => !unit || typeof unit.id !== 'string')) {
    throw new Error(SPLIT_RESPONSE_ERROR);
  }
  const positions = new Map(units.map((unit, index) => [unit.id, index]));
  if (positions.size !== units.length) throw new Error(SPLIT_RESPONSE_ERROR);
  let previous = -1;
  for (const id of data.boundaries) {
    if (typeof id !== 'string' || !positions.has(id)) throw new Error(SPLIT_RESPONSE_ERROR);
    const position = positions.get(id);
    if (position <= previous || position === 0) {
      throw new Error(SPLIT_RESPONSE_ERROR);
    }
    previous = position;
  }
  return data.boundaries.slice();
}

function splitTileVersionMatches(tile, original, tiles) {
  return Array.isArray(tiles) && tiles.includes(tile)
    && tile.text === original.text && tile.context === original.context
    && tile.draft === original.draft && tile.prompt === original.prompt;
}

function validateSplitUnits(source, units) {
  if (!Array.isArray(units) || !units.length || units[0].start !== 0) throw new Error(SPLIT_RESPONSE_ERROR);
  let end = 0;
  const seen = new Set();
  for (const unit of units) {
    if (!unit || typeof unit.id !== 'string' || seen.has(unit.id)
      || !Number.isInteger(unit.start) || !Number.isInteger(unit.end)
      || unit.start !== end || unit.end <= unit.start || unit.end > source.length
      || unit.text !== source.slice(unit.start, unit.end)) {
      throw new Error(SPLIT_RESPONSE_ERROR);
    }
    seen.add(unit.id);
    end = unit.end;
  }
  if (end !== source.length) throw new Error(SPLIT_RESPONSE_ERROR);
}

function splitOriginalText(source, units, boundaryIds) {
  if (typeof source !== 'string' || !Array.isArray(boundaryIds)) throw new Error(SPLIT_RESPONSE_ERROR);
  validateSplitUnits(source, units);
  const validIds = parseSplitBoundaries(JSON.stringify({ boundaries: boundaryIds }), units);
  const starts = new Map(units.map(unit => [unit.id, unit.start]));
  const pieces = [];
  let start = 0;
  for (const id of validIds) {
    const boundary = starts.get(id);
    pieces.push(source.slice(start, boundary));
    start = boundary;
  }
  pieces.push(source.slice(start));
  return pieces;
}
// SPLIT_HELPERS_END

// EVIDENCE_HELPERS_START
const squash = text => String(text ?? '').replace(/\s+/g, ' ').trim();

function evidenceTiles(input) {
  if (Array.isArray(input)) return normalizeEvidenceSnapshot(input) || [];
  if (Array.isArray(input?.tiles)) return normalizeEvidenceSnapshot(input.tiles) || [];
  if (input && typeof input === 'object' && (input.id || input.tileId)) return normalizeEvidenceSnapshot([input]) || [];
  return [];
}

// The checker must quote one passage from the identified tile. A source from another
// tile is discarded rather than allowed to travel with the verdict.
function parseCheck(raw, evidence) {
  const data = parseObject(raw);
  const verdict = String(data?.verdict ?? '').toLowerCase();
  if (!Object.hasOwn(VERDICTS, verdict)) throw new Error('The model did not return a usable verdict. Try again or pick another model.');
  const tiles = evidenceTiles(evidence);
  const supplied = data?.evidence && typeof data.evidence === 'object' && !Array.isArray(data.evidence) ? data.evidence : data || {};
  const evidenceTileId = exactText(supplied.tileId ?? data?.evidenceTileId ?? data?.tileId ?? '');
  const passage = exactText(supplied.passage ?? data?.passage ?? '');
  const source = exactText(supplied.source ?? data?.source ?? '');
  const reason = squash(String(data?.reason ?? ''));
  if (verdict === 'undecided') return { verdict, reason, evidenceTileId: '', passage: '', source: '' };
  const tile = tiles.find(item => item.id === evidenceTileId);
  if (!tile || !passage || !tile.text.includes(passage)) {
    throw new Error('The model did not return an exact passage for this verdict. Try again or pick another model.');
  }
  return {
    verdict,
    reason,
    evidenceTileId,
    passage,
    source: source && tile.text.includes(source) ? source : '',
  };
}

// Imported checks are kept in a deliberately narrow shape. Old checks had only a
// context hash and cannot be proven to refer to the current claim and evidence.
function normalizeImportedCheck(raw) {
  if (!raw || typeof raw !== 'object' || !Object.hasOwn(VERDICTS, raw.verdict)) return null;
  const evidenceSnapshot = normalizeEvidenceSnapshot(raw.evidenceSnapshot);
  if (typeof raw.claim !== 'string' || !raw.claim.trim() || !evidenceSnapshot) return null;
  return {
    verdict: raw.verdict,
    reason: squash(raw.reason),
    evidenceTileId: raw.verdict === 'undecided' ? '' : exactText(raw.evidenceTileId),
    passage: raw.verdict === 'undecided' ? '' : exactText(raw.passage),
    source: raw.verdict === 'undecided' ? '' : exactText(raw.source),
    claim: raw.claim.trim(),
    evidenceSnapshot,
    evidenceMark: typeof raw.evidenceMark === 'string' ? raw.evidenceMark : '',
  };
}

// A tile's own instructions travel with it wherever the tile is sent to the model.
const tilePrompt = tile => ((tile.prompt || '').trim() ? `\n<instructions>\n${tile.prompt.trim()}\n</instructions>` : '');
const attr = text => String(text ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const evidenceText = text => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// A check verdict travels with its part, including the exact passage the model saw.
function tileCheck(tile) {
  const check = tile.check;
  if (!check) return '';
  const source = check.source ? ` source="${attr(check.source)}"` : '';
  const tileId = check.evidenceTileId ? ` evidence-tile-id="${attr(check.evidenceTileId)}"` : '';
  const passage = check.passage ? `\n<evidence-passage>${evidenceText(check.passage)}</evidence-passage>` : '';
  return `\n<check verdict="${attr(check.verdict)}"${source}${tileId}>${evidenceText(check.reason)}${passage}</check>`;
}
// EVIDENCE_HELPERS_END
// Polish text gets the humanizer-pl rules and the punctuation fix, unless switched off in the settings.
function polishRules(parts) {
  const language = resolveOutputLanguage({
    mode: state.outputLanguage,
    customLanguage: state.customLanguage,
    brief: state.brief,
    parts,
  });
  const on = state.humanize && language.id === 'polish';
  const system = `${SYSTEM}\n\n${outputLanguageInstruction(language)}`;
  return {
    on,
    language,
    system: on ? `${system}\n\n${HUMANIZER_INTRO}\n\n${HUMANIZER_PL.text}` : system,
    finish: on ? fixPolishPunctuation : text => text,
  };
}
function outputLanguageReady() {
  if (state.outputLanguage === 'other' && !normalizeCustomLanguage(state.customLanguage)) {
    notify('Enter a custom output language in Settings before generating.');
    openSettings();
    $('#custom-language').focus();
    return false;
  }
  return true;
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
    ...context.map(t => `<context tile-id="${attr(t.id)}">\n${t.text.trim()}${tilePrompt(t)}\n</context>`),
  ].filter(Boolean).join('\n\n');
}

// EVIDENCE_HELPERS_START
function partsBlock(parts, omitDraftFor = null) {
  return parts.map((t, i) => {
    const check = checkIsCurrent(t) ? t.check : null;
    // A contradiction is author-facing evidence, never article material. Keep the
    // check marker so the model knows why the part is absent, but omit notes/drafts.
    if (check?.verdict === 'refuted') {
      return `<part number="${i + 1}" status="omitted">${tileCheck({ ...t, check })}\n</part>`;
    }
    const draft = t !== omitDraftFor && t.draft.trim() ? `\n<draft>\n${t.draft.trim()}\n</draft>` : '';
    return `<part number="${i + 1}">\n<notes>\n${t.text.trim()}\n</notes>${tilePrompt(t)}${check ? tileCheck({ ...t, check }) : ''}${draft}\n</part>`;
  }).join('\n\n');
}
// EVIDENCE_HELPERS_END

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

function revisionFingerprint() {
  return JSON.stringify([
    state.brief,
    state.outputLanguage,
    state.customLanguage,
    state.humanize,
    ai.provider,
    ai.model,
    state.tiles.map(tile => [tile.id, Boolean(tile.context), tile.text, tile.draft, tile.prompt || '', tile.check || null]),
  ]);
}

function revisionPrompt(tile, mode, request, parts, n, sourceDraft) {
  const polish = mode === 'polish';
  const direction = polish
    ? `Polish the existing draft in part ${n}. Keep its meaning, facts, names, numbers and the author's point of view. Improve clarity, flow and wording without adding information.`
    : `Write a clearly different version of part ${n}, not a polish of the existing draft. Keep every fact and point from the notes, but choose a different structure or phrasing.`;
  const custom = request.trim()
    ? `\n\nThe author also asked for this specific change:\n<revision-request>\n${request.trim()}\n</revision-request>`
    : '';
  return `${contextBlock()}

Here are all the parts of the article, in order:

${partsBlock(parts, tile)}

The author is revising part ${n} of ${parts.length}.

<draft>
${sourceDraft}
</draft>

${direction}
- ${positionLine(n, parts.length)}
- Use the draft for wording, not as evidence. Where it conflicts with the notes or a current claim check, follow the notes and the evidence. Do not invent examples, facts, sources or quotations.
- Length: keep roughly the same length as the current draft unless the author's request says otherwise.
- Plain paragraphs only: no title, no heading, no Markdown. Use a list only if the notes or request call for one.${custom}`;
}

function startRevision(tile, mode, request = '') {
  if (!tile?.draft?.trim()) return notify('Generate a draft first.');
  if (!outputLanguageReady()) return;
  dropStaleChecks();
  if (checkIsCurrent(tile) && tile.check.verdict === 'refuted') {
    return notify('This claim contradicts the evidence. Resolve the contradiction before revising this part.');
  }
  if (tile.context || tileBusy(tile)) return;
  if (draftProposals.has(tile.id)) return notify('Accept or reject the proposed draft first.');

  const proposal = {
    sourceDraft: tile.draft,
    sourceFingerprint: revisionFingerprint(),
    text: '',
    mode,
    request,
    token: ++proposalToken,
  };
  const id = revisionId(tile);
  const controller = new AbortController();
  draftProposals.set(tile.id, proposal);
  busy.set(id, controller);
  notify('');
  render();

  const job = (async () => {
    let completed = false;
    let outdated = false;
    // Out of date while still listed: something it was written from changed (a tile, the
    // brief, a setting, another tile's draft being written). The author did not stop it,
    // so the proposal must not vanish without a word.
    const stillCurrent = () => {
      if (currentProposal(tile, proposal)) return true;
      outdated = draftProposals.get(tile.id) === proposal;
      return false;
    };
    try {
      const parts = storyTiles().filter(t => t.text.trim());
      const n = parts.indexOf(tile) + 1;
      if (n < 1) throw new Error('Write something in the tile first.');
      const { system, finish } = polishRules(parts);
      const raw = await callModel({
        prompt: revisionPrompt(tile, mode, request, parts, n, proposal.sourceDraft),
        maxTokens: 16000,
        signal: controller.signal,
        system,
        onText: text => {
          if (!stillCurrent()) {
            controller.abort();
            return;
          }
          proposal.text = finish(text);
          proposalTextNodes(tile).forEach(node => { node.textContent = proposal.text; });
        },
      });
      if (!stillCurrent()) return;
      proposal.text = finish(raw);
      if (!proposal.text.trim()) throw new Error('The model returned no text. Try again or pick another model.');
      completed = true;
    } catch (err) {
      if (err.name !== 'AbortError' && currentProposal(tile, proposal)) notify(err.message);
    } finally {
      if (busy.get(id) === controller) busy.delete(id);
      if (!completed && draftProposals.get(tile.id) === proposal) draftProposals.delete(tile.id);
      if (outdated) notify('The proposed draft was dropped because the tiles, the brief or the settings changed while it was being written. The current draft was kept.');
      render();
      renderAllButton();
    }
  })();
  renderAllButton();
  return job;
}

function generateTile(tile) {
  if (!tile.text.trim()) return notify('Write something in the tile first.');
  if (!outputLanguageReady()) return;
  dropStaleChecks();
  if (checkIsCurrent(tile) && tile.check.verdict === 'refuted') {
    return notify('This claim contradicts the evidence. Resolve the contradiction before generating this part.');
  }
  if (tile.draft.trim()) return startRevision(tile, 'alternative');
  if (tileBusy(tile)) return;
  return run(tile.id, async signal => {
    const parts = storyTiles().filter(t => t.text.trim());
    const n = parts.indexOf(tile) + 1;
    const prompt = `${contextBlock()}

Here are all the parts of the article, in order:

${partsBlock(parts)}

Write part ${n} of ${parts.length}. The other parts are there so you know what comes before and after: do not write them and do not repeat what they cover.

- Turn the notes of part ${n} into finished prose. Keep every point they make, in the author's order, and keep the author's phrasing where it already works. If the notes are already finished prose, edit them lightly instead of rewriting.
- ${positionLine(n, parts.length)}
- Length: if the brief gives a length for the whole piece, write this part's share of it, judged by how much its notes hold compared with the other parts. Otherwise write one to three paragraphs.
- Plain paragraphs only: no title, no heading, no Markdown. Use a list only if the notes are a list or the instructions ask for one.`;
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
  const original = {
    text: tile.text,
    context: tile.context,
    draft: tile.draft,
    prompt: tile.prompt,
  };
  const units = numberSplitUnits(original.text);
  if (units.length < 2) return notify('This tile has only one sentence or line, so it was left as it is.');
  return run(tile.id, async signal => {
    render();
    const numbered = JSON.stringify(units.map(({ id, text }) => ({ id, text })));
    const prompt = `Choose where the text should be split into separate tiles, one per distinct thesis or topic.

The text is divided into numbered sentence or paragraph units below as JSON. A boundary ID names the first unit of a new tile. Keep the author's wording: select boundaries only. Do not rewrite, summarise, add or drop any content. Return no replacement text. Return an empty boundaries array when one tile is enough.

Return boundary IDs in strictly ascending order, using only the IDs shown below. A boundary may not be the first unit.

<units-json>
${numbered}
</units-json>`;
    const raw = await callModel({
      prompt, maxTokens: 16000, signal,
      json: SPLIT_JSON, system: SPLIT_SYSTEM,
    });
    const boundaries = parseSplitBoundaries(unfenceSplitReply(raw), units);
    // The model must not overwrite edits made while it was answering. The
    // identity check also covers a tile removed or replaced during the race.
    if (!splitTileVersionMatches(tile, original, state.tiles)) return;
    const pieces = splitOriginalText(original.text, units, boundaries);
    if (pieces.length < 2) return notify('This tile already holds a single topic, so it was left as it is.');
    checkpoint();
    const at = state.tiles.indexOf(tile);
    if (!splitTileVersionMatches(tile, original, state.tiles)) return;
    state.tiles.splice(at, 1, ...pieces.map(text => {
      const next = newTile(text, original.context);
      if (original.prompt) next.prompt = original.prompt;
      return next;
    }));
  });
}

function checkTile(tile) {
  const claim = tile.text.trim();
  if (!claim) return notify('Write the claim in the tile first.');
  const evidence = evidenceSnapshot();
  const context = evidenceBlock(evidence);
  if (!evidence.length) return notify('Add a nonempty context tile first: the check uses evidence tiles, not the brief.');
  return run(checkId(tile), async signal => {
    render();
    const mark = evidenceMark(evidence); // if evidence changes while the model answers, the verdict is dropped
    const prompt = `${context}

Check this claim against the evidence tiles above:

<claim>
${claim}
</claim>`;
    const raw = await callModel({ prompt, maxTokens: 8000, signal, json: CHECK_JSON, system: CHECK_SYSTEM });
    const parsed = parseCheck(raw, evidence);
    if (tile.text.trim() === claim && evidenceMark() === mark
      && evidenceSnapshotKey(evidenceSnapshot()) === evidenceSnapshotKey(evidence)) {
      tile.check = { ...parsed, claim, evidenceSnapshot: evidence, evidenceMark: mark };
    }
  });
}

function generateAll() {
  if (busy.has('all')) return cancel('all');
  if (!outputLanguageReady()) return;
  dropStaleChecks();
  const parts = storyTiles().filter(t => t.text.trim() || t.draft.trim());
  if (!parts.length) return notify('Add at least one tile with text that is not marked as context.');
  if (parts.some(tile => busy.has(checkId(tile)))) {
    return notify('Wait for the claim check to finish before generating the piece.');
  }
  if (!parts.some(tile => !(checkIsCurrent(tile) && tile.check.verdict === 'refuted'))) {
    return notify('Every story part is contradicted by the evidence. Resolve a contradiction before generating the piece.');
  }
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
    `<span>${working ? 'Stop' : 'Generate'}</span>`;
}

// ---------- page wiring ----------
$('#generate-all').onclick = generateAll;
$('#undo').onclick = () => {
  const previous = history.pop();
  if (previous) {
    draftProposals.clear();
    const was = JSON.parse(previous);
    if (Array.isArray(was)) {
      state.tiles = was;
    } else {
      // Every checkpoint replaces the tile objects, so requests writing into the old ones
      // are stopped. The piece is only replaced by a whole-workspace checkpoint, so a
      // tile-level undo leaves a running "Generate piece" alone.
      const whole = Object.hasOwn(was, 'piece');
      [...busy.keys()].filter(id => whole || id !== 'all').forEach(cancel);
      state.tiles = Array.isArray(was.tiles) && was.tiles.length ? was.tiles : [newTile()];
      if (Object.hasOwn(was, 'brief')) {
        state.brief = String(was.brief ?? '');
        $('#brief').value = state.brief;
      }
      if (Object.hasOwn(was, 'outputLanguage')) state.outputLanguage = normalizeOutputLanguage(was.outputLanguage);
      if (Object.hasOwn(was, 'customLanguage')) state.customLanguage = normalizeCustomLanguage(was.customLanguage);
      if (Object.hasOwn(was, 'humanize')) state.humanize = was.humanize !== false;
      if (Object.hasOwn(was, 'piece')) {
        showPiece(String(was.piece ?? ''));
        if (was.piece) setHumanized(was.pieceHumanized === true);
      }
    }
  }
  $('#undo').disabled = !history.length;
  renderLanguageControls();
  render();
};
$('#brief').value = state.brief;
$('#brief').oninput = e => {
  state.brief = e.target.value;
  dropStaleChecks().forEach(unmark);
  renderLanguageControls();
  save();
};

// Output language belongs to the piece, not to an individual model: its control
// sits in the settings dialog, but the value is saved with the piece. Auto keeps its
// selection while showing the language that the brief and story notes currently imply.
function renderLanguageControls() {
  const select = $('#output-language');
  if (!select) return;
  const mode = normalizeOutputLanguage(state.outputLanguage);
  const custom = normalizeCustomLanguage(state.customLanguage);
  state.outputLanguage = mode;
  state.customLanguage = custom;
  if (select.value !== mode) select.value = mode;
  const wrap = $('#custom-language-wrap');
  const input = $('#custom-language');
  if (wrap) wrap.hidden = mode !== 'other';
  if (input && input.value !== custom) input.value = custom;
  if (input) input.setAttribute('aria-required', String(mode === 'other'));
  const resolved = resolveOutputLanguage({ mode, customLanguage: custom, brief: state.brief, parts: storyTiles() });
  const note = $('#language-note');
  if (note) {
    note.textContent = mode === 'auto' && resolved.id !== 'auto'
      ? `Auto currently writes in ${resolved.name}.`
      : mode === 'other' && !custom
        ? 'Enter the language for the article.'
        : '';
  }
  Object.assign(document.body.dataset, {
    outputLanguage: mode,
    resolvedOutputLanguage: resolved.id,
  });
}

$('#output-language').onchange = e => {
  checkpoint();
  state.outputLanguage = normalizeOutputLanguage(e.target.value);
  renderLanguageControls();
  save();
};
let customLanguageEditCheckpointed = false;
$('#custom-language').onfocus = () => { customLanguageEditCheckpointed = false; };
$('#custom-language').onchange = e => {
  if (!customLanguageEditCheckpointed) checkpoint();
  state.customLanguage = normalizeCustomLanguage(e.target.value);
  customLanguageEditCheckpointed = false;
  renderLanguageControls();
  save();
};
$('#custom-language').oninput = e => {
  if (!customLanguageEditCheckpointed) {
    checkpoint();
    customLanguageEditCheckpointed = true;
  }
  // Keep the live field untouched while the author types, including spaces in
  // names such as "Traditional Chinese". Normalisation happens on change/load.
  state.customLanguage = e.target.value;
  save();
};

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
$('#humanize').onchange = e => { checkpoint(); state.humanize = e.target.checked; save(); };

$('#editor-text').oninput = e => {
  const tile = editedTile();
  if (!tile) return;
  tile.text = e.target.value;
  if (tile.check) { delete tile.check; $('#editor-draft .check-note')?.remove(); } // the grid redraws when the editor closes
  if (tile.context) dropStaleChecks();
  renderLanguageControls();
  save();
};
$('#editor-generate').onclick = () => {
  const tile = editedTile();
  if (!tile) return;
  if (busy.has(tile.id)) cancel(tile.id);
  else if (busy.has(revisionId(tile))) cancel(revisionId(tile));
  else generateTile(tile);
};
$('#editor').onclose = () => { editingTile = null; render(); };
$('#revision-submit').onclick = () => {
  const tile = state.tiles.find(t => t.id === revisionTile);
  const request = $('#revision-request').value.trim();
  revisionTile = null;
  $('#revision-dialog').close();
  if (tile) startRevision(tile, 'polish', request);
};
$('#revision-cancel').onclick = () => $('#revision-dialog').close();
$('#revision-dialog').onclose = () => {
  revisionTile = null;
  $('#revision-request').value = '';
};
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
  // Export only checks that still bind to the current claim and evidence.
  dropStaleChecks();
  return {
    app: 'notki-writer', version: 1, savedAt: new Date().toISOString(),
    brief: state.brief,
    outputLanguage: state.outputLanguage,
    customLanguage: state.customLanguage,
    humanize: state.humanize,
    tiles: state.tiles.map(({ id, text, context, draft, prompt, check }) => ({ id, text, context, draft, ...(prompt ? { prompt } : {}), ...(check ? { check } : {}) })),
    piece,
    pieceHumanized: $('#output')?.dataset.humanized === 'true',
  };
}
const saveToDisk = (data = snapshot()) => download(`writer-${data.savedAt.slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
function restore(data) {
  [...busy.keys()].forEach(cancel);
  draftProposals.clear();
  revisionTile = null;
  checkpoint(true); // Undo brings the previous tiles, brief and piece back
  const usedIds = new Set();
  state.tiles = (Array.isArray(data.tiles) ? data.tiles : []).filter(t => t && typeof t === 'object').map(t => {
    const tile = newTile(String(t.text ?? ''), Boolean(t.context));
    const importedId = safeTileId(typeof t.id === 'string' ? t.id.trim() : '');
    if (importedId && !usedIds.has(importedId)) tile.id = importedId;
    usedIds.add(tile.id);
    tile.draft = String(t.draft ?? '');
    if (t.prompt) tile.prompt = String(t.prompt);
    const check = normalizeImportedCheck(t.check);
    if (check) tile.check = check;
    return tile;
  });
  if (!state.tiles.length) state.tiles = [newTile()];
  state.brief = String(data.brief ?? '');
  state.outputLanguage = normalizeOutputLanguage(data.outputLanguage);
  state.customLanguage = normalizeCustomLanguage(data.customLanguage);
  if (Object.hasOwn(data, 'humanize')) state.humanize = data.humanize !== false;
  $('#brief').value = state.brief;
  showPiece(String(data.piece ?? ''));
  if (data.piece) setHumanized(data.pieceHumanized === true);
  renderLanguageControls();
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
const hasWork = () => Boolean(
  state.brief.trim() || piece.trim() || state.outputLanguage !== 'auto' || state.customLanguage.trim()
  || state.tiles.some(t => t.text.trim() || t.draft.trim() || (t.prompt || '').trim())
);
// What a workspace holds, without its name and date: two snapshots are the same work when this matches.
// Tile ids are left out: pieces kept before ids were saved have none, and a new id is not new work.
const workOf = data => JSON.stringify([
  data.brief ?? '', data.outputLanguage ?? 'auto', data.customLanguage ?? '',
  (Array.isArray(data.tiles) ? data.tiles : []).map(tile => (tile && typeof tile === 'object' ? { ...tile, id: undefined } : tile)),
  data.piece ?? '', data.humanize !== false,
]);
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
  restore({ tiles: [], brief: '', piece: '', outputLanguage: 'auto', customLanguage: '' });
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
renderLanguageControls();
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
