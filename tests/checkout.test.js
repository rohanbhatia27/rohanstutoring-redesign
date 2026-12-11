const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  COHORT_STATUSES,
  CATALOG,
  getCohortStatusForSlug,
} = require('../js/catalog.js');

const {
  EMAIL_PATTERN,
  PRODUCTS,
  fmtPrice,
  getProductFromSearch,
  getInitialSelection,
  getOrderBumpConfig,
  updateSelectionPrice,
  getPaymentModeOptions,
  getInstalmentPlanSummary,
  buildPaymentModeMarkup,
  buildInstalmentSummaryMarkup,
  renderSummaryMarkup,
  buildOrderBumpMarkup,
  buildCheckoutAssuranceMarkup,
  buildInstalmentLinkMarkup,
  getPrimaryButtonLabel,
  getPayButtonLabel,
  getPayButtonPendingLabel,
  getSuccessMessage,
  getSuccessActionMarkup,
  buildSuccessUrl,
  getSuccessState,
  isProductAvailable,
  buildPurchaseItems,
  buildPurchaseAnalyticsPayload,
  getGaClientIdFromCookie,
  getGaSessionIdFromCookie,
  trackGa4BeginCheckoutOnce,
  trackGa4AddPaymentInfo,
  buildEssayUploadUrl,
  getApiServerErrorMessage,
  getCheckoutSubmissionErrorMessage,
  parseApiResponse,
  fetchCheckoutConfig,
  fetchPaymentIntentStatus,
  fetchPayPalOrderStatus,
  getSuccessPageTitle,
  getCustomerPayload,
  buildCheckoutPayload,
  initCheckoutPage,
  initSuccessPage,
  isPayPalEligible,
  initPayPalButtons,
} = require('../js/checkout.js');
const createCheckoutHandler = require('../api/create-checkout.js');
const createPaymentIntentHandler = createCheckoutHandler;
const createInstalmentSessionHandler = createCheckoutHandler;

// The instalment machinery only serves sold-out cohort products right now.
// Treat them as available for the duration of a test so the coverage keeps
// running for when enrolments reopen.
function withAvailableProducts(slugs, fn) {
  return async () => {
    const unavailable = createCheckoutHandler.UNAVAILABLE_PRODUCTS;
    const reopened = slugs.filter((slug) => unavailable.delete(slug));
    try {
      await fn();
    } finally {
      reopened.forEach((slug) => unavailable.add(slug));
    }
  };
}
const kit = require('../api/_lib/_kit.js');
const payPalOrderHandler = require('../api/paypal-order.js');
const createPayPalOrderHandler = payPalOrderHandler;
const capturePayPalOrderHandler = payPalOrderHandler;
const paypalOrderStatusHandler = require('../api/payment-status.js');
const paypalWebhookHandler = require('../api/paypal-webhook.js');
const paypalValidation = require('../api/_lib/_paypal-order-validation.js');
const paymentIntentStatusHandler = require('../api/payment-status.js');
const stripeWebhookHandler = require('../api/stripe-webhook.js');
const publicConfigHandler = createCheckoutHandler;
const validateCouponHandler = createCheckoutHandler;

test('legacy checkout compatibility route files are removed', () => {
  const legacyRoutes = [
    'create-payment-intent.js',
    'create-instalment-session.js',
    'create-paypal-order.js',
    'capture-paypal-order.js',
    'stripe-health.js',
    'retry-fulfillment.js',
  ];

  for (const route of legacyRoutes) {
    assert.equal(
      fs.existsSync(path.join(__dirname, '..', 'api', route)),
      false,
      `${route} should be deleted; its behaviour now lives in create-checkout.js / paypal-order.js / admin.js`
    );
  }
});

test('checkout consolidation keeps the merged handlers callable', () => {
  assert.equal(typeof createCheckoutHandler, 'function');
  assert.equal(typeof payPalOrderHandler, 'function');
  assert.equal(typeof require('../api/admin.js'), 'function');
});

function createJsonResponseRecorder() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function createCheckoutSubmitTestEnv(productSearch = '?product=comprehensive') {
  const payBtn = { disabled: true, hidden: false };
  const payBtnLabel = { textContent: '' };
  const paymentModeSlot = {
    hidden: true,
    innerHTML: '',
    listeners: {},
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
  };
  const cardError = {
    hidden: true,
    textContent: '',
    focus() {},
    scrollIntoView() {},
  };
  const fullInput = { value: 'full', checked: true };
  const instalmentInput = { value: 'instalments', checked: false };
  const optionFactory = (input) => ({
    classList: { toggle() {} },
    querySelector(selector) {
      return selector === '.payment-mode-option__input' ? input : null;
    },
  });
  const form = {
    submitHandler: null,
    addEventListener(type, handler) {
      if (type === 'submit') this.submitHandler = handler;
    },
  };
  const elements = {
    '#checkout-grid': { hidden: true },
    '#checkout-not-found': { hidden: true, innerHTML: '' },
    '#checkout-summary': {
      innerHTML: '',
      querySelector() {
        return null;
      },
    },
    '#payment-mode-slot': paymentModeSlot,
    '#pay-btn': payBtn,
    '#pay-btn-label': payBtnLabel,
    '#card-error': cardError,
    '#checkout-upsell-slot': { hidden: true, innerHTML: '' },
    '#instalment-summary-slot': { hidden: true, innerHTML: '' },
    '#card-element-wrap': { hidden: false },
    '#card-element': { hidden: false },
    '#checkout-form': form,
    '#instalment-link': { hidden: true, href: '', innerHTML: '' },
    '#first-name': { value: 'Jane' },
    '#last-name': { value: 'Smith' },
    '#email': {
      value: 'jane@example.com',
      checkValidity() {
        return true;
      },
    },
    '#phone': { value: '+61 400 111 222' },
    '#billing-address': { value: '123 Test Street' },
    '#terms-accepted': { checked: true },
    '#gmail-note': { hidden: true },
    '#essay-banner': { hidden: true },
    '#paypal-button-container': { hidden: true, dataset: {} },
    '#payment-method-toggle': { hidden: true },
    '#tab-card': { addEventListener() {}, classList: { add() {}, remove() {} } },
    '#tab-paypal': { addEventListener() {}, classList: { add() {}, remove() {} } },
    '#coupon-toggle': { addEventListener() {}, setAttribute() {} },
    '#coupon-form': { hidden: true },
    '#coupon-code': { value: '', disabled: false, focus() {}, addEventListener() {} },
    '#coupon-apply': { disabled: false, textContent: 'Apply', addEventListener() {} },
    '#coupon-feedback': { textContent: '', hidden: true, className: '' },
  };

  return {
    payBtn,
    payBtnLabel,
    paymentModeSlot,
    fullInput,
    instalmentInput,
    form,
    windowObject: {
      location: {
        search: productSearch,
        href: '',
      },
    },
    documentObject: {
      title: '',
      querySelector(selector) {
        return elements[selector] || null;
      },
      querySelectorAll(selector) {
        if (selector === '.payment-mode-option') {
          return [optionFactory(fullInput), optionFactory(instalmentInput)];
        }
        if (selector === '.payment-mode-option__input') {
          return [fullInput, instalmentInput];
        }
        return [];
      },
    },
    elements,
  };
}

test('fmtPrice formats whole and decimal amounts', () => {
  assert.equal(fmtPrice(599), '599');
  assert.equal(fmtPrice(1070), '1,070');
  assert.equal(fmtPrice(34.99), '34.99');
});

test('getProductFromSearch resolves a valid product slug', () => {
  const product = getProductFromSearch('?product=advanced');

  assert.equal(product.name, PRODUCTS.advanced.name);
});

test('getProductFromSearch resolves s1-comprehensive and s2-comprehensive', () => {
  assert.equal(getProductFromSearch('?product=s1-comprehensive').name, PRODUCTS['s1-comprehensive'].name);
  assert.equal(getProductFromSearch('?product=s2-comprehensive').name, PRODUCTS['s2-comprehensive'].name);
});

test('cohort course availability is driven by centralized statuses', () => {
  assert.equal(COHORT_STATUSES.liveCoaching.status, 'open');
  assert.equal(COHORT_STATUSES.soldOut.status, 'soldOut');
  assert.equal(COHORT_STATUSES.enrolmentClosed.status, 'closed');

  // S2-only enrolment is closed for the summer cohort.
  assert.equal(getCohortStatusForSlug('s2-comprehensive'), COHORT_STATUSES.enrolmentClosed);
  assert.equal(CATALOG['s2-comprehensive'].available, false);

  // Comprehensive, S1-only and Mastery are sold out.
  for (const slug of ['comprehensive', 's1-comprehensive', 'mastery']) {
    assert.equal(getCohortStatusForSlug(slug), COHORT_STATUSES.soldOut);
    assert.equal(CATALOG[slug].available, false, `${slug} should be sold out`);
  }
});

test('create-payment-intent rejects unavailable products before Stripe', async () => {
  const slugs = ['s1-rescue-sprint', 's2-rescue-sprint'];

  for (const slug of slugs) {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug,
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();
    let createCalled = false;

    createPaymentIntentHandler.__setStripeFactory(() => ({
      paymentIntents: {
        create: async () => {
          createCalled = true;
          return { id: 'pi_test', client_secret: 'pi_test_secret' };
        },
      },
      promotionCodes: { list: async () => ({ data: [] }) },
    }));

    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    await createPaymentIntentHandler(req, res);

    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: 'This product is currently unavailable.' });
    assert.equal(createCalled, false, `${slug} should not create a PaymentIntent`);
  }

  delete process.env.STRIPE_SECRET_KEY;
  createPaymentIntentHandler.__resetForTests();
});

test('getInitialSelection defaults private mentoring to the 10-class pack and essay collection bump', () => {
  const selection = getInitialSelection('private-mentoring', PRODUCTS['private-mentoring']);

  assert.deepEqual(selection, {
    pageSlug: 'private-mentoring',
    apiSlug: 'mentoring-pack',
    basePrice: 1070,
    price: 1070,
    packageIndex: 1,
    upsell: {
      slug: 'essay-collection',
      title: 'Add the Essay Collection',
      description: '25 essays scored 80+  Immediate access',
      price: 79,
      badge: 'Optional add-on',
    },
    upsellSelected: false,
    secondUpsell: null,
    secondUpsellSelected: false,
    couponCode: null,
    couponDiscount: null,
    couponAmount: 0,
  });
});

test('getOrderBumpConfig returns the configured order bump per product', () => {
  assert.deepEqual(getOrderBumpConfig('blueprint'), {
    slug: 'mentoring-single',
    title: 'Add one 1:1 Strategy Class with a Top GAMSAT Tutor',
    description: 'A private 1-hour session with a top GAMSAT tutor to build a personalised study plan, target your weak areas, and answer any questions about the Blueprint.',
    price: 99,
    priceWas: 119,
    badge: 'Blueprint-only offer',
    lockRuntimePrice: true,
  });

  assert.deepEqual(getOrderBumpConfig('comprehensive'), {
    slug: 'mentoring-single',
    title: 'Add one 1:1 Strategy Class With Rohan',
    description: 'A private 40 minute 1:1 session with Rohan before the course begins. Build your study plan, target your weak areas, and go into Week 1 with a clear direction.',
    price: 99,
    priceWas: 119,
    badge: 'Enrolment-only offer',
    lockRuntimePrice: true,
  });

  assert.deepEqual(getOrderBumpConfig('advanced'), {
    slug: 'essay-collection',
    title: 'Add the Essay Collection',
    description: '25 essays scored 80+  Immediate access',
    price: 79,
    badge: 'Optional add-on',
  });

  assert.deepEqual(getOrderBumpConfig('mastery'), {
    slug: 'mentoring-single',
    title: 'Add extra 1:1 classes',
    description: 'Add as many private strategy classes as you want at the Mastery-only rate.',
    price: 99,
    priceWas: 119,
    badge: 'Mastery-only offer',
    quantityEnabled: true,
    quantityLabel: 'Extra classes',
    minQuantity: 1,
    lockRuntimePrice: true,
  });
});

test('catalog integrity: all purchasable slugs have positive priceCents, required fields, and valid upsell targets', () => {
  const { CATALOG } = require('../js/catalog.js');
  const REQUIRED_FIELDS = ['slug', 'name', 'title', 'available', 'successType', 'isDigital'];

  Object.entries(CATALOG).forEach(([slug, entry]) => {
    REQUIRED_FIELDS.forEach((field) => {
      assert.notEqual(entry[field], undefined, `${slug} missing field: ${field}`);
    });

    if (entry.priceCents !== null) {
      assert.ok(entry.priceCents > 0, `${slug} priceCents must be positive`);
    }

    (entry.allowedUpsells || []).forEach((upsellSlug) => {
      assert.ok(CATALOG[upsellSlug], `${slug} upsell target '${upsellSlug}' does not exist in catalog`);
      assert.ok(CATALOG[upsellSlug].priceCents > 0, `${slug} upsell target '${upsellSlug}' has no price`);
    });

    Object.keys(entry.upsellPriceOverrides || {}).forEach((upsellSlug) => {
      assert.ok(
        (entry.allowedUpsells || []).includes(upsellSlug),
        `${slug} has upsellPriceOverride for '${upsellSlug}' but it's not in allowedUpsells`
      );
    });

    if (entry.orderBump) {
      assert.ok(entry.orderBump.slug, `${slug} orderBump missing slug`);
      assert.ok(CATALOG[entry.orderBump.slug], `${slug} orderBump target '${entry.orderBump.slug}' does not exist`);
    }
  });
});

