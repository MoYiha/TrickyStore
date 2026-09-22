'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const policySource = fs.readFileSync(path.join(root, 'module/template/webroot/policy.js'), 'utf8');
const uxSource = fs.readFileSync(path.join(root, 'module/template/webroot/ux.js'), 'utf8');

// Part A: help and master-card leaves must carry translation keys so the
// runtime localizer re-resolves them on language switch.
assert.ok(
  policySource.includes('<summary data-i18n="What does this do?">'),
  'help expander summary must carry its translation key',
);
assert.ok(
  policySource.includes('<strong data-i18n="Identity Engine">'),
  'identity master title must carry its translation key',
);
assert.ok(
  policySource.includes('data-i18n="All Identity enable/disable controls live on Dashboard. Turn Identity on to reveal its child switches."'),
  'identity master description must carry its translation key',
);

// Part B: execute the real markup with stubbed collaborators and prove the
// keys land in the rendered output.
const helpStart = policySource.indexOf('function helpMarkup');
const helpEnd = policySource.indexOf('function policyFeatureFromMarkup', helpStart);
assert.ok(helpStart >= 0 && helpEnd > helpStart, 'help markup block is missing');
const cardsStart = policySource.indexOf('function identityFeatureCardsMarkup');
const cardsEnd = policySource.indexOf('function identityControlsMarkup', cardsStart);
assert.ok(cardsStart >= 0 && cardsEnd > cardsStart, 'identity cards markup block is missing');

function renderIdentityCards() {
  const context = {
    console,
    legacyConfig: { telephony: true, spoof_enabled: true },
    policyState: {
      features: { telephonyIdentity: true, attestationIdentity: true },
      activeProfile: null,
    },
    FEATURE_KEYS: [],
    policyIdentityEnabled: () => true,
    escapeHtml: (value) => String(value),
    pickerText: (key, fallback) => fallback,
    switchMarkup: (id, checked) => `<input id="${id}"${checked ? ' checked' : ''}>`,
    helpMarkup: null,
    cardMarkup: (id, title, desc, checked, children) => `<card id="${id}">${children || ''}</card>`,
  };
  context.window = context;
  context.global = context;
  vm.createContext(context);
  vm.runInContext(`${policySource.slice(helpStart, helpEnd)}\n${policySource.slice(cardsStart, cardsEnd)}\nthis.cards = identityFeatureCardsMarkup;`, context, {
    filename: 'policy.js#identity-help',
  });
  return vm.runInContext(`this.cards('ct_ident')`, context, { filename: 'policy.js#identity-help-call' });
}

const openHtml = renderIdentityCards();
assert.ok(
  openHtml.includes('<summary data-i18n="What does this do?">What does this do?</summary>'),
  'rendered help summary must keep its key and English default',
);
assert.ok(
  openHtml.includes('<strong data-i18n="Identity Engine">Identity Engine</strong>'),
  'rendered master title must keep its key and English default',
);
assert.ok(
  openHtml.includes('data-i18n="All Identity enable/disable controls live on Dashboard. Turn Identity on to reveal its child switches."'),
  'rendered master description must keep its key',
);

// Part C: every key above must resolve in all nine locales.
const localeIdsMatch = uxSource.match(/LOCALE_IDS=\[([^\]]*)\]/);
assert.ok(localeIdsMatch, 'locale id list is missing');
const localeIds = [...localeIdsMatch[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
assert.deepStrictEqual(
  localeIds,
  ['zh-CN', 'es', 'de', 'ru', 'id', 'hi', 'ar'],
  'locale id order must match catalog columns',
);
const helpKeys = [
  'What does this do?',
  'Identity Engine',
  'All Identity enable/disable controls live on Dashboard. Turn Identity on to reveal its child switches.',
];
for (const key of helpKeys) {
  const start = uxSource.indexOf(`["${key}",`);
  assert.ok(start >= 0, `complete catalog row is missing for: ${key.slice(0, 40)}`);
  const end = uxSource.indexOf(']', start);
  const cells = uxSource.slice(start, end).split('","').map(cell => cell.replace(/^(\["?|")/, '').trim());
  assert.strictEqual(cells[0], key, 'catalog row starts with the wrong key');
  assert.strictEqual(cells.length, localeIds.length + 1, `catalog row has wrong cell count for: ${key.slice(0, 40)}`);
  for (const cell of cells) {
    assert.ok(cell.length > 0, `catalog row has an empty cell for: ${key.slice(0, 40)}`);
  }
}

// Part D: the locale-ready hook re-renders exactly when a previous render
// happened without translations.
const fnStart = policySource.indexOf('function handleI18nReady(){');
assert.ok(fnStart >= 0, 'locale-ready hook is missing');
const fnEnd = policySource.indexOf('}', fnStart) + 1;
const fnCode = policySource.slice(fnStart, fnEnd);
assert.ok(fnCode.includes('renderAll();}'), 'locale-ready hook must end by re-rendering');

function runHook({ hasState, stale, ready }) {
  let calls = 0;
  const context = {
    console,
    policyState: hasState ? { features: {} } : null,
    policyRenderWithoutI18n: stale,
    i18nReady: () => ready,
    renderAll() { calls += 1; },
  };
  context.window = context;
  context.global = context;
  vm.createContext(context);
  vm.runInContext(`${fnCode}\nthis.hook = handleI18nReady;`, context, { filename: 'policy.js#i18n-hook' });
  vm.runInContext('this.hook()', context, { filename: 'policy.js#i18n-hook-call' });
  return { calls, stale: context.policyRenderWithoutI18n };
}

let result = runHook({ hasState: true, stale: true, ready: true });
assert.strictEqual(result.calls, 1, 'stale render without translations must re-render once ready');
result = runHook({ hasState: true, stale: false, ready: true });
assert.strictEqual(result.calls, 0, 'fresh render must not re-render');
result = runHook({ hasState: false, stale: true, ready: true });
assert.strictEqual(result.calls, 0, 'missing policy state must not re-render');
result = runHook({ hasState: true, stale: true, ready: false });
assert.strictEqual(result.calls, 0, 'missing translations must not re-render');
assert.strictEqual(result.stale, true, 'stale flag must survive until translations arrive');

// Part E: wiring contracts across the two runtime owners.
assert.ok(
  policySource.includes('policyRenderWithoutI18n=!i18nReady()'),
  'renderAll must record whether translations were ready',
);
assert.ok(
  policySource.includes("addEventListener('ct_retranslate',handleI18nReady)"),
  'policy must listen for the locale-ready event exactly once',
);
assert.ok(
  uxSource.includes("dispatchEvent(new global.CustomEvent('ct_retranslate'))"),
  'ux startup must announce translation readiness',
);

console.log('Identity help i18n regression checks passed');
