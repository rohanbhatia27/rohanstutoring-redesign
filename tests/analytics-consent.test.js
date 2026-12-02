const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const consentScript = fs.readFileSync(path.join(ROOT, 'js/consent.js'), 'utf8');
const analyticsScript = fs.readFileSync(path.join(ROOT, 'js/analytics.js'), 'utf8');

function runConsentScript(storedValue) {
  const appended = [];
  const listeners = {};
  const context = {
    CustomEvent: function CustomEvent(type) {
      this.type = type;
    },
    document: {
      readyState: 'complete',
      body: {
        appendChild(el) {
          appended.push(el);
        },
      },
      createElement(tagName) {
        return {
          tagName,
          id: '',
          setAttribute() {},
          remove() {},
        };
      },
      getElementById(id) {
        if (id === 'consent-banner') return appended.find((el) => el.id === id) || null;
        return {
          addEventListener(type, handler) {
            listeners[id + ':' + type] = handler;
          },
        };
      },
      addEventListener() {},
    },
    localStorage: {
      getItem(key) {
        assert.equal(key, 'rohan_analytics_consent');
        return storedValue;
      },
      setItem() {},
    },
    window: {
      dispatchEvent() {},
    },
  };
  context.window.window = context.window;
  context.window.document = context.document;
  context.window.localStorage = context.localStorage;
  context.window.CustomEvent = context.CustomEvent;

  vm.runInNewContext(consentScript, context);
  return { appended, context };
}

test('analytics consent banner stays hidden after a stored decline', () => {
  const { appended, context } = runConsentScript('denied');

  assert.equal(context.window.__analyticsConsent.granted, false);
  assert.equal(context.window.__analyticsConsent.pending, false);
  assert.equal(appended.length, 0);
});

test('analytics sends GA4 view_item on comprehensive course product pages', () => {
  const appendedScripts = [];
  const context = {
    Date,
    document: {
      currentScript: { dataset: {} },
      readyState: 'complete',
      head: {
        appendChild(script) {
          appendedScripts.push(script);
        },
      },
      querySelector() {
        return null;
      },
      createElement(tagName) {
        return {
          tagName,
          async: false,
          src: '',
        };
      },
      getElementsByTagName() {
        return [{ parentNode: { insertBefore() {} } }];
      },
    },
    window: {
      __analyticsConsent: { granted: true, pending: false },
      location: { pathname: '/courses/comprehensive' },
      addEventListener() {},
    },
  };
  context.window.window = context.window;
  context.window.document = context.document;
  context.window.Date = Date;

  vm.runInNewContext(analyticsScript, context);

  const viewItemCall = context.window.dataLayer
    .map((entry) => Array.from(entry))
    .find(([command, eventName]) => command === 'event' && eventName === 'view_item');

  assert.ok(viewItemCall, 'expected a GA4 view_item event');
  assert.equal(viewItemCall[2].currency, 'AUD');
  assert.equal(viewItemCall[2].value, 1799);
  assert.deepEqual(JSON.parse(JSON.stringify(viewItemCall[2].items)), [{
    item_id: 'comprehensive',
    item_name: 'Comprehensive Course',
    price: 1799,
    quantity: 1,
  }]);
  assert.ok(appendedScripts.some((script) => script.src.includes('googletagmanager.com/gtag/js')));
});

test('analytics standardizes GA4 key event page and resource parameters', () => {
  const context = {
    Date,
    document: {
      currentScript: { dataset: {} },
      readyState: 'complete',
      head: { appendChild() {} },
      querySelector() {
        return null;
      },
      createElement(tagName) {
        return { tagName, async: false, src: '' };
      },
      getElementsByTagName() {
        return [{ parentNode: { insertBefore() {} } }];
      },
    },
    window: {
      __analyticsConsent: { granted: true, pending: false },
      location: { pathname: '/contact' },
      addEventListener() {},
    },
  };
  context.window.window = context.window;
  context.window.document = context.document;
  context.window.Date = Date;

  vm.runInNewContext(analyticsScript, context);
  context.window.gtag('event', 'generate_lead', { form_id: 'contact' });

  const leadCall = context.window.dataLayer
    .map((entry) => Array.from(entry))
    .find(([command, eventName]) => command === 'event' && eventName === 'generate_lead');

  assert.ok(leadCall, 'expected a generate_lead event');
  assert.equal(leadCall[2].page_path, '/contact');
  assert.equal(leadCall[2].resource_key, 'contact');
});