test('renderSummaryMarkup renders standard products with included features', () => {
  const markup = renderSummaryMarkup(PRODUCTS.blueprint, getInitialSelection('blueprint', PRODUCTS.blueprint));

  assert.match(markup, /Rohan's Blueprint/);
  assert.match(markup, /What's included/);
  assert.match(markup, /\$599 AUD/);
});

test('comprehensive checkout summary uses the date-free course title without cohort tagline', () => {
  const markup = renderSummaryMarkup(PRODUCTS.comprehensive, getInitialSelection('comprehensive', PRODUCTS.comprehensive));

  assert.match(markup, /GAMSAT S1 &amp; S2 Comprehensive Course/);
  assert.doesNotMatch(markup, /June 2026 Start/);
  assert.doesNotMatch(markup, /live classes  50\+ hrs content  September cohort/);
});

test('checkout page uses local payment provider logo assets', () => {
  const html = fs.readFileSync(path.join(__dirname, '../checkout/index.html'), 'utf8');
  const logoFiles = [
    '../assets/payment/visa-desktop.png',
    '../assets/payment/mastercard-desktop.png',
    '../assets/payment/amex-desktop.png',
  ];

  for (const logoFile of logoFiles) {
    assert.match(html, new RegExp(logoFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(fs.existsSync(path.join(__dirname, '../checkout', logoFile)), true);
  }

  assert.doesNotMatch(html, /stripe\.svg/);
});

test('renderSummaryMarkup renders mentoring selector with active default package', () => {
  const product = PRODUCTS['private-mentoring'];
  const markup = renderSummaryMarkup(product, getInitialSelection('private-mentoring', product));

  assert.match(markup, /Choose your package/);
  assert.match(markup, /type="radio"/);
  assert.match(markup, /role="radiogroup"/);
  assert.match(markup, /pkg-option pkg-option--active/);
  assert.match(markup, /\$1,070 AUD/);
});

test('renderSummaryMarkup keeps essay-marking summary focused on the core order', () => {
  const markup = renderSummaryMarkup(PRODUCTS['essay-marking'], getInitialSelection('essay-marking', PRODUCTS['essay-marking']));

  assert.doesNotMatch(markup, /checkout-upsell/);
  assert.match(markup, /Total due today/);
});

test('buildOrderBumpMarkup renders an unchecked opt-in card', () => {
  const markup = buildOrderBumpMarkup(getOrderBumpConfig('advanced'), getInitialSelection('advanced', PRODUCTS.advanced));

  assert.match(markup, /type="checkbox"/);
  assert.match(markup, /id="order-bump-toggle"/);
  assert.match(markup, /Add the Essay Collection/);
  assert.match(markup, /\+\$79/);
  assert.doesNotMatch(markup, /checked/);
});

test('buildOrderBumpMarkup renders the comprehensive enrolment-only discount with strikethrough pricing', () => {
  const markup = buildOrderBumpMarkup(
    getOrderBumpConfig('comprehensive'),
    getInitialSelection('comprehensive', PRODUCTS.comprehensive)
  );

  assert.match(markup, /Enrolment-only offer/);
  assert.match(markup, /\$119/);
  assert.match(markup, /\+\$99/);
});

test('buildOrderBumpMarkup renders quantity controls for the mastery extra class add-on', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.upsellSelected = true;
  selection.upsellQuantity = 4;
  updateSelectionPrice(selection);

  const markup = buildOrderBumpMarkup(getOrderBumpConfig('mastery'), selection);

  assert.match(markup, /type="number"/);
  assert.match(markup, /id="order-bump-quantity"/);
  assert.match(markup, /value="4"/);
  assert.match(markup, /\+\$99 each/);
});

test('buildCheckoutAssuranceMarkup renders compact trust proof for the payment step', () => {
  const markup = buildCheckoutAssuranceMarkup();

  assert.match(markup, /checkout-assurance/);
  assert.match(markup, /Encrypted card payment/);
  assert.match(markup, /Refund guarantee honoured/);
  assert.match(markup, /Receipt sent automatically/);
});

test('buildInstalmentLinkMarkup renders instalment plans as a deliberate checkout option', () => {
  const markup = buildInstalmentLinkMarkup(PRODUCTS.mastery);

  assert.match(markup, /checkout-instalment-link__eyebrow/);
  assert.match(markup, /Pay in 4 instalments/);
  assert.match(markup, /4 × \$749 instalments/);
  // The instalment total must be disclosed: $2,996 is $297 more than paying
  // $2,699 upfront, and a buyer should not have to work that out themselves.
  assert.match(markup, /\(\$2,996 total\)/);
  assert.match(markup, /Opens secure Stripe instalment checkout/);
});

test('getPaymentModeOptions returns instalment mode for the cohort programs', () => {
  assert.deepEqual(getPaymentModeOptions('comprehensive'), ['full', 'instalments']);
  assert.deepEqual(getPaymentModeOptions('mastery'), ['full', 'instalments']);
  assert.deepEqual(getPaymentModeOptions('blueprint'), ['full', 'afterpay']);
  assert.deepEqual(getPaymentModeOptions('advanced'), ['full']);
});

test('buildPaymentModeMarkup renders Afterpay as a Blueprint payment option', () => {
  const markup = buildPaymentModeMarkup(
    'blueprint',
    getInitialSelection('blueprint', PRODUCTS.blueprint)
  );

  assert.match(markup, /Pay in 4 with Afterpay/);
  assert.match(markup, /value="afterpay"/);
  assert.match(markup, /Redirects to Afterpay to finish checkout/);
});

test('getInstalmentPlanSummary returns first payment and future monthly copy for mastery', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.paymentMode = 'instalments';

  const summary = getInstalmentPlanSummary(selection);

  assert.equal(summary.dueToday, 749);
  assert.equal(summary.futurePaymentAmount, 749);
  assert.match(summary.futurePaymentCopy, /3 monthly payments/);
});

test('getInstalmentPlanSummary adds the mastery mentoring bump to the first instalment only', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.paymentMode = 'instalments';
  selection.upsellSelected = true;
  updateSelectionPrice(selection);

  const summary = getInstalmentPlanSummary(selection);

  assert.equal(summary.dueToday, 848);
  assert.equal(summary.futurePaymentAmount, 749);
});

test('getInstalmentPlanSummary spreads a fixed coupon over mastery instalments', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.paymentMode = 'instalments';
  selection.couponDiscount = { type: 'fixed', value: 200 };
  updateSelectionPrice(selection);

  const summary = getInstalmentPlanSummary(selection);

  assert.equal(summary.dueToday, 699);
  assert.equal(summary.futurePaymentAmount, 699);
  assert.match(summary.futurePaymentCopy, /\$699/);
});

test('buildPaymentModeMarkup renders full and instalment options for eligible products', () => {
  const markup = buildPaymentModeMarkup(
    'mastery',
    getInitialSelection('mastery', PRODUCTS.mastery)
  );

  assert.match(markup, /Pay in full/);
  assert.match(markup, /Pay in 4 monthly payments/);
  assert.match(markup, /payment-mode-toggle/);
});

test('buildInstalmentSummaryMarkup explains due today and future payments', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.paymentMode = 'instalments';

  const markup = buildInstalmentSummaryMarkup(selection);

  assert.match(markup, /Due today/);
  assert.match(markup, /Then 3 monthly payments/);
  assert.match(markup, /Stripe will email you to update your card/);
});

test('initCheckoutPage keeps the pay button disabled until checkout is ready', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  const configRequest = createDeferred();
  const payBtn = { disabled: true, hidden: false };
  const payBtnLabel = { textContent: '' };
  const paymentModeSlot = {
    hidden: true,
    innerHTML: '',
    listeners: {},
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
  };
  const fullInput = { value: 'full', checked: true };
  const instalmentInput = { value: 'instalments', checked: false };
  const optionFactory = (input) => ({
    classList: { toggle() {} },
    querySelector(selector) {
      return selector === '.payment-mode-option__input' ? input : null;
    },
  });
  const elements = {
    '#checkout-grid': { hidden: true },
    '#checkout-not-found': { hidden: true, innerHTML: '' },
    '#checkout-summary': {
      innerHTML: '',
      querySelector() {
        return null;
      },
    },
    '#payment-mode-slot': paymentModeSlot,
    '#pay-btn': payBtn,
    '#pay-btn-label': payBtnLabel,
    '#card-error': {
      hidden: true,
      textContent: '',
      focus() {},
      scrollIntoView() {},
    },
    '#checkout-upsell-slot': { hidden: true, innerHTML: '' },
    '#instalment-summary-slot': { hidden: true, innerHTML: '' },
    '#card-element-wrap': { hidden: false },
    '#card-element': { hidden: false },
    '#checkout-form': { addEventListener() {} },
    '#instalment-link': { hidden: true, href: '', innerHTML: '' },
  };

  global.window = {
    location: {
      search: '?product=blueprint',
    },
  };
  global.document = {
    title: '',
    querySelector(selector) {
      return elements[selector] || null;
    },
    querySelectorAll(selector) {
      if (selector === '.payment-mode-option') {
        return [optionFactory(fullInput), optionFactory(instalmentInput)];
      }
      if (selector === '.payment-mode-option__input') {
        return [fullInput, instalmentInput];
      }
      return [];
    },
  };
  global.fetch = async () => configRequest.promise;
  global.Stripe = () => ({
    elements() {
      return {
        create() {
          return {
            mount() {},
            on() {},
          };
        },
      };
    },
  });

  try {
    const initPromise = initCheckoutPage();

    paymentModeSlot.listeners.change({
      target: {
        closest(selector) {
          return selector === '.payment-mode-option__input' ? instalmentInput : null;
        },
      },
    });

    assert.equal(payBtn.disabled, true);
    assert.equal(payBtnLabel.textContent, 'Loading secure payment...');

    configRequest.resolve({
      ok: true,
      text: async () => JSON.stringify({
        stripePublishableKey: 'pk_test_123',
      }),
    });

    await initPromise;

    assert.equal(payBtn.disabled, false);
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('trackGa4BeginCheckoutOnce sends the selected product GA4 ecommerce payload once per session', () => {
  const previousWindow = global.window;
  const calls = [];
  const storage = new Map();

  global.window = {
    gtag(...args) {
      calls.push(args);
    },
    sessionStorage: {
      getItem(key) {
        return storage.get(key) || null;
      },
      setItem(key, value) {
        storage.set(key, value);
      },
    },
  };

  try {
    assert.equal(trackGa4BeginCheckoutOnce('mastery', PRODUCTS.mastery), true);
    assert.equal(trackGa4BeginCheckoutOnce('mastery', PRODUCTS.mastery), false);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [
      'event',
      'begin_checkout',
      {
        currency: 'AUD',
        value: 2699,
        product_slug: 'mastery',
        payment_mode: 'full',
        page_path: '/checkout/',
        coupon_code: '',
        items: [
          {
            item_id: 'mastery',
            item_name: 'Mastery Program',
            price: 2699,
            quantity: 1,
          },
        ],
      },
    ]);
  } finally {
    global.window = previousWindow;
  }
});

test('trackGa4BeginCheckoutOnce includes selected payment mode and page context', () => {
  const previousWindow = global.window;
  const calls = [];

  global.window = {
    location: { pathname: '/checkout/' },
    gtag(...args) {
      calls.push(args);
    },
    sessionStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
  };

  try {
    const selection = getInitialSelection('comprehensive', PRODUCTS.comprehensive);
    selection.paymentMode = 'instalments';

    assert.equal(trackGa4BeginCheckoutOnce('comprehensive', PRODUCTS.comprehensive, selection, '2'), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2].product_slug, 'comprehensive');
    assert.equal(calls[0][2].payment_mode, 'instalments');
    assert.equal(calls[0][2].page_path, '/checkout/');
    assert.equal(calls[0][2].items[0].item_variant, 'Cohort 2');
  } finally {
    global.window = previousWindow;
  }
});

test('trackGa4AddPaymentInfo includes coupon code and checkout page context', () => {
  const previousWindow = global.window;
  const calls = [];
  const selection = getInitialSelection('comprehensive', PRODUCTS.comprehensive);
  selection.paymentMode = 'instalments';
  selection.couponCode = 'WEBINAR200';

  global.window = {
    location: { pathname: '/checkout/' },
    gtag(...args) {
      calls.push(args);
    },
  };

  try {
    trackGa4AddPaymentInfo(selection, 'instalments');

    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 'add_payment_info');
    assert.equal(calls[0][2].product_slug, 'comprehensive');
    assert.equal(calls[0][2].payment_mode, 'instalments');
    assert.equal(calls[0][2].page_path, '/checkout/');
    assert.equal(calls[0][2].coupon_code, 'WEBINAR200');
  } finally {
    global.window = previousWindow;
  }
});

test('trackGa4BeginCheckoutOnce does not throw when gtag is missing', () => {
  const previousWindow = global.window;

  global.window = {
    sessionStorage: {
      getItem() {
        throw new Error('sessionStorage should not be touched without gtag.');
      },
      setItem() {
        throw new Error('sessionStorage should not be touched without gtag.');
      },
    },
  };

  try {
    assert.equal(trackGa4BeginCheckoutOnce(), false);
  } finally {
    global.window = previousWindow;
  }
});

test('initCheckoutPage shows the waitlist for a sold-out sprint instead of starting checkout', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  // s1-rescue-sprint is sold out: a direct checkout link must not start a session.
  const env = createCheckoutSubmitTestEnv('?product=s1-rescue-sprint');
  const fetchCalls = [];

  global.window = env.windowObject;
  global.document = env.documentObject;
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  global.Stripe = () => ({
    elements() {
      return { create() { return { mount() {}, on() {} }; } };
    },
  });

  try {
    await initCheckoutPage();

    assert.equal(env.elements['#checkout-not-found'].hidden, false);
    assert.match(env.elements['#checkout-not-found'].innerHTML, /waitlist/i);
    assert.equal(env.elements['#checkout-grid'].hidden, true);
    assert.equal(env.form.submitHandler, null);
    assert.equal(fetchCalls.some((call) => call.url === '/api/create-checkout'), false);
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('paused live course checkout links point visitors to March Intensive', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  try {
    for (const slug of ['comprehensive', 'mastery', 's1-comprehensive', 's2-comprehensive']) {
      const { windowObject, documentObject, elements } = createCheckoutSubmitTestEnv(`?product=${slug}`);
      global.window = windowObject;
      global.document = documentObject;
      await initCheckoutPage();
      assert.equal(elements['#checkout-grid'].hidden, true);
      assert.equal(elements['#checkout-not-found'].hidden, false);
      assert.match(elements['#checkout-not-found'].innerHTML, /href="\/courses\/march-intensive"/);
    }
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
  }
});

test('initCheckoutPage queues checkout lead recovery after a valid email is entered', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  const env = createCheckoutSubmitTestEnv('?product=blueprint&cohort=2');
  const fetchCalls = [];
  const gtagCalls = [];
  const emailInput = env.elements['#email'];
  emailInput.listeners = {};
  emailInput.addEventListener = function addEventListener(type, handler) {
    this.listeners[type] = handler;
  };

  global.window = {
    ...env.windowObject,
    location: {
      ...env.windowObject.location,
      pathname: '/checkout/',
    },
    gtag(...args) {
      gtagCalls.push(args);
    },
  };
  global.document = env.documentObject;
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });

    if (url === '/api/public-config') {
      return {
        ok: true,
        text: async () => JSON.stringify({ stripePublishableKey: 'pk_test_123' }),
      };
    }

    if (url === '/api/create-checkout?action=checkoutLead') {
      return {
        ok: true,
        text: async () => JSON.stringify({ ok: true, status: 'queued' }),
      };
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  global.Stripe = () => ({
    elements() {
      return {
        create() {
          return {
            mount() {},
            on(_event, handler) {
              handler({ complete: true });
            },
          };
        },
      };
    },
  });

  try {
    await initCheckoutPage();

    assert.equal(typeof emailInput.listeners.change, 'function');
    emailInput.listeners.change();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const captureCall = fetchCalls.find((call) => call.url === '/api/create-checkout?action=checkoutLead');
    assert.ok(captureCall, 'expected checkout lead capture request');
    const payload = JSON.parse(captureCall.options.body);
    assert.equal(payload.slug, 'blueprint');
    assert.equal(payload.email, 'jane@example.com');
    assert.equal(payload.customerName, 'Jane Smith');
    assert.equal(payload.paymentMode, 'full');
    assert.equal(payload.cohort, '2');
    assert.equal(payload.value, 599);

    const leadEvent = gtagCalls.find((call) => call[1] === 'checkout_lead_captured');
    assert.ok(leadEvent, 'expected checkout_lead_captured GA4 event');
    assert.equal(leadEvent[2].product_slug, 'blueprint');
    assert.equal(leadEvent[2].payment_mode, 'full');
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('initCheckoutPage shows the waitlist for a second sold-out sprint instead of starting checkout', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  // s2-rescue-sprint is sold out: a direct checkout link must not start a session.
  const env = createCheckoutSubmitTestEnv('?product=s2-rescue-sprint');
  const fetchCalls = [];

  global.window = env.windowObject;
  global.document = env.documentObject;
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  global.Stripe = () => ({
    elements() {
      return { create() { return { mount() {}, on() {} }; } };
    },
  });

  try {
    await initCheckoutPage();

    assert.equal(env.elements['#checkout-not-found'].hidden, false);
    assert.match(env.elements['#checkout-not-found'].innerHTML, /waitlist/i);
    assert.equal(env.elements['#checkout-grid'].hidden, true);
    assert.equal(env.form.submitHandler, null);
    assert.equal(fetchCalls.some((call) => call.url === '/api/create-checkout'), false);
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('initCheckoutPage routes Blueprint Afterpay submissions to the hosted Afterpay session URL', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  const env = createCheckoutSubmitTestEnv('?product=blueprint');
  const afterpayInput = { value: 'afterpay', checked: false };
  const fetchCalls = [];
  let confirmCardPaymentCalled = false;

  global.window = env.windowObject;
  global.document = {
    ...env.documentObject,
    querySelectorAll(selector) {
      if (selector === '.payment-mode-option') {
        const optionFactory = (input) => ({
          classList: { toggle() {} },
          querySelector(childSelector) {
            return childSelector === '.payment-mode-option__input' ? input : null;
          },
        });
        return [optionFactory(env.fullInput), optionFactory(afterpayInput)];
      }
      if (selector === '.payment-mode-option__input') {
        return [env.fullInput, afterpayInput];
      }
      return [];
    },
  };
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });

    if (url === '/api/public-config') {
      return {
        ok: true,
        text: async () => JSON.stringify({ stripePublishableKey: 'pk_test_123' }),
      };
    }

    if (url === '/api/create-checkout') {
      return {
        ok: true,
        text: async () => JSON.stringify({ url: 'https://checkout.stripe.test/afterpay_123' }),
      };
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  global.Stripe = () => ({
    elements() {
      return {
        create() {
          return {
            mount() {},
            on() {},
          };
        },
      };
    },
    async confirmCardPayment() {
      confirmCardPaymentCalled = true;
      return {};
    },
  });

  try {
    await initCheckoutPage();

    env.paymentModeSlot.listeners.change({
      target: {
        closest(selector) {
          return selector === '.payment-mode-option__input' ? afterpayInput : null;
        },
      },
    });

    await env.form.submitHandler({
      preventDefault() {},
    });

    assert.equal(fetchCalls.some((call) => call.url === '/api/create-checkout'), true);
    assert.equal(confirmCardPaymentCalled, false);
    assert.equal(env.windowObject.location.href, 'https://checkout.stripe.test/afterpay_123');
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('instalment session handler creates a one-time Blueprint Afterpay Checkout Session', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  let sessionPayload = null;
  createInstalmentSessionHandler.__setStripeFactory(() => ({
    checkout: {
      sessions: {
        create: async (payload) => {
          sessionPayload = payload;
          return { url: 'https://checkout.stripe.test/afterpay_123' };
        },
      },
    },
  }));

  const req = {
    method: 'POST',
    headers: { origin: 'https://rohanstutoring.com' },
    body: {
      slug: 'blueprint',
      paymentMode: 'afterpay',
      email: 'jane@example.com',
      customerName: 'Jane Smith',
      phone: '+61 400 111 222',
      origin: 'https://rohanstutoring.com',
    },
  };
  const res = createJsonResponseRecorder();

  await createInstalmentSessionHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { url: 'https://checkout.stripe.test/afterpay_123' });
  assert.equal(sessionPayload.mode, 'payment');
  assert.deepEqual(sessionPayload.payment_method_types, ['afterpay_clearpay']);
  assert.equal(sessionPayload.line_items[0].price_data.unit_amount, 59900);
  assert.equal(sessionPayload.payment_intent_data.metadata.payment_mode, 'afterpay');
  assert.equal(sessionPayload.payment_intent_data.metadata.product_slug, 'blueprint');
  assert.match(sessionPayload.success_url, /session_id=\{CHECKOUT_SESSION_ID\}/);

  createInstalmentSessionHandler.__resetForTests();
});

test('payment intent status handler returns hosted checkout session metadata when session_id is provided', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  paymentIntentStatusHandler.__setStripeFactory(() => ({
    checkout: {
      sessions: {
        retrieve: async (sessionId) => {
          assert.equal(sessionId, 'cs_test_123');
          return {
            payment_status: 'paid',
            payment_intent: {
              id: 'pi_test_123',
              status: 'succeeded',
              metadata: {
                base_slug: 'blueprint',
                product_slug: 'blueprint',
                payment_mode: 'afterpay',
              },
            },
          };
        },
      },
    },
    paymentIntents: {
      retrieve: async () => {
        throw new Error('should not fetch payment intent directly for session lookups');
      },
    },
  }));

  try {
    const req = {
      method: 'GET',
      headers: { origin: 'https://rohanstutoring.com' },
      query: { session_id: 'cs_test_123' },
    };
    const res = createJsonResponseRecorder();

    await paymentIntentStatusHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.status, 'succeeded');
    assert.equal(res.body.paymentIntentId, 'pi_test_123');
    assert.deepEqual(res.body.metadata, {
      base_slug: 'blueprint',
      product_slug: 'blueprint',
      upsell_slug: '',
      upsell_slug_2: '',
      payment_mode: 'afterpay',
      coupon_code: '',
      cohort: '',
    });
  } finally {
    paymentIntentStatusHandler.__resetForTests();
  }
});

test('payment intent status handler falls back to session metadata for subscription checkouts', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  paymentIntentStatusHandler.__setStripeFactory(() => ({
    checkout: {
      sessions: {
        retrieve: async (sessionId) => {
          assert.equal(sessionId, 'cs_test_456');
          return {
            payment_status: 'paid',
            metadata: {
              base_slug: 'comprehensive',
              product_slug: 'comprehensive',
              upsell_slug: 'mentoring-single',
              payment_mode: 'instalments',
            },
          };
        },
      },
    },
    paymentIntents: {
      retrieve: async () => {
        throw new Error('should not fetch payment intent directly for session lookups');
      },
    },
  }));

  try {
    const req = {
      method: 'GET',
      headers: { origin: 'https://rohanstutoring.com' },
      query: { session_id: 'cs_test_456' },
    };
    const res = createJsonResponseRecorder();

    await paymentIntentStatusHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.status, 'succeeded');
    assert.equal(res.body.paymentIntentId, '');
    assert.deepEqual(res.body.metadata, {
      base_slug: 'comprehensive',
      product_slug: 'comprehensive',
      upsell_slug: 'mentoring-single',
      upsell_slug_2: '',
      payment_mode: 'instalments',
      coupon_code: '',
      cohort: '',
    });
  } finally {
    paymentIntentStatusHandler.__resetForTests();
  }
});

