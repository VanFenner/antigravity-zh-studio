import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/injector.js', import.meta.url), 'utf8');
// Run the production translator and lifecycle with visual effects and HTTP panels disabled.
const injected = source.replace('window[GLOBAL_KEY] = state;', `
  for (const fn of ['syncCustomCss','syncTheme','syncBgMedia','syncEffects','syncPixelOffice','syncDock']) {
    state[fn] = () => {};
  }
  window[GLOBAL_KEY] = state;
`);

function fixture(fetch) {
  const element = (parent, tagName, className = '') => {
    const attrs = new Map();
    const el = {
      nodeType: 1, tagName, parentElement: parent, children: [], isConnected: true, className,
      hasAttribute: key => attrs.has(key),
      getAttribute: key => attrs.get(key) ?? null,
      setAttribute: (key, value) => attrs.set(key, value),
      removeAttribute: key => attrs.delete(key),
      closest(selectors) {
        for (let p = this; p; p = p.parentElement) {
          const all = selectors.split(',').map(v => v.trim());
          if (all.includes('.' + p.className) || all.includes(p.tagName.toLowerCase())) return p;
        }
        return null;
      },
    };
    parent?.children.push(el);
    return el;
  };
  const text = (parent, value) => {
    const node = { nodeType: 3, nodeValue: value, parentElement: parent, isConnected: true };
    parent.children.push(node);
    return node;
  };
  const body = element(null, 'BODY');
  const button = element(body, 'BUTTON');
  button.setAttribute('title', 'Save');
  const label = text(button, 'Save');
  const document = {
    body, documentElement: body, getElementById: () => null,
    createTreeWalker(root, mask, filter) {
      const queue = [...(root.children || [])];
      return { nextNode() {
        while (queue.length) {
          const node = queue.shift();
          if (filter?.acceptNode(node) === 2) continue;
          queue.unshift(...(node.children || []));
          if (mask & (node.nodeType === 1 ? 1 : 4)) return node;
        }
        return null;
      } };
    },
  };
  const window = {};
  const timers = new Set();
  const legacyChanges = [];
  class MutationObserver {
    constructor(cb) { this.callback = cb; }
    disconnect() {}
    observe(root, options) { this.options = options; }
    takeRecords() { return legacyChanges.splice(0); }
  }
  const inject = vm.runInNewContext(injected, {
    fetch, window, document, MutationObserver, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  });
  const dict = { Save: '保存', Cancel: '取消' };
  inject({ dict });
  const state = window.__AGY_ZH_PLUGIN__;
  function mutate(...records) {
    const { options, callback } = state.observer;
    for (const r of records) assert.equal(options[r.type], true, r.type);
    callback(records);
    for (const fn of timers) fn();
    timers.clear();
  }
  return { body, button, label, element, text, inject, state, dict, mutate, legacyChanges };
}

test('reused text and title nodes track the new source across locale changes', () => {
  const { button, label, inject, mutate } = fixture();
  assert.equal(label.nodeValue, '保存');
  label.nodeValue = 'Cancel';
  button.setAttribute('title', 'Cancel');
  mutate({ type: 'characterData', target: label }, { type: 'attributes', target: button, attributeName: 'title' });
  assert.equal(label.nodeValue, '取消');
  assert.equal(button.getAttribute('title'), '取消');
  inject({ locale: 'en' });
  assert.equal(label.nodeValue, 'Cancel');
  assert.equal(button.getAttribute('title'), 'Cancel');
  label.nodeValue = 'Save';
  inject({ locale: 'zh-CN' });
  assert.equal(label.nodeValue, '保存');
});

test('immediate language switch does not overwrite pending host changes or recreate removed attributes', () => {
  const { button, label, inject } = fixture();
  label.nodeValue = 'Other';
  button.removeAttribute('title');
  inject({ locale: 'en' });
  assert.equal(label.nodeValue, 'Other');
  assert.equal(button.hasAttribute('title'), false);
});

test('dictionary refresh, removal and hot replacement keep the latest source', () => {
  const { button, label, inject, state, dict } = fixture();
  inject({ dict: { Save: '存储' } });
  assert.equal(label.nodeValue, '存储');
  inject({ dict: {} });
  assert.equal(label.nodeValue, 'Save');
  assert.equal(button.getAttribute('title'), 'Save');
  inject({ dict });
  state.version--;
  inject({ dict, locale: 'en' });
  assert.equal(label.nodeValue, 'Save');
  assert.equal(button.getAttribute('title'), 'Save');
});

test('v26 migration preserves host changes when the legacy restorer writes stale originals', () => {
  const { label, button, state, inject, legacyChanges } = fixture();
  state.version = 26;
  delete state.restoreSubtree;
  label.nodeValue = 'Cancel';
  button.removeAttribute('title');
  state.applyAll = () => {
    legacyChanges.push({ target: label, attributeName: null, oldValue: label.nodeValue });
    legacyChanges.push({ target: button, attributeName: 'title', oldValue: button.getAttribute('title') });
    label.nodeValue = 'Save';
    button.setAttribute('title', 'Save');
  };
  inject({ locale: 'en' });
  assert.equal(label.nodeValue, 'Cancel');
  assert.equal(button.hasAttribute('title'), false);
});

test('skips live chat and code descendants even when inserted directly', () => {
  const { body, element, text, mutate } = fixture();
  for (const [tag, cls] of [['PRE', ''], ['DIV', 'prose'], ['DIV', 'markdown-body']]) {
    const child = element(element(body, tag, cls), 'SPAN');
    const node = text(child, 'Save');
    mutate({ type: 'childList', target: child, addedNodes: [node], removedNodes: [] });
    assert.equal(node.nodeValue, 'Save');
  }
});

test('removing a translated subtree releases plugin-owned text and pending work', () => {
  const { button, label, body, state, mutate } = fixture();
  body.children.length = 0;
  button.isConnected = label.isConnected = false;
  mutate({ type: 'childList', target: body, addedNodes: [], removedNodes: [button] });
  assert.equal(label.nodeValue, 'Save');
  assert.equal(button.getAttribute('title'), 'Save');
  assert.equal(state.pendingRoots?.size || 0, 0);
});

test('CLI refresh preserves the live session and daemon rotation replaces it',async () => {
  const sent = [];
  const {inject,state} = fixture(async (url,opts) => {
    sent.push([url,opts.headers['X-Studio-Session']]);
    return {text:async()=>'{"ok":true}'};
  });
  const apiBase = 'http://127.0.0.1:9223';
  inject({sessionKey:'first',apiBase});
  await state.apiPost('/config');
  inject({apiBase});
  await state.apiPost('/config');
  inject({sessionKey:'second',apiBase});
  await state.apiPost('/config');
  assert.deepEqual(sent,['first','first','second'].map(key => [apiBase+'/config',key]));
  assert.equal(state.sessionKey,undefined);
});