function createAnalyticsContext({ consent, pathname = '/', querySelectorResult = null } = {}) {
  const appendedScripts = [];
  const listeners = {};
  const context = {
    Date,
    document: {
      currentScript: { dataset: {} },
      readyState: 'complete',
      head: {
        appendChild(script) {
          appendedScripts.push(script);
        },
      },
      querySelector(selector) {
        if (querySelectorResult) return querySelectorResult;
        if (typeof selector === 'string' && selector.includes('googletagmanager.com/gtag/js')) {
          return appendedScripts.find((script) => script.src && script.src.includes('googletagmanager.com/gtag/js')) || null;
        }
        return null;
      },
      createElement(tagName) {
        return { tagName, async: false, src: '' };
      },
      getElementsByTagName() {
        return [{ parentNode: { insertBefore() {} } }];
      },
    },
    window: {
      __analyticsConsent: consent,
      location: { pathname },
      addEventListener(type, handler, options) {
        const key = type + (options && options.once ? ':once' : '');
        listeners[key] = listeners[key] || [];
        listeners[key].push(handler);
      },
    },
  };
  context.window.window = context.window;
  context.window.document = context.document;
  context.window.Date = Date;
  return { context, appendedScripts, listeners };
}

test('GA4 stays inactive before analytics consent is granted', () => {
  const pending = createAnalyticsContext({
    consent: { granted: false, pending: true },
  });
  vm.runInNewContext(analyticsScript, pending.context);
  assert.equal(pending.context.window.dataLayer, undefined);
  assert.equal(typeof pending.context.window.gtag, 'undefined');
  assert.equal(pending.appendedScripts.length, 0);
  assert.ok(pending.listeners['consentGranted:once']?.length === 1);

  const denied = createAnalyticsContext({
    consent: { granted: false, pending: false },
  });
  vm.runInNewContext(analyticsScript, denied.context);
  assert.equal(denied.context.window.dataLayer, undefined);
  assert.equal(typeof denied.context.window.gtag, 'undefined');
  assert.equal(denied.appendedScripts.length, 0);
  assert.equal(denied.listeners['consentGranted:once'], undefined);
});

test('GA4 dataLayer commands stay Arguments objects (gtag.js requirement)', () => {
  const { context } = createAnalyticsContext({
    consent: { granted: true, pending: false },
  });
  vm.runInNewContext(analyticsScript, context);
  context.window.gtag('event', 'generate_lead', { form_id: 'contact' });

  const commandEntries = context.window.dataLayer.filter((entry) => (
    entry
    && typeof entry === 'object'
    && typeof entry.length === 'number'
    && typeof entry[0] === 'string'
  ));

  assert.ok(commandEntries.length >= 3, 'expected js/config/event commands');
  for (const entry of commandEntries) {
    assert.equal(
      Object.prototype.toString.call(entry),
      '[object Arguments]',
      `dataLayer command must be Arguments, got ${Object.prototype.toString.call(entry)} for ${Array.from(entry).slice(0, 2)}`
    );
    assert.equal(Array.isArray(entry), false, 'dataLayer command must not be a real Array');
  }

  const config = commandEntries.find((entry) => entry[0] === 'config');
  assert.ok(config, 'expected config command');
  assert.equal(config[1], 'G-H1KDZ561ZE');
});

test('GA4 gtag script is appended once when consent is already granted', () => {
  const { context, appendedScripts } = createAnalyticsContext({
    consent: { granted: true, pending: false },
  });
  vm.runInNewContext(analyticsScript, context);

  const gtagScripts = appendedScripts.filter((script) => (
    script.src === 'https://www.googletagmanager.com/gtag/js?id=G-H1KDZ561ZE'
  ));
  assert.equal(gtagScripts.length, 1);

  // Simulate a second boot attempt that would re-enter initGA4 load path.
  // querySelector now sees the existing script and must not append again.
  const again = createAnalyticsContext({
    consent: { granted: true, pending: false },
    querySelectorResult: { src: 'https://www.googletagmanager.com/gtag/js?id=G-H1KDZ561ZE' },
  });
  vm.runInNewContext(analyticsScript, again.context);
  assert.equal(again.appendedScripts.length, 0);
});