test('initCheckoutPage keeps full-pay submissions on the payment-intent card flow', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  const env = createCheckoutSubmitTestEnv('?product=advanced');
  const fetchCalls = [];
  const confirmedPayments = [];

  global.window = env.windowObject;
  global.document = env.documentObject;
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });

    if (url === '/api/public-config') {
      return {
        ok: true,
        text: async () => JSON.stringify({ stripePublishableKey: 'pk_test_123' }),
      };
    }

    if (url === '/api/create-checkout') {
      return {
        ok: true,
        text: async () => JSON.stringify({ clientSecret: 'pi_secret_123' }),
      };
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  global.Stripe = () => ({
    elements() {
      return {
        create() {
          return {
            mount() {},
            on() {},
          };
        },
      };
    },
    async confirmCardPayment(clientSecret, payload) {
      confirmedPayments.push({ clientSecret, payload });
      return {
        paymentIntent: {
          id: 'pi_123',
          status: 'succeeded',
        },
      };
    },
  });

  try {
    await initCheckoutPage();

    await env.form.submitHandler({
      preventDefault() {},
    });

    assert.equal(fetchCalls.some((call) => call.url === '/api/create-checkout'), true);
    assert.equal(confirmedPayments.length, 1);
    assert.equal(confirmedPayments[0].clientSecret, 'pi_secret_123');
    assert.match(env.windowObject.location.href, /\/checkout\/success\?product=advanced&payment_intent=pi_123/);
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('initCheckoutPage blocks checkout submission until terms are accepted', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const previousStripe = global.Stripe;
  const env = createCheckoutSubmitTestEnv('?product=advanced');
  const fetchCalls = [];
  const confirmedPayments = [];

  global.window = env.windowObject;
  global.document = env.documentObject;
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });

    if (url === '/api/public-config') {
      return {
        ok: true,
        text: async () => JSON.stringify({ stripePublishableKey: 'pk_test_123' }),
      };
    }

    if (url === '/api/create-checkout') {
      return {
        ok: true,
        text: async () => JSON.stringify({ clientSecret: 'pi_secret_123' }),
      };
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  global.Stripe = () => ({
    elements() {
      return {
        create() {
          return {
            mount() {},
            on() {},
          };
        },
      };
    },
    async confirmCardPayment(clientSecret, payload) {
      confirmedPayments.push({ clientSecret, payload });
      return {
        paymentIntent: {
          id: 'pi_123',
          status: 'succeeded',
        },
      };
    },
  });

  try {
    await initCheckoutPage();
    env.documentObject.querySelector('#terms-accepted').checked = false;

    await env.form.submitHandler({
      preventDefault() {},
    });

    assert.equal(fetchCalls.some((call) => call.url === '/api/create-checkout'), false);
    assert.equal(confirmedPayments.length, 0);
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
    global.Stripe = previousStripe;
  }
});

test('checkout page requires explicit terms acceptance before purchase', () => {
  const html = fs.readFileSync(path.join(__dirname, '../checkout/index.html'), 'utf8');

  assert.match(html, /id="terms-accepted"/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /required/);
  assert.match(html, /Terms &amp; Conditions/);
});

test('stripe webhook only treats tagged subscription events as instalment lifecycle events', () => {
  assert.equal(
    stripeWebhookHandler.__isInstalmentWebhookEvent({
      type: 'checkout.session.completed',
      data: {
        object: {
          metadata: {
            payment_mode: 'instalments',
          },
        },
      },
    }),
    true
  );
  assert.equal(
    stripeWebhookHandler.__isInstalmentWebhookEvent({
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_123',
          subscription_details: {
            metadata: {
              payment_mode: 'instalments',
              product_slug: 'comprehensive',
            },
          },
        },
      },
    }),
    true
  );
  assert.equal(
    stripeWebhookHandler.__isInstalmentWebhookEvent({
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_456',
          subscription_details: {
            metadata: {
              payment_mode: 'full',
              product_slug: 'comprehensive',
            },
          },
        },
      },
    }),
    false
  );
  assert.equal(
    stripeWebhookHandler.__isInstalmentWebhookEvent({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          metadata: {
            payment_mode: 'instalments',
          },
        },
      },
    }),
    false
  );
});

for (const eventType of ['invoice.paid', 'invoice.payment_failed']) {
  test(`stripe webhook acknowledges tagged ${eventType} instalment invoice events without fulfilling them`, async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

    let fulfilled = false;
    stripeWebhookHandler.__setStripeFactory(() => ({
      webhooks: {
        constructEvent() {
          return {
            type: eventType,
            data: {
              object: {
                id: 'in_test_123',
                subscription_details: {
                  metadata: {
                    payment_mode: 'instalments',
                    product_slug: 'comprehensive',
                  },
                },
              },
            },
          };
        },
      },
      paymentIntents: {
        update: async () => undefined,
      },
    }));
    stripeWebhookHandler.__setFulfillPaymentIntent(async () => {
      fulfilled = true;
      return { alreadyFulfilled: false };
    });

    const req = {
      method: 'POST',
      headers: {
        'stripe-signature': 't=123,v1=abc',
      },
      body: Buffer.from('{"id":"evt_123","object":"event"}'),
    };
    const res = createJsonResponseRecorder();

    await stripeWebhookHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { received: true });
    assert.equal(fulfilled, false);
    stripeWebhookHandler.__resetForTests();
  });
}

test('stripe webhook acknowledges checkout.session.completed for instalment checkouts', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

  let fulfilled = false;
  stripeWebhookHandler.__setStripeFactory(() => ({
    webhooks: {
      constructEvent() {
        return {
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_test_123',
              subscription: 'sub_test_123',
              metadata: {
                product_slug: 'comprehensive',
                payment_mode: 'instalments',
              },
            },
          },
        };
      },
    },
    subscriptions: { retrieve: async () => ({ start_date: 1767225600, items: { data: [{ price: { id: 'price_test', recurring: { interval: 'month' } }, quantity: 1 }] } }) },
    subscriptionSchedules: {
      create: async () => ({ id: 'sched_test', current_phase: { start_date: 1767225600 } }),
      update: async () => ({ end_behavior: 'cancel', phases: [{ start_date: 1767225600, end_date: 1777593600, items: [{ price: 'price_test', quantity: 1 }] }] }),
    },
  }));
  stripeWebhookHandler.__setFulfillPaymentIntent(async () => {
    fulfilled = true;
    return { alreadyFulfilled: false };
  });

  stripeWebhookHandler.__setFulfillInstalmentCheckout(async () => ({}));

  const req = {
    method: 'POST',
    headers: {
      'stripe-signature': 't=123,v1=abc',
    },
    body: Buffer.from('{"id":"evt_123","object":"event"}'),
  };
  const res = createJsonResponseRecorder();

  await stripeWebhookHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  assert.equal(fulfilled, false);
  stripeWebhookHandler.__resetForTests();
});

test('stripe webhook still fulfills payment_intent.succeeded events', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

  let fulfilled = false;
  stripeWebhookHandler.__setStripeFactory(() => ({
    webhooks: {
      constructEvent() {
        return {
          type: 'payment_intent.succeeded',
          data: {
            object: {
              id: 'pi_test_123',
              metadata: {
                payment_mode: 'full',
                product_slug: 'blueprint',
              },
            },
          },
        };
      },
    },
    paymentIntents: {
      update: async () => undefined,
    },
  }));
  stripeWebhookHandler.__setFulfillPaymentIntent(async () => {
    fulfilled = true;
    return { alreadyFulfilled: false };
  });

  const req = {
    method: 'POST',
    headers: {
      'stripe-signature': 't=123,v1=abc',
    },
    body: Buffer.from('{"id":"evt_123","object":"event"}'),
  };
  const res = createJsonResponseRecorder();

  await stripeWebhookHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  assert.equal(fulfilled, true);
  stripeWebhookHandler.__resetForTests();
});

test('stripe webhook sends server-side GA4 purchase for tagged payment intents', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

  const ga4Purchases = [];
  stripeWebhookHandler.__setStripeFactory(() => ({
    webhooks: {
      constructEvent() {
        return {
          type: 'payment_intent.succeeded',
          data: {
            object: {
              id: 'pi_test_123',
              amount_received: 59900,
              currency: 'aud',
              metadata: {
                payment_mode: 'full',
                product_slug: 'blueprint',
                ga_client_id: '123456789.987654321',
              },
            },
          },
        };
      },
    },
    paymentIntents: {
      update: async () => undefined,
    },
  }));
  stripeWebhookHandler.__setFulfillPaymentIntent(async () => ({ alreadyFulfilled: false }));
  stripeWebhookHandler.__setSendGa4Purchase(async (payload) => {
    ga4Purchases.push(payload);
    return { sent: true };
  });

  const req = {
    method: 'POST',
    headers: {
      'stripe-signature': 't=123,v1=abc',
    },
    body: Buffer.from('{"id":"evt_123","object":"event"}'),
  };
  const res = createJsonResponseRecorder();

  await stripeWebhookHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(ga4Purchases.length, 1);
  assert.equal(ga4Purchases[0].transactionId, 'pi_test_123');
  assert.equal(ga4Purchases[0].amountCents, 59900);
  assert.equal(ga4Purchases[0].currency, 'aud');
  assert.equal(ga4Purchases[0].metadata.product_slug, 'blueprint');
  stripeWebhookHandler.__resetForTests();
});

test('stripe webhook sends server-side GA4 purchase for completed hosted checkout sessions', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

  const ga4Purchases = [];
  stripeWebhookHandler.__setStripeFactory(() => ({
    webhooks: {
      constructEvent() {
        return {
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_test_123',
              subscription: 'sub_test_123',
              amount_total: 159900,
              currency: 'aud',
              metadata: {
                payment_mode: 'instalments',
                product_slug: 'comprehensive',
                base_slug: 'comprehensive',
                cohort: '2',
                ga_client_id: '123456789.987654321',
                ga_session_id: '1712345678',
              },
            },
          },
        };
      },
    },
    subscriptions: { retrieve: async () => ({ start_date: 1767225600, items: { data: [{ price: { id: 'price_test', recurring: { interval: 'month' } }, quantity: 1 }] } }) },
    subscriptionSchedules: {
      create: async () => ({ id: 'sched_test', current_phase: { start_date: 1767225600 } }),
      update: async () => ({ end_behavior: 'cancel', phases: [{ start_date: 1767225600, end_date: 1777593600, items: [{ price: 'price_test', quantity: 1 }] }] }),
    },
  }));
  stripeWebhookHandler.__setFulfillInstalmentCheckout(async () => ({ alreadyFulfilled: false }));
  stripeWebhookHandler.__setSendGa4Purchase(async (payload) => {
    ga4Purchases.push(payload);
    return { sent: true };
  });

  const req = {
    method: 'POST',
    headers: {
      'stripe-signature': 't=123,v1=abc',
    },
    body: Buffer.from('{"id":"evt_123","object":"event"}'),
  };
  const res = createJsonResponseRecorder();

  await stripeWebhookHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(ga4Purchases.length, 1);
  assert.equal(ga4Purchases[0].transactionId, 'cs_test_123');
  assert.equal(ga4Purchases[0].amountCents, 159900);
  assert.equal(ga4Purchases[0].metadata.product_slug, 'comprehensive');
  assert.equal(ga4Purchases[0].metadata.cohort, '2');
  stripeWebhookHandler.__resetForTests();
});

test('stripe webhook treats GA4 purchase dispatch errors as non-fatal after fulfillment', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

  let fulfilled = false;
  stripeWebhookHandler.__setStripeFactory(() => ({
    webhooks: {
      constructEvent() {
        return {
          type: 'payment_intent.succeeded',
          data: {
            object: {
              id: 'pi_test_123',
              amount_received: 59900,
              currency: 'aud',
              metadata: {
                product_slug: 'blueprint',
                ga_client_id: '123456789.987654321',
              },
            },
          },
        };
      },
    },
    paymentIntents: {
      update: async () => undefined,
    },
  }));
  stripeWebhookHandler.__setFulfillPaymentIntent(async () => {
    fulfilled = true;
    return { alreadyFulfilled: false };
  });
  stripeWebhookHandler.__setSendGa4Purchase(async () => {
    throw new Error('GA4 temporary failure');
  });

  const req = {
    method: 'POST',
    headers: {
      'stripe-signature': 't=123,v1=abc',
    },
    body: Buffer.from('{"id":"evt_123","object":"event"}'),
  };
  const res = createJsonResponseRecorder();

  await stripeWebhookHandler(req, res);

  assert.equal(fulfilled, true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  stripeWebhookHandler.__resetForTests();
});

test('checkout stylesheet preserves hidden state for conditional checkout panels', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/checkout.css'), 'utf8');

  assert.match(css, /\.checkout-essay-banner\[hidden\]/);
  assert.match(css, /\.checkout-instalment-link\[hidden\]/);
  assert.match(css, /display:\s*none\s*!important/);
});

test('getPayButtonLabel reflects current amount', () => {
  assert.equal(getPayButtonLabel(347), 'Pay $347 AUD →');
  assert.equal(getPayButtonLabel(34.99), 'Pay $34.99 AUD →');
});

test('getPrimaryButtonLabel switches CTA copy for instalment mode', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.paymentMode = 'instalments';

  assert.equal(getPrimaryButtonLabel(selection), 'Continue to secure instalment checkout');
  assert.equal(
    getPrimaryButtonLabel(getInitialSelection('advanced', PRODUCTS.advanced)),
    'Pay $299 AUD →'
  );
});

test('getPayButtonPendingLabel keeps disabled checkout buttons explanatory', () => {
  assert.equal(getPayButtonPendingLabel(), 'Loading secure payment...');
});

test('getSuccessMessage returns the correct post-payment copy for each product type', () => {
  assert.match(getSuccessMessage('blueprint'), /Google Drive/);
  assert.match(getSuccessMessage('essay-marking'), /upload your essay/);
  assert.match(getSuccessMessage('private-mentoring'), /booking link/);
  assert.match(getSuccessMessage('mastery'), /everything you need to get started/);
});

test('getSuccessActionMarkup renders essay-marking Tally CTA with fallback email', () => {
  const uploadUrl = buildEssayUploadUrl({
    paymentIntentId: 'pi_123',
    productSlug: 'essay-marking',
    upsellSlug: 'essay-collection',
  });
  const markup = getSuccessActionMarkup('essay-marking', {
    paymentIntentId: 'pi_123',
    productSlug: 'essay-marking',
    upsellSlug: 'essay-collection',
  });

  assert.ok(markup, 'should return markup for essay-marking');
  assert.match(markup, /success-tally-btn/);
  assert.match(markup, new RegExp(uploadUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(markup, /payment_intent=pi_123/);
  assert.match(markup, /product=essay-marking/);
  assert.match(markup, /upsell=essay-collection/);
  assert.match(markup, /essays@rohanstutoring\.com/);
  assert.match(markup, /success-fallback/);
});

test('buildEssayUploadUrl appends order context for Tally hidden fields', () => {
  assert.equal(
    buildEssayUploadUrl({
      paymentIntentId: 'pi_123',
      productSlug: 'essay-marking',
      upsellSlug: 'essay-collection',
      uploadToken: 'signed_token_123',
    }),
    'https://tally.so/r/zxQdMR?payment_intent=pi_123&product=essay-marking&upsell=essay-collection&upload_token=signed_token_123&source=checkout_success'
  );
});

test('getSuccessActionMarkup reassures essay-marking buyers about Essay Collection add-on delivery', () => {
  const markup = getSuccessActionMarkup('essay-marking', {
    paymentIntentId: 'pi_123',
    productSlug: 'essay-marking',
    upsellSlug: 'essay-collection',
    uploadToken: 'signed_token_123',
  });

  assert.match(markup, /upload_token=signed_token_123/);
  assert.match(markup, /Essay Collection add-on is confirmed/);
  assert.match(markup, /attached to your confirmation email/);
});

test('getSuccessActionMarkup renders essay-pack-10 email instructions', () => {
  const markup = getSuccessActionMarkup('essay-pack-10');
  assert.ok(markup, 'should return markup for essay-pack-10');
  assert.match(markup, /essays@rohanstutoring\.com/);
  assert.match(markup, /10 essays/);
});

test('getSuccessActionMarkup returns null for non-essay products', () => {
  assert.equal(getSuccessActionMarkup('blueprint'), null);
  assert.equal(getSuccessActionMarkup('mastery'), null);
  assert.equal(getSuccessActionMarkup('nonexistent'), null);
});

test('buildSuccessUrl preserves product and payment-intent ID without leaking the client secret', () => {
  const url = buildSuccessUrl(
    { pageSlug: 'blueprint' },
    'pi_123'
  );

  assert.equal(
    url,
    '/checkout/success?product=blueprint&payment_intent=pi_123'
  );
});

test('buildSuccessUrl preserves mentoring package slug for success-page analytics fallback', () => {
  const url = buildSuccessUrl(
    { pageSlug: 'private-mentoring', apiSlug: 'mentoring-single' },
    'pi_123'
  );

  assert.equal(
    url,
    '/checkout/success?product=private-mentoring&payment_intent=pi_123&package=mentoring-single'
  );
});

test('getSuccessState maps Stripe statuses to the right success-page copy', () => {
  assert.equal(getSuccessState('succeeded', 'blueprint').heading, 'Payment confirmed');
  assert.match(getSuccessState('succeeded', 'blueprint').message, /Google Drive/);
  assert.equal(getSuccessState('processing', 'blueprint').heading, 'Payment processing');
  assert.equal(getSuccessState('requires_payment_method', 'blueprint').heading, 'Payment not confirmed');
});

test('getSuccessPageTitle uses neutral and failure-aware browser titles', () => {
  assert.equal(getSuccessPageTitle('verifying'), "Checking Payment | Rohan's GAMSAT");
  assert.equal(getSuccessPageTitle('succeeded'), "Payment Confirmed | Rohan's GAMSAT");
  assert.equal(getSuccessPageTitle('requires_payment_method'), "Payment Not Confirmed | Rohan's GAMSAT");
});

test('buildPurchaseItems includes base and upsell products when checkout metadata has both', () => {
  assert.deepEqual(buildPurchaseItems('blueprint', 'essay-pack-10'), [
    {
      item_id: 'blueprint',
      item_name: "Rohan's Blueprint",
      price: 599,
      quantity: 1,
    },
    {
      item_id: 'essay-pack-10',
      item_name: 'S2 Essay Marking — 10-Essay Pack',
      price: 249,
      quantity: 1,
    },
  ]);
});

test('buildPurchaseItems includes the reopened Blueprint second order bump', () => {
  assert.deepEqual(buildPurchaseItems('blueprint', 'mentoring-single', '', '', 'essay-pack-10'), [
    {
      item_id: 'blueprint',
      item_name: "Rohan's Blueprint",
      price: 599,
      quantity: 1,
    },
    {
      item_id: 'mentoring-single',
      item_name: 'Add one 1:1 Strategy Class with a Top GAMSAT Tutor',
      price: 99,
      quantity: 1,
    },
    {
      item_id: 'essay-pack-10',
      item_name: 'S2 Essay Marking — 10-Essay Pack',
      price: 249,
      quantity: 1,
    },
  ]);
});

test('buildPurchaseItems maps mentoring package slugs to the matching package definition', () => {
  assert.deepEqual(buildPurchaseItems('mentoring-pack', 'essay-collection', 'private-mentoring'), [
    {
      item_id: 'mentoring-pack',
      item_name: '10-class pack',
      price: 1070,
      quantity: 1,
    },
    {
      item_id: 'essay-collection',
      item_name: 'Expert Essay Collection',
      price: 79,
      quantity: 1,
    },
  ]);
});

test('buildPurchaseItems keeps the comprehensive order bump at the bundled discount price', () => {
  assert.deepEqual(buildPurchaseItems('comprehensive', 'mentoring-single'), [
    {
      item_id: 'comprehensive',
      item_name: 'GAMSAT S1 & S2 Comprehensive Course',
      price: 1799,
      quantity: 1,
    },
    {
      item_id: 'mentoring-single',
      item_name: 'Add one 1:1 Strategy Class With Rohan',
      price: 99,
      quantity: 1,
    },
  ]);
});

test('buildPurchaseItems falls back to the default mentoring package when success metadata omits the package slug', () => {
  assert.deepEqual(buildPurchaseItems('', '', 'private-mentoring'), [
    {
      item_id: 'private-mentoring',
      item_name: '10-class pack',
      price: 1070,
      quantity: 1,
    },
  ]);
});

test('buildPurchaseItems adds item_variant to base item when cohort is provided', () => {
  assert.deepEqual(buildPurchaseItems('comprehensive', '', '', '2'), [
    {
      item_id: 'comprehensive',
      item_name: 'GAMSAT S1 & S2 Comprehensive Course',
      item_variant: 'Cohort 2',
      price: 1799,
      quantity: 1,
    },
  ]);
});

test('buildPurchaseItems omits item_variant when cohort is not provided', () => {
  const items = buildPurchaseItems('comprehensive', '', '');
  assert.ok(!('item_variant' in items[0]), 'item_variant should be absent with no cohort');
});

test('buildPurchaseAnalyticsPayload standardizes purchase attribution fields', () => {
  const payload = buildPurchaseAnalyticsPayload({
    transactionId: 'pi_123',
    productSlug: 'comprehensive',
    upsellSlug: 'mentoring-single',
    fallbackProductSlug: 'comprehensive',
    cohort: '2',
    paymentMode: 'instalments',
    couponCode: 'WEBINAR200',
    pagePath: '/checkout/success',
  });

  assert.equal(payload.transaction_id, 'pi_123');
  assert.equal(payload.product_slug, 'comprehensive');
  assert.equal(payload.payment_mode, 'instalments');
  assert.equal(payload.coupon_code, 'WEBINAR200');
  assert.equal(payload.page_path, '/checkout/success');
  assert.equal(payload.items[0].item_variant, 'Cohort 2');
  assert.equal(payload.value, 1898);
});

test('buildPurchaseAnalyticsPayload includes both Blueprint checkout bumps', () => {
  const payload = buildPurchaseAnalyticsPayload({
    transactionId: 'pi_blueprint_bumps',
    productSlug: 'blueprint',
    upsellSlug: 'mentoring-single',
    upsellSlug2: 'essay-pack-10',
  });

  assert.equal(payload.value, 947);
  assert.deepEqual(payload.items.map((item) => item.item_id), [
    'blueprint',
    'mentoring-single',
    'essay-pack-10',
  ]);
});

test('GA cookie helpers extract Measurement Protocol identifiers safely', () => {
  const cookie = '_ga=GA1.1.123456789.987654321; _ga_H1KDZ561ZE=GS2.1.s1712345678$o1$g1$t1712345688$j0$l0$h0';

  assert.equal(getGaClientIdFromCookie(cookie), '123456789.987654321');
  assert.equal(getGaSessionIdFromCookie(cookie), '1712345678');
  assert.equal(getGaClientIdFromCookie(''), '');
  assert.equal(getGaSessionIdFromCookie('_ga_OTHER=GS2.1.s111'), '');
});

test('buildCheckoutPayload includes GA identifiers for server-confirmed purchase attribution', () => {
  const selection = getInitialSelection('comprehensive', PRODUCTS.comprehensive);
  const previousDocument = global.document;
  global.document = {
    cookie: '_ga=GA1.1.123456789.987654321; _ga_H1KDZ561ZE=GS2.1.s1712345678$o1$g1$t1712345688$j0$l0$h0',
  };

  try {
    const payload = buildCheckoutPayload(selection, {
      billingDetails: {
        name: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+61 400 111 222',
      },
    });

    assert.equal(payload.gaClientId, '123456789.987654321');
    assert.equal(payload.gaSessionId, '1712345678');
  } finally {
    global.document = previousDocument;
  }
});

test('getApiServerErrorMessage explains when HTML is returned instead of JSON', () => {
  const message = getApiServerErrorMessage('<!DOCTYPE html><html><body>404</body></html>');

  assert.match(message, /Vercel dev/);
  assert.match(message, /127\.0\.0\.1:3000/);
});

test('getCheckoutSubmissionErrorMessage hides raw instalment setup errors from customers', () => {
  const message = getCheckoutSubmissionErrorMessage(
    'Missing STRIPE_PRICE_COMPREHENSIVE_INSTALMENT environment variable',
    'instalments'
  );

  assert.equal(
    message,
    'Instalments are temporarily unavailable. Please choose pay in full or contact us for help.'
  );
});

test('getCheckoutSubmissionErrorMessage preserves standard payment errors outside instalments', () => {
  const message = getCheckoutSubmissionErrorMessage(
    'Payment setup failed. Please try again.',
    'full'
  );

  assert.equal(message, 'Payment setup failed. Please try again.');
});

test('parseApiResponse returns parsed JSON for valid API responses', async () => {
  const result = await parseApiResponse({
    ok: true,
    text: async () => '{"clientSecret":"pi_secret_123"}',
  });

  assert.deepEqual(result, {
    ok: true,
    data: { clientSecret: 'pi_secret_123' },
  });
});

test('fetchCheckoutConfig returns the Stripe publishable key from the public config endpoint', async () => {
  global.fetch = async () => ({
    ok: true,
    text: async () => '{"stripePublishableKey":"pk_test_123"}',
  });

  await assert.doesNotReject(async () => {
    const config = await fetchCheckoutConfig();
    assert.deepEqual(config, { stripePublishableKey: 'pk_test_123' });
  });

  delete global.fetch;
});

test('fetchPaymentIntentStatus returns the parsed status payload', async () => {
  global.fetch = async () => ({
    ok: true,
    text: async () => '{"status":"succeeded","metadata":{"base_slug":"blueprint","upsell_slug":"essay-pack-10"}}',
  });

  try {
    const payload = await fetchPaymentIntentStatus('pi_123');

    assert.deepEqual(payload, {
      status: 'succeeded',
      metadata: {
        base_slug: 'blueprint',
        upsell_slug: 'essay-pack-10',
      },
    });
  } finally {
    delete global.fetch;
  }
});

test('parseApiResponse converts HTML error pages into a clear checkout-server message', async () => {
  const result = await parseApiResponse({
    ok: false,
    text: async () => '<!DOCTYPE html><html><body>404</body></html>',
  });

  assert.equal(result.ok, false);
  assert.match(result.data.error, /Checkout API not found on this server/);
});

test('getCustomerPayload returns email and full name for API submission', () => {
  const payload = getCustomerPayload({
    billingDetails: {
      email: 'jane@example.com',
      name: 'Jane Smith',
      phone: '+61 400 111 222',
    },
  });

  assert.deepEqual(payload, {
    email: 'jane@example.com',
    customerName: 'Jane Smith',
    phone: '+61 400 111 222',
  });
});

test('buildCheckoutPayload includes the primary slug and optional upsell fields', () => {
  const selection = getInitialSelection('comprehensive', PRODUCTS.comprehensive);
  selection.upsellSelected = true;
  selection.basePrice = 1599;
  selection.price = 1698;

  const payload = buildCheckoutPayload(selection, {
    billingDetails: {
      name: 'Jane Smith',
      email: 'jane@example.com',
      phone: '+61 400 111 222',
    },
  });

  assert.deepEqual(payload, {
    slug: 'comprehensive',
    paymentMode: 'full',
    primaryProduct: {
      pageSlug: 'comprehensive',
      slug: 'comprehensive',
      price: 1599,
    },
    totalAmount: 1698,
    customerName: 'Jane Smith',
    email: 'jane@example.com',
    phone: '+61 400 111 222',
    upsell: {
      slug: 'mentoring-single',
      price: 99,
      title: 'Add one 1:1 Strategy Class With Rohan',
    },
    upsellSlug: 'mentoring-single',
    upsellPrice: 99,
    upsellSelected: true,
    upsell2: null,
    upsellSlug2: null,
    couponCode: null,
  });
});

test('buildCheckoutPayload includes paymentMode for instalment submissions', () => {
  const selection = getInitialSelection('comprehensive', PRODUCTS.comprehensive);
  selection.paymentMode = 'instalments';
  selection.couponCode = 'WEBINAR200';

  const payload = buildCheckoutPayload(selection, {
    billingDetails: {
      name: 'Jane Smith',
      email: 'jane@example.com',
      phone: '+61 400 111 222',
    },
  });

  assert.equal(payload.paymentMode, 'instalments');
  assert.equal(payload.couponCode, 'WEBINAR200');
});

test('buildCheckoutPayload includes mastery upsell quantity when extra classes are selected', () => {
  const selection = getInitialSelection('mastery', PRODUCTS.mastery);
  selection.upsellSelected = true;
  selection.upsellQuantity = 6;
  updateSelectionPrice(selection);

  const payload = buildCheckoutPayload(selection, {
    billingDetails: {
      name: 'Jane Smith',
      email: 'jane@example.com',
      phone: '+61 400 111 222',
    },
  });

  assert.equal(payload.slug, 'mastery');
  assert.equal(payload.totalAmount, 3293);
  assert.equal(payload.upsellSlug, 'mentoring-single');
  assert.equal(payload.upsellPrice, 99);
  assert.equal(payload.upsellQuantity, 6);
  assert.deepEqual(payload.upsell, {
    slug: 'mentoring-single',
    price: 99,
    quantity: 6,
    title: 'Add extra 1:1 classes',
  });
});

test('EMAIL_PATTERN rejects obviously malformed addresses', () => {
  assert.equal(EMAIL_PATTERN.test('jane@example.com'), true);
  assert.equal(EMAIL_PATTERN.test('a@b.'), false);
  assert.equal(EMAIL_PATTERN.test('.@a.com'), false);
  assert.equal(EMAIL_PATTERN.test('not-an-email'), false);
});

test('payment intent handler origin allow-list covers production, own previews, and local dev', () => {
  const previousVercelUrl = process.env.VERCEL_URL;
  process.env.VERCEL_URL = 'rohanstutoring-redesign-git-main-rohan.vercel.app';

  assert.equal(createPaymentIntentHandler.isAllowedOrigin('https://rohanstutoring.com'), true);
  assert.equal(createPaymentIntentHandler.isAllowedOrigin('https://rohanstutoring-redesign.vercel.app'), true);
  assert.equal(createPaymentIntentHandler.isAllowedOrigin('https://rohanstutoring-redesign-git-main-rohan.vercel.app'), true);
  assert.equal(createPaymentIntentHandler.isAllowedOrigin('https://preview-build.vercel.app'), false);
  assert.equal(createPaymentIntentHandler.isAllowedOrigin('http://127.0.0.1:3000'), true);
  assert.equal(createPaymentIntentHandler.isAllowedOrigin('https://evil.example.com'), false);

  if (previousVercelUrl === undefined) {
    delete process.env.VERCEL_URL;
  } else {
    process.env.VERCEL_URL = previousVercelUrl;
  }
});

test('payment intent handler validates customer details before Stripe call', () => {
  assert.deepEqual(
    createPaymentIntentHandler.normaliseCustomerDetails({
      email: 'jane@example.com',
      customerName: 'Jane Smith',
      phone: '+61 400 111 222',
    }),
    {
      email: 'jane@example.com',
      customerName: 'Jane Smith',
      phone: '+61 400 111 222',
    }
  );

  assert.equal(
    createPaymentIntentHandler.normaliseCustomerDetails({
      email: 'not-an-email',
      customerName: 'Jane Smith',
      phone: '+61 400 111 222',
    }).error,
    'Please enter a valid email address.'
  );
});

test('payment intent handler resolves allowed checkout combinations and rejects invalid pairs', () => {
  assert.deepEqual(
    createPaymentIntentHandler.resolveCheckoutPurchase({
      slug: 'blueprint',
      upsellSlug: 'essay-pack-10',
    }),
    {
      amount: 84800,
      baseAmount: 59900,
      baseSlug: 'blueprint',
      upsellAmount: 24900,
      upsellSlug: 'essay-pack-10',
    }
  );

  assert.equal(
    createPaymentIntentHandler.resolveCheckoutPurchase({
      slug: 'blueprint',
      upsellSlug: 'essay-collection',
    }).error,
    'Invalid upsell combination: blueprint + essay-collection'
  );

  // Sold-out cohorts are rejected before pricing.
  assert.equal(
    createPaymentIntentHandler.resolveCheckoutPurchase({
      slug: 'comprehensive',
      upsellSlug: 'mentoring-single',
    }).error,
    'This product is currently unavailable.'
  );

  assert.equal(
    createPaymentIntentHandler.resolveCheckoutPurchase({
      slug: 's2-comprehensive',
    }).error,
    'This product is currently unavailable.'
  );

  assert.equal(
    createPaymentIntentHandler.resolveCheckoutPurchase({
      slug: 'mastery',
      upsellSlug: 'mentoring-single',
      upsellQuantity: 6,
    }).error,
    'This product is currently unavailable.'
  );

  assert.equal(
    createPaymentIntentHandler.resolveCheckoutPurchase({
      slug: 's1-rescue-sprint',
    }).error,
    'This product is currently unavailable.'
  );
});

test('instalment session handler rejects unsupported product slugs', async () => {
  const req = {
    method: 'POST',
    headers: { origin: 'https://rohanstutoring.com' },
    body: {
      slug: 'advanced',
      paymentMode: 'instalments',
      customerName: 'Jane Smith',
      email: 'jane@example.com',
      phone: '+61 400 111 222',
    },
  };
  const res = createJsonResponseRecorder();

  await createInstalmentSessionHandler(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /not available/i);
});

test('instalment session handler rejects sold-out products before Stripe', async () => {
  for (const slug of ['comprehensive', 'mastery']) {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug,
        paymentMode: 'instalments',
        customerName: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    await createInstalmentSessionHandler(req, res);

    assert.equal(res.statusCode, 400, slug);
    assert.equal(res.body.error, 'This product is currently unavailable.', slug);
  }
});

test('instalment session handler rejects invalid payment modes', async () => {
  const req = {
    method: 'POST',
    headers: { origin: 'https://rohanstutoring.com' },
    body: {
      mode: 'instalment',
      slug: 'comprehensive',
      paymentMode: 'full',
      customerName: 'Jane Smith',
      email: 'jane@example.com',
      phone: '+61 400 111 222',
    },
  };
  const res = createJsonResponseRecorder();

  await createInstalmentSessionHandler(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /payment mode/i);
});

test('instalment session handler rejects whitespace-only Stripe secret keys', withAvailableProducts(['comprehensive', 'mastery'], async () => {
  process.env.STRIPE_SECRET_KEY = '   ';
  process.env.STRIPE_PRICE_MASTERY_INSTALMENT = 'price_mastery_123';

  let stripeFactoryCalled = false;
  createInstalmentSessionHandler.__setStripeFactory(() => {
    stripeFactoryCalled = true;
    return {
      checkout: {
        sessions: {
          create: async () => {
            throw new Error('should not be called');
          },
        },
      },
    };
  });

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug: 'mastery',
        paymentMode: 'instalments',
        customerName: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+61 400 111 222',
        origin: 'https://rohanstutoring.com',
      },
    };
    const res = createJsonResponseRecorder();

    await createInstalmentSessionHandler(req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.error, 'Missing STRIPE_SECRET_KEY environment variable');
    assert.equal(stripeFactoryCalled, false);
  } finally {
    createInstalmentSessionHandler.__resetForTests();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_MASTERY_INSTALMENT;
  }
}));

test('instalment session handler creates a subscription checkout session with first-checkout add-on only', withAvailableProducts(['comprehensive', 'mastery'], async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_PRICE_MASTERY_INSTALMENT = 'price_mastery_123';

  const createdSessions = [];
  createInstalmentSessionHandler.__setStripeFactory(() => ({
    checkout: {
      sessions: {
        create: async (payload) => {
          createdSessions.push(payload);
          return { url: 'https://checkout.stripe.test/session_123' };
        },
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug: 'mastery',
        paymentMode: 'instalments',
        upsellSlug: 'mentoring-single',
        customerName: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+61 400 111 222',
        origin: 'https://rohanstutoring.com',
      },
    };
    const res = createJsonResponseRecorder();

    await createInstalmentSessionHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(createdSessions.length, 1);
    assert.equal(createdSessions[0].mode, 'subscription');
    assert.equal(createdSessions[0].success_url, 'https://rohanstutoring.com/checkout/success?product=mastery&session_id={CHECKOUT_SESSION_ID}');
    assert.equal(createdSessions[0].cancel_url, 'https://rohanstutoring.com/checkout/?product=mastery');
    assert.equal(createdSessions[0].customer_email, 'jane@example.com');
    assert.equal(createdSessions[0].line_items.length, 2);
    assert.equal(createdSessions[0].line_items[0].price, 'price_mastery_123');
    assert.equal(createdSessions[0].line_items[0].quantity, 1);
    assert.equal(createdSessions[0].line_items[1].price_data.unit_amount, 9900);
    assert.equal(createdSessions[0].line_items[1].price_data.product_data.name, 'Single session');
    assert.equal(createdSessions[0].line_items[1].quantity, 1);
    assert.deepEqual(createdSessions[0].metadata, {
      product_slug: 'mastery',
      base_slug: 'mastery',
      payment_mode: 'instalments',
      instalment_schedule_version: '1',
      customer_email: 'jane@example.com',
      customer_name: 'Jane Smith',
      customer_phone: '+61 400 111 222',
      upsell_slug: 'mentoring-single',
    });
    assert.deepEqual(createdSessions[0].subscription_data.metadata, {
      product_slug: 'mastery',
      base_slug: 'mastery',
      payment_mode: 'instalments',
      instalment_schedule_version: '1',
      customer_email: 'jane@example.com',
      customer_name: 'Jane Smith',
      customer_phone: '+61 400 111 222',
      upsell_slug: 'mentoring-single',
    });
    assert.equal(createdSessions[0].subscription_data.add_invoice_items, undefined);
    assert.equal(res.body.url, 'https://checkout.stripe.test/session_123');
  } finally {
    createInstalmentSessionHandler.__resetForTests();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_MASTERY_INSTALMENT;
  }
}));

test('instalment session handler creates mastery add-on line items with selected quantity', withAvailableProducts(['comprehensive', 'mastery'], async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_PRICE_MASTERY_INSTALMENT = 'price_mastery_123';

  const createdSessions = [];
  createInstalmentSessionHandler.__setStripeFactory(() => ({
    checkout: {
      sessions: {
        create: async (payload) => {
          createdSessions.push(payload);
          return { url: 'https://checkout.stripe.test/mastery_session_123' };
        },
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug: 'mastery',
        paymentMode: 'instalments',
        upsellSlug: 'mentoring-single',
        upsellQuantity: 5,
        customerName: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+61 400 111 222',
        origin: 'https://rohanstutoring.com',
      },
    };
    const res = createJsonResponseRecorder();

    await createInstalmentSessionHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(createdSessions[0].line_items[0].price, 'price_mastery_123');
    assert.equal(createdSessions[0].line_items.length, 2);
    assert.equal(createdSessions[0].line_items[1].price_data.unit_amount, 9900);
    assert.equal(createdSessions[0].line_items[1].quantity, 5);
    assert.equal(createdSessions[0].subscription_data.add_invoice_items, undefined);
    assert.equal(createdSessions[0].metadata.upsell_quantity, '5');
    assert.equal(res.body.url, 'https://checkout.stripe.test/mastery_session_123');
  } finally {
    createInstalmentSessionHandler.__resetForTests();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_MASTERY_INSTALMENT;
  }
}));

test('PayPal validation formats cents and custom IDs from server-side purchase data', () => {
  const purchase = createPaymentIntentHandler.resolveCheckoutPurchase({
    slug: 'blueprint',
    upsellSlug: 'essay-pack-10',
  });

  assert.equal(paypalValidation.formatPayPalAmount(purchase.amount), '848.00');
  assert.equal(paypalValidation.getPayPalPurchaseCustomId(purchase), 'blueprint+essay-pack-10');
});

test('PayPal validation rejects mismatched capture amount and currency', () => {
  const purchase = createPaymentIntentHandler.resolveCheckoutPurchase({
    slug: 'blueprint',
  });

  const mismatch = paypalValidation.validateCompletedPayPalOrder(
    {
      id: 'ORDER123',
      status: 'COMPLETED',
      purchase_units: [
        {
          custom_id: 'blueprint',
          payments: {
            captures: [
              {
                status: 'COMPLETED',
                amount: { value: '34.99', currency_code: 'AUD' },
              },
            ],
          },
        },
      ],
    },
    purchase,
    'ORDER123'
  );

  assert.equal(mismatch.error, 'Captured PayPal amount does not match checkout amount.');

  const wrongCurrency = paypalValidation.validateCompletedPayPalOrder(
    {
      id: 'ORDER123',
      status: 'COMPLETED',
      purchase_units: [
        {
          custom_id: 'blueprint',
          payments: {
            captures: [
              {
                status: 'COMPLETED',
                amount: { value: '599.00', currency_code: 'USD' },
              },
            ],
          },
        },
      ],
    },
    purchase,
    'ORDER123'
  );

  assert.equal(wrongCurrency.error, 'Captured PayPal currency does not match checkout currency.');
});

test('PayPal validation rejects captures without completed status', () => {
  const purchase = createPaymentIntentHandler.resolveCheckoutPurchase({
    slug: 'blueprint',
  });

  const missingCaptureStatus = paypalValidation.validateCompletedPayPalOrder(
    {
      id: 'ORDER123',
      status: 'COMPLETED',
      purchase_units: [
        {
          custom_id: 'blueprint',
          payments: {
            captures: [
              {
                amount: { value: '599.00', currency_code: 'AUD' },
              },
            ],
          },
        },
      ],
    },
    purchase,
    'ORDER123'
  );

  assert.equal(missingCaptureStatus.error, 'PayPal capture was not completed.');
});

test('PayPal capture handler rejects completed orders with mismatched amounts', async () => {
  process.env.PAYPAL_CLIENT_ID = 'paypal_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal_secret_test';
  const orderStore = require('../api/_lib/_paypal-order-store.js');
  const originalLoad = orderStore.load, originalSavePayer = orderStore.savePayer;
  orderStore.load = async () => ({ customer: { email: 'student@example.com', customerName: 'Student' }, purchase: { baseSlug: 'blueprint', amount: 59900 }, amountCents: 59900, currency: 'AUD' });
  orderStore.savePayer = async () => {};
  const previousFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options) => {
    fetchCalls.push({ url: String(url), options });

    if (String(url).includes('/v1/oauth2/token')) {
      return {
        ok: true,
        json: async () => ({ access_token: 'access_token_test' }),
      };
    }

    if (String(url).includes('/v2/checkout/orders/ORDER123/capture')) {
      return {
        ok: true,
        json: async () => ({
          id: 'ORDER123',
          status: 'COMPLETED',
          purchase_units: [
            {
              custom_id: 'blueprint',
              payments: {
                captures: [
                  {
                    status: 'COMPLETED',
                    amount: { value: '34.99', currency_code: 'AUD' },
                  },
                ],
              },
            },
          ],
        }),
      };
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        orderID: 'ORDER123',
        slug: 'blueprint',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    await capturePayPalOrderHandler(req, res);

    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, {
      error: 'Captured PayPal amount does not match checkout amount.',
    });
    assert.equal(fetchCalls.length, 2);
  } finally {
    global.fetch = previousFetch;
    orderStore.load = originalLoad; orderStore.savePayer = originalSavePayer;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;
  }
});

test('PayPal capture handler accepts only validated completed checkout orders', async () => {
  process.env.PAYPAL_CLIENT_ID = 'paypal_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal_secret_test';
  const orderStore = require('../api/_lib/_paypal-order-store.js');
  const originalLoad = orderStore.load, originalSavePayer = orderStore.savePayer;
  orderStore.load = async () => ({ customer: { email: 'student@example.com', customerName: 'Student' }, purchase: { baseSlug: 'blueprint', amount: 59900 }, amountCents: 59900, currency: 'AUD' });
  orderStore.savePayer = async () => {};
  const previousFetch = global.fetch;

  global.fetch = async (url) => {
    if (String(url).includes('/v1/oauth2/token')) {
      return {
        ok: true,
        json: async () => ({ access_token: 'access_token_test' }),
      };
    }

    if (String(url).includes('/v2/checkout/orders/ORDER123/capture')) {
      return {
        ok: true,
        json: async () => ({
          id: 'ORDER123',
          status: 'COMPLETED',
          purchase_units: [
            {
              custom_id: 'blueprint',
              payments: {
                captures: [
                  {
                    status: 'COMPLETED',
                    amount: { value: '599.00', currency_code: 'AUD' },
                  },
                ],
              },
            },
          ],
        }),
      };
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        orderID: 'ORDER123',
        slug: 'blueprint',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    await capturePayPalOrderHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      status: 'succeeded',
      orderID: 'ORDER123',
      metadata: {
        base_slug: 'blueprint',
        upsell_slug: '',
      },
    });
  } finally {
    global.fetch = previousFetch;
    orderStore.load = originalLoad; orderStore.savePayer = originalSavePayer;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;
  }
});

test('PayPal order status handler rejects invalid order IDs before PayPal calls', async () => {
  const previousFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    throw new Error('fetch should not be called');
  };

  try {
    const req = {
      method: 'GET',
      headers: { origin: 'https://rohanstutoring.com' },
      query: {
        paypal_order: '../bad',
        product: 'blueprint',
      },
    };
    const res = createJsonResponseRecorder();

    await paypalOrderStatusHandler(req, res);

    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: 'Invalid PayPal order ID.' });
    assert.equal(fetchCalled, false);
  } finally {
    global.fetch = previousFetch;
  }
});

test('PayPal order status handler verifies completed order with PayPal before returning success', async () => {
  process.env.PAYPAL_CLIENT_ID = 'paypal_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal_secret_test';
  const previousFetch = global.fetch;

  global.fetch = async (url) => {
    if (String(url).includes('/v1/oauth2/token')) {
      return {
        ok: true,
        json: async () => ({ access_token: 'access_token_test' }),
      };
    }

    if (String(url).includes('/v2/checkout/orders/ORDER123')) {
      return {
        ok: true,
        json: async () => ({
          id: 'ORDER123',
          status: 'COMPLETED',
          purchase_units: [
            {
              custom_id: 'blueprint',
              payments: {
                captures: [
                  {
                    status: 'COMPLETED',
                    amount: { value: '599.00', currency_code: 'AUD' },
                  },
                ],
              },
            },
          ],
        }),
      };
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const req = {
      method: 'GET',
      headers: { origin: 'https://rohanstutoring.com' },
      query: {
        paypal_order: 'ORDER123',
        product: 'blueprint',
      },
    };
    const res = createJsonResponseRecorder();

    await paypalOrderStatusHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      status: 'succeeded',
      orderID: 'ORDER123',
      metadata: {
        base_slug: 'blueprint',
        upsell_slug: '',
      },
    });
  } finally {
    global.fetch = previousFetch;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;
  }
});

test('fetchPayPalOrderStatus verifies PayPal success through the API endpoint', async () => {
  const previousFetch = global.fetch;

  global.fetch = async (url) => {
    assert.equal(
      String(url),
      '/api/payment-status?paypal_order=ORDER123&product=private-mentoring&package=mentoring-pack&upsell=essay-collection'
    );

    return {
      ok: true,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        status: 'succeeded',
        orderID: 'ORDER123',
        metadata: {
          base_slug: 'mentoring-pack',
          upsell_slug: 'essay-collection',
        },
      }),
    };
  };

  try {
    const payload = await fetchPayPalOrderStatus({
      orderID: 'ORDER123',
      productSlug: 'private-mentoring',
      packageSlug: 'mentoring-pack',
      upsellSlug: 'essay-collection',
    });

    assert.deepEqual(payload, {
      status: 'succeeded',
      orderID: 'ORDER123',
      metadata: {
        base_slug: 'mentoring-pack',
        upsell_slug: 'essay-collection',
      },
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('initSuccessPage shows PayPal verification before failing an unverified order', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const elements = {
    '#success-message': { textContent: '' },
    '#success-heading': { textContent: '' },
    '#success-icon': { textContent: '' },
    '#success-action': { innerHTML: '', hidden: true },
  };

  global.window = {
    location: {
      search: '?product=blueprint&paypal_order=ORDER123',
    },
  };
  global.document = {
    title: '',
    querySelector: (selector) => elements[selector] || null,
  };
  global.fetch = async () => ({
    ok: false,
    text: async () => JSON.stringify({ error: 'Payment was not completed.' }),
  });

  try {
    const renderPromise = initSuccessPage();

    assert.equal(elements['#success-heading'].textContent, 'Checking payment');
    assert.equal(global.document.title, "Checking Payment | Rohan's GAMSAT");

    await renderPromise;

    assert.equal(elements['#success-heading'].textContent, 'Payment not confirmed');
    assert.equal(global.document.title, "Payment Not Confirmed | Rohan's GAMSAT");
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
  }
});

test('initSuccessPage sends GA4 purchase after verified hosted checkout session success', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const gtagCalls = [];
  const elements = {
    '#success-message': { textContent: '' },
    '#success-heading': { textContent: '' },
    '#success-icon': { textContent: '' },
    '#success-action': { innerHTML: '', hidden: true },
  };

  global.window = {
    location: {
      search: '?product=comprehensive&session_id=cs_test_123&cohort=2',
    },
    gtag(...args) {
      gtagCalls.push(args);
    },
  };
  global.document = {
    title: '',
    querySelector: (selector) => elements[selector] || null,
  };
  global.fetch = async (url) => {
    assert.equal(String(url), '/api/payment-status?session_id=cs_test_123');
    return {
      ok: true,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        status: 'succeeded',
        paymentIntentId: '',
        metadata: {
          base_slug: 'comprehensive',
          product_slug: 'comprehensive',
          upsell_slug: '',
          payment_mode: 'instalments',
          coupon_code: 'WEBINAR200',
        },
      }),
    };
  };

  try {
    await initSuccessPage();

    const purchaseCall = gtagCalls.find((call) => call[0] === 'event' && call[1] === 'purchase');
    assert.ok(purchaseCall, 'expected a GA4 purchase event for session_id success');
    assert.equal(purchaseCall[2].transaction_id, 'cs_test_123');
    assert.equal(purchaseCall[2].product_slug, 'comprehensive');
    assert.equal(purchaseCall[2].payment_mode, 'instalments');
    assert.equal(purchaseCall[2].coupon_code, 'WEBINAR200');
    assert.equal(purchaseCall[2].items[0].item_variant, 'Cohort 2');
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.fetch = previousFetch;
  }
});

test('PayPal webhook rejects requests before verification when webhook ID is missing', async () => {
  const previousWebhookId = process.env.PAYPAL_WEBHOOK_ID;
  const req = {
    method: 'POST',
    headers: {},
    body: {},
  };
  const res = createJsonResponseRecorder();

  delete process.env.PAYPAL_WEBHOOK_ID;

  try {
    await paypalWebhookHandler(req, res);

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'PayPal webhook is not configured.' });
  } finally {
    if (previousWebhookId === undefined) {
      delete process.env.PAYPAL_WEBHOOK_ID;
    } else {
      process.env.PAYPAL_WEBHOOK_ID = previousWebhookId;
    }
  }
});

test('PayPal webhook verifies signature, fetches the order, and fulfills capture completed events', async () => {
  process.env.PAYPAL_CLIENT_ID = 'paypal_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal_secret_test';
  process.env.PAYPAL_WEBHOOK_ID = 'webhook_id_test';
  const orderStore = require('../api/_lib/_paypal-order-store.js');
  const originalLoad = orderStore.load, originalSavePayer = orderStore.savePayer;
  orderStore.load = async () => ({ customer: { email: 'student@example.com', customerName: 'Student' }, purchase: { baseSlug: 'blueprint', amount: 59900 }, amountCents: 59900, currency: 'AUD' });
  let payerEmail;
  orderStore.savePayer = async (_, email) => { payerEmail = email; };
  const previousFetch = global.fetch;
  const calls = [];
  const fulfilledOrders = [];

  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });

    if (String(url).includes('/v1/oauth2/token')) {
      return {
        ok: true,
        json: async () => ({ access_token: 'access_token_test' }),
      };
    }

    if (String(url).includes('/v1/notifications/verify-webhook-signature')) {
      return {
        ok: true,
        json: async () => ({ verification_status: 'SUCCESS' }),
      };
    }

    if (String(url).includes('/v2/checkout/orders/ORDER123')) {
      return {
        ok: true,
        json: async () => ({
          id: 'ORDER123',
          status: 'COMPLETED',
          purchase_units: [
            {
              custom_id: 'blueprint',
              payments: {
                captures: [
                  {
                    status: 'COMPLETED',
                    amount: { value: '599.00', currency_code: 'AUD' },
                  },
                ],
              },
            },
          ],
          payer: {
            email_address: 'jane@example.com',
            name: {
              given_name: 'Jane',
              surname: 'Smith',
            },
          },
        }),
      };
    }

    return {
      ok: false,
      json: async () => ({}),
    };
  };

  paypalWebhookHandler.__setFulfillPayPalOrder(async (payload) => {
    fulfilledOrders.push(payload);
    return { fulfilled: true };
  });

  try {
    const req = {
      method: 'POST',
      headers: {
        'paypal-auth-algo': 'SHA256withRSA',
        'paypal-cert-url': 'https://api-m.paypal.com/certs/test',
        'paypal-transmission-id': 'transmission_id_test',
        'paypal-transmission-sig': 'signature_test',
        'paypal-transmission-time': '2026-05-04T00:00:00Z',
      },
      body: {
        id: 'WH-123',
        event_type: 'PAYMENT.CAPTURE.COMPLETED',
        resource: {
          id: 'CAPTURE123',
          amount: { value: '599.00', currency_code: 'AUD' },
          supplementary_data: {
            related_ids: {
              order_id: 'ORDER123',
            },
          },
        },
      },
    };
    const res = createJsonResponseRecorder();

    await paypalWebhookHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { received: true });
    assert.equal(
      calls.some((call) => call.url.includes('/v1/notifications/verify-webhook-signature')),
      true
    );
    assert.equal(calls.some((call) => call.url.includes('/v2/checkout/orders/ORDER123')), true);
    assert.equal(fulfilledOrders.length, 1);
    assert.equal(fulfilledOrders[0].orderID, 'ORDER123');
    assert.equal(fulfilledOrders[0].purchase.baseSlug, 'blueprint');
    assert.equal(fulfilledOrders[0].customer.email, 'student@example.com');
    assert.equal(payerEmail, 'jane@example.com');
  } finally {
    global.fetch = previousFetch;
    orderStore.load = originalLoad; orderStore.savePayer = originalSavePayer;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;
    delete process.env.PAYPAL_WEBHOOK_ID;
    paypalWebhookHandler.__resetForTests();
  }
});

test('isProductAvailable flags sold-out slugs as unavailable and open cohorts as available', () => {
  assert.equal(isProductAvailable('comprehensive'), false);
  assert.equal(isProductAvailable('s1-comprehensive'), false);
  assert.equal(isProductAvailable('s2-comprehensive'), false);
  assert.equal(isProductAvailable('mastery'), false);
  assert.equal(isProductAvailable('s1-rescue-sprint'), false);
  assert.equal(isProductAvailable('s2-rescue-sprint'), false);
  assert.equal(isProductAvailable('blueprint'), true);
});

test('payment intent handler rejects unavailable sprint products before creating a PaymentIntent', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  let createCalled = false;
  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      create: async () => {
        createCalled = true;
        return { client_secret: 'pi_secret_should_not_exist' };
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://rohanstutoring.com',
      },
      body: {
        slug: 's2-rescue-sprint',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
      },
    };
    const res = createJsonResponseRecorder();

    await createPaymentIntentHandler(req, res);

    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: 'This product is currently unavailable.' });
    assert.equal(createCalled, false);
  } finally {
    createPaymentIntentHandler.__resetForTests();
  }
});

test('payment intent handler creates combined PaymentIntents with base and upsell metadata', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  const createPayloads = [];
  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      create: async (payload) => {
        createPayloads.push(payload);
        return { client_secret: 'pi_secret_123' };
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://rohanstutoring.com',
      },
      body: {
        slug: 'blueprint',
        upsellSlug: 'mentoring-single',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
        cohort: '2',
        gaClientId: '123456789.987654321',
        gaSessionId: '1712345678',
      },
    };
    const res = createJsonResponseRecorder();

    await createPaymentIntentHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { clientSecret: 'pi_secret_123' });
    assert.equal(createPayloads.length, 1);
    assert.equal(createPayloads[0].amount, 69800);
    assert.equal(createPayloads[0].description, "Rohan's GAMSAT - blueprint + mentoring-single");
    assert.deepEqual(createPayloads[0].metadata, {
      product_slug: 'blueprint',
      base_slug: 'blueprint',
      upsell_slug: 'mentoring-single',
      customer_email: 'jane@example.com',
      customer_name: 'Jane Smith',
      customer_phone: '+61 400 111 222',
      cohort: '2',
      ga_client_id: '123456789.987654321',
      ga_session_id: '1712345678',
    });
  } finally {
    createPaymentIntentHandler.__resetForTests();
  }
});

test('payment intent handler does not wait indefinitely for Kit checkout-start capture', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.KIT_API_KEY = 'kit_test_123';
  process.env.KIT_TAG_ID_CHECKOUT_ABANDONED = '20070001';

  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      create: async () => ({
        id: 'pi_kit_slow',
        client_secret: 'pi_kit_slow_secret_123',
      }),
    },
  }));
  kit.__setFetch(async () => new Promise(() => {}));

  try {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://rohanstutoring.com',
      },
      body: {
        slug: 'blueprint',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    const result = await Promise.race([
      createPaymentIntentHandler(req, res).then(() => 'responded'),
      new Promise((resolve) => setTimeout(() => resolve('timed_out'), 75)),
    ]);

    assert.equal(result, 'responded');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { clientSecret: 'pi_kit_slow_secret_123' });
  } finally {
    createPaymentIntentHandler.__resetForTests();
    kit.__resetForTests();
    delete process.env.KIT_API_KEY;
    delete process.env.KIT_TAG_ID_CHECKOUT_ABANDONED;
  }
});

test('checkout lead capture queues abandoned checkout tag before payment setup', async () => {
  process.env.KIT_API_KEY = 'kit_test_123';
  process.env.KIT_TAG_ID_CHECKOUT_ABANDONED = '20070001';

  const fetchCalls = [];
  kit.__setFetch(async (url, options = {}) => {
    fetchCalls.push({ url, options });
    if (String(url).includes('/subscribers')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ subscriber: { id: 789, email_address: 'jane@example.com' } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
    };
  });

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      query: { action: 'checkoutLead' },
      body: {
        slug: 'comprehensive',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        value: 1599,
      },
    };
    const res = createJsonResponseRecorder();

    await createCheckoutHandler(req, res);
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(res.statusCode, 202);
    assert.deepEqual(res.body, { ok: true, status: 'queued' });
    assert.equal(fetchCalls.length, 2);
    const subscriberPayload = JSON.parse(fetchCalls[0].options.body);
    assert.equal(subscriberPayload.fields.checkout_product, 'GAMSAT S1 & S2 Comprehensive Course');
    assert.equal(subscriberPayload.fields.checkout_value, '1599');
    assert.match(String(fetchCalls[1].url), /\/tags\/20070001\/subscribe/);
  } finally {
    createCheckoutHandler.__resetForTests();
    kit.__resetForTests();
    delete process.env.KIT_API_KEY;
    delete process.env.KIT_TAG_ID_CHECKOUT_ABANDONED;
  }
});

test('payment intent handler persists essay upload recovery metadata after creating an essay-marking intent', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.ESSAY_UPLOAD_TOKEN_SECRET = 'upload_secret_for_tests';

  const createPayloads = [];
  const updatePayloads = [];
  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      create: async (payload) => {
        createPayloads.push(payload);
        return {
          id: 'pi_essay123',
          client_secret: 'pi_essay123_secret_abc',
          metadata: payload.metadata,
        };
      },
      update: async (id, payload) => {
        updatePayloads.push({ id, payload });
        return { id, metadata: payload.metadata };
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://rohanstutoring.com',
      },
      body: {
        slug: 'essay-marking',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    await createPaymentIntentHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { clientSecret: 'pi_essay123_secret_abc' });
    assert.equal(createPayloads.length, 1);
    assert.equal(updatePayloads.length, 1);
    assert.equal(updatePayloads[0].id, 'pi_essay123');
    assert.equal(
      updatePayloads[0].payload.metadata.essay_upload_url,
      'https://tally.so/r/zxQdMR?payment_intent=pi_essay123&product=essay-marking&upload_token=4bf2dcdd522ca15ad48c9c7e6a08533f89e2ceaa2c8be2fa65b64e3568c860b6&source=stripe_metadata'
    );
    assert.equal(
      updatePayloads[0].payload.metadata.essay_upload_token,
      '4bf2dcdd522ca15ad48c9c7e6a08533f89e2ceaa2c8be2fa65b64e3568c860b6'
    );
    assert.equal(updatePayloads[0].payload.metadata.essay_upload_required, 'true');
    assert.match(updatePayloads[0].payload.description, /Upload essay after payment:/);
  } finally {
    createPaymentIntentHandler.__resetForTests();
    delete process.env.ESSAY_UPLOAD_TOKEN_SECRET;
  }
});

test('validate coupon handler rejects high-ticket-only coupons for lower-ticket products', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  validateCouponHandler.__setStripeFactory(() => ({
    promotionCodes: {
      list: async () => ({
        data: [
          {
            id: 'promo_high_ticket_123',
            coupon: {
              id: 'coupon_high_ticket_123',
              valid: true,
              amount_off: 15000,
              metadata: {
                allowed_product_group: 'high_ticket',
                allowed_products: 'comprehensive,mastery',
              },
              name: 'High Ticket $150 Off',
            },
          },
        ],
      }),
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      query: { action: 'validateCoupon' },
      body: {
        code: 'ROHAN150',
        slug: 'blueprint',
      },
    };
    const res = createJsonResponseRecorder();

    await validateCouponHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      valid: false,
      error: 'This coupon is not valid for the selected product.',
    });
  } finally {
    validateCouponHandler.__setStripeFactory((secretKey) => require('stripe')(secretKey));
    delete process.env.STRIPE_SECRET_KEY;
  }
});

test('validate coupon handler returns a clean fixed-amount label for eligible products', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  validateCouponHandler.__setStripeFactory(() => ({
    promotionCodes: {
      list: async () => ({
        data: [
          {
            id: 'promo_high_ticket_123',
            coupon: {
              id: 'coupon_high_ticket_123',
              valid: true,
              amount_off: 15000,
              metadata: {
                allowed_product_group: 'high_ticket',
                allowed_products: 'comprehensive,mastery',
              },
              name: 'High Ticket 150 Off',
            },
          },
        ],
      }),
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      query: { action: 'validateCoupon' },
      body: {
        code: 'ESSENTIALS150',
        slug: 'comprehensive',
      },
    };
    const res = createJsonResponseRecorder();

    await validateCouponHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      valid: true,
      code: 'ESSENTIALS150',
      discount: { type: 'fixed', value: 150 },
      label: '$150 Off',
    });
  } finally {
    validateCouponHandler.__setStripeFactory((secretKey) => require('stripe')(secretKey));
    delete process.env.STRIPE_SECRET_KEY;
  }
});

test('validate coupon handler accepts fixed comprehensive instalment coupons', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  validateCouponHandler.__setStripeFactory(() => ({
    promotionCodes: {
      list: async () => ({
        data: [
          {
            id: 'promo_webinar_200',
            coupon: {
              id: 'coupon_webinar_200',
              valid: true,
              amount_off: 20000,
              metadata: {
                allowed_products: 'comprehensive',
              },
              name: 'Webinar $200 Off',
            },
          },
        ],
      }),
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      query: { action: 'validateCoupon' },
      body: {
        code: 'WEBINAR200',
        slug: 'comprehensive',
        paymentMode: 'instalments',
      },
    };
    const res = createJsonResponseRecorder();

    await validateCouponHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      valid: true,
      code: 'WEBINAR200',
      discount: { type: 'fixed', value: 200 },
      label: '$200 Off',
    });
  } finally {
    validateCouponHandler.__setStripeFactory((secretKey) => require('stripe')(secretKey));
    delete process.env.STRIPE_SECRET_KEY;
  }
});

test('payment intent handler rejects high-ticket-only coupons for lower-ticket products', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      create: async () => ({ client_secret: 'pi_secret_should_not_exist' }),
    },
    promotionCodes: {
      list: async () => ({
        data: [
          {
            id: 'promo_high_ticket_123',
            coupon: {
              id: 'coupon_high_ticket_123',
              valid: true,
              amount_off: 15000,
              metadata: {
                allowed_product_group: 'high_ticket',
                allowed_products: 'comprehensive,mastery',
              },
              name: 'High Ticket $150 Off',
            },
          },
        ],
      }),
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug: 'blueprint',
        couponCode: 'ROHAN150',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    await createPaymentIntentHandler(req, res);

    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, {
      error: 'This coupon is not valid for the selected product.',
    });
  } finally {
    createPaymentIntentHandler.__resetForTests();
    delete process.env.STRIPE_SECRET_KEY;
  }
});

test('payment intent status handler origin allow-list matches checkout endpoint', () => {
  assert.equal(paymentIntentStatusHandler.isAllowedOrigin('https://rohanstutoring.com'), true);
  assert.equal(paymentIntentStatusHandler.isAllowedOrigin('https://preview-build.vercel.app'), false);
  assert.equal(paymentIntentStatusHandler.isAllowedOrigin('http://127.0.0.1:3000'), true);
  assert.equal(paymentIntentStatusHandler.isAllowedOrigin('https://evil.example.com'), false);
});

test('instalment session handler spreads a mastery fixed coupon across monthly payments', withAvailableProducts(['comprehensive', 'mastery'], async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.STRIPE_PRICE_MASTERY_INSTALMENT = 'price_mastery_123';

  const createdSessions = [];
  createInstalmentSessionHandler.__setStripeFactory(() => ({
    promotionCodes: {
      list: async () => ({
        data: [
          {
            id: 'promo_high_ticket_123',
            coupon: {
              id: 'coupon_high_ticket_123',
              valid: true,
              amount_off: 20000,
              metadata: {
                allowed_products: 'mastery',
              },
              name: 'Webinar $200 Off',
            },
          },
        ],
      }),
    },
    checkout: {
      sessions: {
        create: async (payload) => {
          createdSessions.push(payload);
          return { url: 'https://checkout.stripe.test/session_456' };
        },
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: { origin: 'https://rohanstutoring.com' },
      body: {
        slug: 'mastery',
        paymentMode: 'instalments',
        couponCode: 'WEBINAR200',
        customerName: 'Jane Smith',
        email: 'jane@example.com',
        phone: '+61 400 111 222',
        origin: 'https://rohanstutoring.com',
        cohort: '2',
        gaClientId: '123456789.987654321',
        gaSessionId: '1712345678',
      },
    };
    const res = createJsonResponseRecorder();

    await createInstalmentSessionHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(createdSessions.length, 1);
    assert.equal(createdSessions[0].discounts, undefined);
    assert.equal(createdSessions[0].allow_promotion_codes, false);
    assert.equal(createdSessions[0].line_items[0].price, undefined);
    assert.equal(createdSessions[0].line_items[0].price_data.unit_amount, 69900);
    assert.deepEqual(createdSessions[0].line_items[0].price_data.recurring, { interval: 'month' });
    assert.equal(createdSessions[0].metadata.coupon_code, 'WEBINAR200');
    assert.equal(createdSessions[0].metadata.discount_amount, '20000');
    assert.equal(createdSessions[0].metadata.discount_per_instalment, '5000');
    assert.equal(createdSessions[0].metadata.cohort, '2');
    assert.equal(createdSessions[0].metadata.ga_client_id, '123456789.987654321');
    assert.equal(createdSessions[0].metadata.ga_session_id, '1712345678');
    assert.equal(createdSessions[0].subscription_data.metadata.coupon_code, 'WEBINAR200');
    assert.equal(createdSessions[0].subscription_data.metadata.ga_client_id, '123456789.987654321');
    assert.equal(res.body.url, 'https://checkout.stripe.test/session_456');
  } finally {
    createInstalmentSessionHandler.__resetForTests();
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_MASTERY_INSTALMENT;
  }
}));

test('payment intent status handler validates Stripe payment-intent IDs', () => {
  assert.equal(paymentIntentStatusHandler.isValidPaymentIntentId('pi_123'), true);
  assert.equal(paymentIntentStatusHandler.isValidPaymentIntentId('seti_123'), false);
  assert.equal(paymentIntentStatusHandler.isValidPaymentIntentId(''), false);
});

test('payment intent status handler returns status with safe checkout metadata', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';
  process.env.ESSAY_UPLOAD_TOKEN_SECRET = 'upload_secret_for_tests';

  paymentIntentStatusHandler.__setStripeFactory(() => ({
    paymentIntents: {
      retrieve: async (paymentIntentId) => {
        assert.equal(paymentIntentId, 'pi_123');
        return {
          status: 'succeeded',
          metadata: {
            product_slug: 'essay-marking',
            base_slug: 'essay-marking',
            upsell_slug: 'essay-collection',
            essay_upload_token: 'persisted_token',
            customer_email: 'jane@example.com',
            customer_name: 'Jane Smith',
          },
        };
      },
    },
  }));

  try {
    const req = {
      method: 'GET',
      headers: {
        origin: 'https://rohanstutoring.com',
      },
      query: {
        payment_intent: 'pi_123',
      },
    };
    const res = createJsonResponseRecorder();

    await paymentIntentStatusHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      status: 'succeeded',
      paymentIntentId: '',
      metadata: {
        base_slug: 'essay-marking',
        product_slug: 'essay-marking',
        upsell_slug: 'essay-collection',
        upsell_slug_2: '',
        payment_mode: '',
        coupon_code: '',
        cohort: '',
      },
    });
  } finally {
    paymentIntentStatusHandler.__resetForTests();
    delete process.env.ESSAY_UPLOAD_TOKEN_SECRET;
  }
});

test('payment intent handler sends Stripe idempotency keys for retries in the same minute', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123';

  const createCalls = [];
  const previousNow = Date.now;
  Date.now = () => new Date('2026-05-13T12:34:56.000Z').valueOf();

  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      create: async (payload, options) => {
        createCalls.push({ payload, options });
        return { client_secret: 'pi_secret_123' };
      },
    },
  }));

  try {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://rohanstutoring.com',
      },
      body: {
        slug: 'blueprint',
        upsellSlug: 'mentoring-single',
        email: 'jane@example.com',
        customerName: 'Jane Smith',
        phone: '+61 400 111 222',
      },
    };
    const res = createJsonResponseRecorder();

    await createPaymentIntentHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(createCalls.length, 1);
    assert.equal(createCalls[0].options.idempotencyKey, 'pi-jane@example.com-blueprint-mentoring-single-29644594');
  } finally {
    Date.now = previousNow;
    createPaymentIntentHandler.__resetForTests();
    delete process.env.STRIPE_SECRET_KEY;
  }
});

test('public config handler origin allow-list matches checkout endpoint', () => {
  assert.equal(createCheckoutHandler.isAllowedOrigin('https://rohanstutoring.com'), true);
  assert.equal(createCheckoutHandler.isAllowedOrigin('https://preview-build.vercel.app'), false);
  assert.equal(createCheckoutHandler.isAllowedOrigin('http://127.0.0.1:3000'), true);
  assert.equal(createCheckoutHandler.isAllowedOrigin('https://evil.example.com'), false);
});

test('public config handler allows same-site browser requests without an origin header', async () => {
  const previousStripeKey = process.env.STRIPE_PUBLISHABLE_KEY;
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_123';

  const req = {
    method: 'GET',
    headers: {},
    query: { action: 'publicConfig' },
  };
  const res = createJsonResponseRecorder();

  await publicConfigHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.stripePublishableKey, 'pk_test_123');

  if (previousStripeKey === undefined) {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
  } else {
    process.env.STRIPE_PUBLISHABLE_KEY = previousStripeKey;
  }
});

test('unrestricted coupons are refused on high-ticket cohorts but allowed elsewhere', () => {
  // A coupon with no product metadata used to pass for every slug, so a
  // leftover test coupon could zero out a $1,599 cohort enrolment.
  const unrestricted = { id: 'c_open', amount_off: 169800, metadata: {} };

  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(unrestricted, 'comprehensive'), false);
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(unrestricted, 'mastery'), false);
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(unrestricted, 'blueprint'), true);
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(unrestricted, 'starter-pack'), true);

  // Explicitly scoped coupons still reach the cohorts.
  const scoped = { id: 'c_scoped', amount_off: 20000, metadata: { allowed_products: 'comprehensive' } };
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(scoped, 'comprehensive'), true);
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(scoped, 'mastery'), false);

  // So does the high_ticket group shorthand.
  const grouped = { id: 'c_group', amount_off: 15000, metadata: { allowed_product_group: 'high_ticket' } };
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(grouped, 'comprehensive'), true);
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(grouped, 'mastery'), true);
  assert.equal(createPaymentIntentHandler.isCouponEligibleForProduct(grouped, 'blueprint'), false);
});

test('every instalment label discloses the total, which is higher than paying upfront', () => {
  for (const [slug, product] of Object.entries(PRODUCTS)) {
    const inst = product && product.instalment;
    if (!inst || !inst.plan) continue;

    const { count, firstPayment, recurringPayment } = inst.plan;
    const total = firstPayment + recurringPayment * (count - 1);
    const upfront = product.priceCents / 100;

    assert.ok(
      total > upfront,
      `${slug}: instalment total ${total} should exceed the upfront price ${upfront}`
    );

    const formatted = total.toLocaleString('en-AU');
    assert.ok(
      inst.label.includes(`$${formatted} total`),
      `${slug}: instalment label must disclose the $${formatted} total, got "${inst.label}"`
    );
  }
});

test('the payment selector and the order box quote the same instalment figures under a coupon', () => {
  // A $1,599 coupon on the $499 x 4 plan discounts $399.75 off each payment,
  // leaving $99.25. The selector used to read plan.firstPayment directly, so it
  // still advertised $499 due today while the box below said $99.25. Two prices
  // for the same thing on one screen.
  const selection = {
    ...getInitialSelection('comprehensive', PRODUCTS.comprehensive),
    pageSlug: 'comprehensive',
    paymentMode: 'instalments',
    couponAmount: 1599,
  };

  const summary = getInstalmentPlanSummary(selection);
  const markup = buildPaymentModeMarkup('comprehensive', selection);

  assert.equal(summary.dueToday, 99.25);
  assert.equal(summary.futurePaymentAmount, 99.25);
  assert.match(markup, /\$99\.25 due today/);
  assert.doesNotMatch(markup, /\$499 due today/);
});

test('PayPal create handler refuses orders the PayPal flow cannot charge correctly', async () => {
  process.env.PAYPAL_CLIENT_ID = 'paypal_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal_secret_test';
  const previousFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const customer = {
    email: 'jane@example.com',
    customerName: 'Jane Smith',
    phone: '+61 400 111 222',
  };
  const cases = [
    { action: 'create', slug: 'advanced', paymentMode: 'instalments' },
    { action: 'create', slug: 'blueprint', paymentMode: 'afterpay' },
    { action: 'create', slug: 'advanced', couponCode: 'SAVE100' },
    { action: 'create', slug: 'blueprint', upsellSlug: 'mentoring-single', upsellQuantity: 3 },
    { action: 'create', slug: 'blueprint', upsellSlug: 'mentoring-single', upsellSlug2: 'essay-pack-10' },
  ];

  try {
    for (const body of cases) {
      const req = {
        method: 'POST',
        headers: { origin: 'https://rohanstutoring.com' },
        body: { ...body, ...customer },
      };
      const res = createJsonResponseRecorder();
      await createPayPalOrderHandler(req, res);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.equal(res.body.error, paypalValidation.PAYPAL_UNAVAILABLE_MESSAGE, JSON.stringify(body));
    }
    assert.equal(fetchCalls.length, 0);
  } finally {
    global.fetch = previousFetch;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;
  }
});

test('PayPal eligibility allows plain pay-in-full orders with one add-on', () => {
  const resolve = (body) => paypalValidation.getPayPalIneligibilityReason(
    body,
    createPaymentIntentHandler.resolveCheckoutPurchase(body)
  );
  assert.equal(resolve({ slug: 'comprehensive' }), '');
  assert.equal(resolve({ slug: 'comprehensive', paymentMode: 'full', couponCode: '' }), '');
  assert.equal(resolve({ slug: 'mastery', upsellSlug: 'mentoring-single', upsellQuantity: 1 }), '');
  assert.equal(resolve({ slug: 'blueprint', upsellSlug: 'essay-pack-10' }), '');
  assert.notEqual(resolve({ slug: 'comprehensive', paymentMode: 'instalments' }), '');
  assert.notEqual(resolve({ slug: 'comprehensive', couponCode: 'SAVE100' }), '');
});

test('Checkout offers PayPal only for plain pay-in-full selections', () => {
  const base = { paymentMode: 'full', couponCode: null, upsellSelected: false, upsell: null };
  assert.equal(isPayPalEligible(base), true);
  assert.equal(isPayPalEligible({ ...base, paymentMode: 'instalments' }), false);
  assert.equal(isPayPalEligible({ ...base, paymentMode: 'afterpay' }), false);
  assert.equal(isPayPalEligible({ ...base, couponCode: 'SAVE100' }), false);
  assert.equal(isPayPalEligible({
    ...base,
    secondUpsell: { slug: 'essay-pack-10' },
    secondUpsellSelected: true,
  }), false);
  const quantityBump = { slug: 'mentoring-single', quantityEnabled: true, minQuantity: 1 };
  assert.equal(isPayPalEligible({ ...base, upsell: quantityBump, upsellSelected: true, upsellQuantity: 1 }), true);
  assert.equal(isPayPalEligible({ ...base, upsell: quantityBump, upsellSelected: true, upsellQuantity: 3 }), false);
  assert.equal(isPayPalEligible({ ...base, upsell: { slug: 'essay-pack-10' }, upsellSelected: true }), true);
});

test('PayPal buttons stop before opening and show the real reason when details are missing', async () => {
  const previousDocument = global.document;
  const previousPayPal = global.paypal;
  const env = createCheckoutSubmitTestEnv('?product=essay-marking');
  env.elements['#first-name'].value = '';
  let config = null;
  global.document = env.documentObject;
  global.paypal = {
    Buttons(cfg) {
      config = cfg;
      return { render() {} };
    },
  };

  try {
    initPayPalButtons({ paymentMode: 'full', couponCode: null, upsellSelected: false, upsell: null });

    let rejected = false;
    let resolved = false;
    await config.onClick({}, { reject() { rejected = true; }, resolve() { resolved = true; } });
    assert.equal(rejected, true);
    assert.equal(resolved, false);
    assert.equal(env.elements['#card-error'].textContent, 'Please fill in all fields.');

    await assert.rejects(() => config.createOrder());
    config.onError(new Error('PayPal SDK wrapper error'));
    assert.equal(env.elements['#card-error'].textContent, 'Please fill in all fields.');

    env.elements['#first-name'].value = 'Jane';
    rejected = false;
    await config.onClick({}, { reject() { rejected = true; }, resolve() { resolved = true; } });
    assert.equal(rejected, false);
    assert.equal(resolved, true);
  } finally {
    global.document = previousDocument;
    global.paypal = previousPayPal;
  }
});

test('PayPal validation reads custom_id from the capture when the purchase unit omits it', () => {
  const purchase = createPaymentIntentHandler.resolveCheckoutPurchase({ slug: 'blueprint' });
  const amount = paypalValidation.formatPayPalAmount(purchase.amount);

  // Shape of a real /capture response: custom_id lives on the capture only.
  const result = paypalValidation.validateCompletedPayPalOrder(
    {
      id: 'ORDER123',
      status: 'COMPLETED',
      purchase_units: [
        {
          reference_id: 'default',
          payments: {
            captures: [
              {
                status: 'COMPLETED',
                custom_id: 'blueprint',
                amount: { value: amount, currency_code: 'AUD' },
              },
            ],
          },
        },
      ],
    },
    purchase,
    'ORDER123'
  );

  assert.equal(result.error, undefined);
  assert.equal(result.customId, 'blueprint');

  const wrongProduct = paypalValidation.validateCompletedPayPalOrder(
    {
      id: 'ORDER123',
      status: 'COMPLETED',
      purchase_units: [
        {
          payments: {
            captures: [
              {
                status: 'COMPLETED',
                custom_id: 'essay-marking',
                amount: { value: amount, currency_code: 'AUD' },
              },
            ],
          },
        },
      ],
    },
    purchase,
    'ORDER123'
  );

  assert.equal(wrongProduct.error, 'Captured PayPal product does not match checkout product.');
});

test('PayPal order is returned only after its student recipient is saved', async () => {
  const store = require('../api/_lib/_paypal-order-store.js');
  const oldSave = store.save, oldFetch = global.fetch;
  process.env.PAYPAL_CLIENT_ID = 'paypal_client_test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal_secret_test';
  let saved, rejectSave = false;
  store.save = async record => { if (rejectSave) throw new Error('database unavailable'); saved = record; };
  global.fetch = async url => String(url).includes('/v1/oauth2/token')
    ? { ok: true, json: async () => ({ access_token: 'test' }) }
    : { ok: true, json: async () => ({ id: 'ORDER123' }) };
  const request = { method: 'POST', headers: { origin: 'https://rohanstutoring.com' }, body: { slug: 'blueprint', email: 'student@example.com', customerName: 'Student Name', phone: '+61 400 111 222' } };
  try {
    const first = createJsonResponseRecorder();
    await payPalOrderHandler(request, first);
    assert.equal(first.statusCode, 200);
    assert.equal(saved.customer.email, 'student@example.com');
    assert.equal(saved.purchase.amount, 59900);
    rejectSave = true;
    const second = createJsonResponseRecorder();
    await payPalOrderHandler(request, second);
    assert.equal(second.statusCode, 500);
    assert.equal(second.body.orderID, undefined);
  } finally {
    store.save = oldSave; global.fetch = oldFetch;
    delete process.env.PAYPAL_CLIENT_ID; delete process.env.PAYPAL_CLIENT_SECRET;
  }
});

test('PayPal webhook holds an old order without a saved recipient for review', async () => {
  process.env.PAYPAL_CLIENT_ID = 'test'; process.env.PAYPAL_CLIENT_SECRET = 'test'; process.env.PAYPAL_WEBHOOK_ID = 'test';
  const store = require('../api/_lib/_paypal-order-store.js'), oldLoad = store.load, oldFetch = global.fetch;
  let fulfilled = false;
  store.load = async () => { throw new Error('PayPal order has no saved checkout recipient; manual review required'); };
  global.fetch = async url => {
    if (String(url).includes('/oauth2/token')) return { ok: true, json: async () => ({ access_token: 'test' }) };
    if (String(url).includes('/verify-webhook-signature')) return { ok: true, json: async () => ({ verification_status: 'SUCCESS' }) };
    return { ok: true, json: async () => ({ id: 'ORDER123', status: 'COMPLETED' }) };
  };
  paypalWebhookHandler.__setFulfillPayPalOrder(async () => { fulfilled = true; });
  try {
    const res = createJsonResponseRecorder();
    await paypalWebhookHandler({ method: 'POST', headers: {}, body: { event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { supplementary_data: { related_ids: { order_id: 'ORDER123' } } } } }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(fulfilled, false);
  } finally {
    store.load = oldLoad; global.fetch = oldFetch; paypalWebhookHandler.__resetForTests();
    delete process.env.PAYPAL_CLIENT_ID; delete process.env.PAYPAL_CLIENT_SECRET; delete process.env.PAYPAL_WEBHOOK_ID;
  }
});

test('march-intensive catalog, 3-pay instalments, and sitting-number metadata work end to end', async () => {
  const product = PRODUCTS['march-intensive'];
  assert.ok(product, 'march-intensive should exist in PRODUCTS');
  assert.equal(product.price, 1699);
  assert.equal(product.askSittingNumber, true);
  assert.equal(CATALOG['march-intensive'].available, true);
  assert.deepEqual(getPaymentModeOptions('march-intensive'), ['full', 'instalments']);

  const instalmentMarkup = buildInstalmentLinkMarkup(product);
  assert.match(instalmentMarkup, /Pay in 3 instalments/);
  assert.match(instalmentMarkup, /3 × \$629 instalments/);
  assert.match(instalmentMarkup, /\(\$1,887 total\)/);

  const planSummary = getInstalmentPlanSummary({
    pageSlug: 'march-intensive',
    paymentMode: 'instalments',
    price: 1699,
  });
  assert.equal(planSummary.dueToday, 629);
  assert.equal(planSummary.futurePaymentCount, 2);
  assert.equal(planSummary.futurePaymentAmount, 629);

  // Verify sitting number flows into Stripe PaymentIntent and Subscription metadata.
  const capturedIntents = [];
  const capturedSessions = [];
  const previousSecret = process.env.STRIPE_SECRET_KEY;
  const previousPrice = process.env.STRIPE_PRICE_MARCH_INTENSIVE_INSTALMENT;
  process.env.STRIPE_SECRET_KEY = 'sk_test_march_intensive';
  process.env.STRIPE_PRICE_MARCH_INTENSIVE_INSTALMENT = 'price_1UgOGgH5JsZI731GoLkqqO2P';

  createPaymentIntentHandler.__setStripeFactory(() => ({
    paymentIntents: {
      async create(payload) {
        capturedIntents.push(payload);
        return { id: 'pi_march_test', client_secret: 'pi_march_secret' };
      },
    },
    checkout: {
      sessions: {
        async create(payload) {
          capturedSessions.push(payload);
          return { id: 'cs_march_test', url: 'https://checkout.stripe.com/c/pay/cs_march_test' };
        },
      },
    },
  }));

  try {
    const oneOffRes = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; },
      end() { return this; },
    };
    await createPaymentIntentHandler({
      method: 'POST',
      headers: { origin: 'https://www.rohanstutoring.com' },
      body: {
        mode: 'one_off',
        slug: 'march-intensive',
        email: 'student@example.com',
        customerName: 'Alex Student',
        phone: '+61 400 123 456',
        sittingNumber: 'second',
      },
    }, oneOffRes);
    assert.equal(oneOffRes.statusCode, 200);
    assert.equal(capturedIntents.length, 1);
    assert.equal(capturedIntents[0].amount, 169900);
    assert.equal(capturedIntents[0].metadata.gamsat_sitting, 'second');

    const instRes = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; },
      end() { return this; },
    };
    await createPaymentIntentHandler({
      method: 'POST',
      headers: { origin: 'https://www.rohanstutoring.com' },
      body: {
        mode: 'instalment',
        paymentMode: 'instalments',
        slug: 'march-intensive',
        email: 'student@example.com',
        customerName: 'Alex Student',
        phone: '+61 400 123 456',
        sittingNumber: 'third_or_more',
      },
    }, instRes);
    assert.equal(instRes.statusCode, 200);
    assert.equal(capturedSessions.length, 1);
    assert.equal(capturedSessions[0].line_items[0].price, 'price_1UgOGgH5JsZI731GoLkqqO2P');
    assert.equal(capturedSessions[0].metadata.gamsat_sitting, 'third_or_more');
    assert.equal(capturedSessions[0].subscription_data.metadata.gamsat_sitting, 'third_or_more');
  } finally {
    createPaymentIntentHandler.__resetForTests();
    if (previousSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousSecret;
    if (previousPrice === undefined) delete process.env.STRIPE_PRICE_MARCH_INTENSIVE_INSTALMENT;
    else process.env.STRIPE_PRICE_MARCH_INTENSIVE_INSTALMENT = previousPrice;
  }
});

test('legacy approved PayPal checkout stores the student before capture', async () => {
  process.env.PAYPAL_CLIENT_ID = 'test'; process.env.PAYPAL_CLIENT_SECRET = 'test';
  process.env.PAYPAL_LEGACY_ORDER_CUTOFF = '2026-12-12T00:00:00Z';
  const store = require('../api/_lib/_paypal-order-store.js');
  const oldLoad = store.load, oldSave = store.save, oldFetch = global.fetch;
  let saved, captured = false;
  store.load = async () => { const error = new Error('not found'); error.code = 'PAYPAL_ORDER_NOT_FOUND'; throw error; };
  store.save = async data => { saved = data; };
  global.fetch = async (url, options = {}) => {
    if (String(url).includes('/oauth2/token')) return { ok: true, json: async () => ({ access_token: 'test' }) };
    if (String(url).endsWith('/capture')) {
      captured = true;
      assert.equal(saved.customer.email, 'student@example.com');
      return { ok: true, json: async () => ({ id: 'ORDER123', status: 'COMPLETED', purchase_units: [{ custom_id: 'blueprint', payments: { captures: [{ status: 'COMPLETED', amount: { value: '599.00', currency_code: 'AUD' } }] } }] }) };
    }
    return { ok: true, json: async () => ({ id: 'ORDER123', status: 'APPROVED', create_time: '2026-12-11T23:00:00Z', purchase_units: [{ custom_id: 'blueprint', amount: { value: '599.00', currency_code: 'AUD' } }] }) };
  };
  try {
    const res = createJsonResponseRecorder();
    await payPalOrderHandler({ method: 'POST', headers: { origin: 'https://rohanstutoring.com' }, body: { action: 'capture', orderID: 'ORDER123', slug: 'blueprint', email: 'student@example.com', customerName: 'Student Name', phone: '+61 400 111 222' } }, res);
    assert.equal(res.statusCode, 200); assert.equal(captured, true);
  } finally { store.load = oldLoad; store.save = oldSave; global.fetch = oldFetch; delete process.env.PAYPAL_CLIENT_ID; delete process.env.PAYPAL_CLIENT_SECRET; delete process.env.PAYPAL_LEGACY_ORDER_CUTOFF; }
});

test('legacy recovery rejects orders created after the cutoff and storage errors', async () => {
  process.env.PAYPAL_CLIENT_ID = 'test'; process.env.PAYPAL_CLIENT_SECRET = 'test'; process.env.PAYPAL_LEGACY_ORDER_CUTOFF = '2026-12-12T00:00:00Z';
  const store = require('../api/_lib/_paypal-order-store.js');
  const oldLoad = store.load, oldSave = store.save, oldFetch = global.fetch;
  let mode = 'missing', saves = 0, lookups = 0;
  store.load = async () => { const error = new Error(mode); if (mode === 'missing') error.code = 'PAYPAL_ORDER_NOT_FOUND'; throw error; };
  store.save = async () => { saves++; };
  global.fetch = async url => {
    lookups++;
    if (String(url).includes('/oauth2/token')) return { ok: true, json: async () => ({ access_token: 'test' }) };
    return { ok: true, json: async () => ({ id: 'ORDER123', status: 'APPROVED', create_time: '2026-12-12T00:00:00Z', purchase_units: [{ custom_id: 'blueprint', amount: { value: '599.00', currency_code: 'AUD' } }] }) };
  };
  const req = { method: 'POST', headers: { origin: 'https://rohanstutoring.com' }, body: { action: 'capture', orderID: 'ORDER123', slug: 'blueprint', email: 'student@example.com', customerName: 'Student Name', phone: '+61 400 111 222' } };
  try {
    let res = createJsonResponseRecorder(); await payPalOrderHandler(req, res); assert.equal(res.statusCode, 500); assert.equal(saves, 0);
    mode = 'database unavailable'; lookups = 0;
    res = createJsonResponseRecorder(); await payPalOrderHandler(req, res); assert.equal(res.statusCode, 500); assert.equal(lookups, 0); assert.equal(saves, 0);
  } finally { store.load = oldLoad; store.save = oldSave; global.fetch = oldFetch; delete process.env.PAYPAL_CLIENT_ID; delete process.env.PAYPAL_CLIENT_SECRET; delete process.env.PAYPAL_LEGACY_ORDER_CUTOFF; }
});
