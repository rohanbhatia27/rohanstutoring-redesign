const { PAYPAL_API, getPayPalAccessToken } = require('./_lib/_paypal.js');
const createCheckoutHandler = require('./create-checkout.js');
const {
  PAYPAL_CURRENCY,
  PAYPAL_UNAVAILABLE_MESSAGE,
  formatPayPalAmount,
  getPayPalIneligibilityReason,
  getPayPalPurchaseCustomId,
  isValidPayPalOrderId,
  validateCompletedPayPalOrder,
  resolvePayPalPurchaseFromBody,
} = require('./_lib/_paypal-order-validation.js');
const { checkRateLimit } = require('./_lib/_rate-limit.js');
const { syncCheckoutStartedTag } = require('./_lib/_kit.js');
const orderStore = require('./_lib/_paypal-order-store.js');

// Capture an abandoned-checkout lead without ever blocking or failing payment.
function captureCheckoutStarted({ baseSlug, email, customerName, value }) {
  syncCheckoutStartedTag({ baseSlug, email, customerName, value }).catch((err) => {
    console.warn('[kit] checkout-started capture failed:', err.message);
  });
}

const { isAllowedOrigin, resolveCheckoutPurchase, normaliseCustomerDetails } = createCheckoutHandler;

async function handleCreateOrder(req, res, body) {
  const purchase = resolveCheckoutPurchase(body);
  if (purchase.error) {
    return res.status(400).json({ error: purchase.error });
  }

  if (getPayPalIneligibilityReason(body, purchase)) {
    return res.status(400).json({ error: PAYPAL_UNAVAILABLE_MESSAGE });
  }

  const customer = normaliseCustomerDetails(body);
  if (customer.error) {
    return res.status(400).json({ error: customer.error });
  }

  const rl = await checkRateLimit(req, { bucket: 'payment', email: customer.email });
  if (rl.limited) {
    return res.status(429).json({ error: rl.message });
  }

  const amountValue = formatPayPalAmount(purchase.amount);
  const customId = getPayPalPurchaseCustomId(purchase);
  const description = purchase.upsellSlug
    ? `Rohan's GAMSAT - ${purchase.baseSlug} + ${purchase.upsellSlug}`
    : `Rohan's GAMSAT - ${purchase.baseSlug}`;

  try {
    const accessToken = await getPayPalAccessToken();

    const orderResponse = await fetch(`${PAYPAL_API}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [
          {
            amount: {
              currency_code: PAYPAL_CURRENCY,
              value: amountValue,
            },
            custom_id: customId,
            description,
          },
        ],
      }),
    });

    if (!orderResponse.ok) {
      const errorData = await orderResponse.json().catch(() => ({}));
      console.error('PayPal order creation failed:', errorData);
      return res.status(500).json({ error: 'Payment setup failed. Please try again.' });
    }

    const order = await orderResponse.json();
    if (!isValidPayPalOrderId(order.id)) throw new Error('Invalid PayPal order ID returned');
    await orderStore.save({ orderID: order.id, customer, purchase, currency: PAYPAL_CURRENCY });

    captureCheckoutStarted({
      baseSlug: purchase.baseSlug,
      email: customer.email,
      customerName: customer.customerName,
      value: purchase.amount / 100,
    });

    return res.status(200).json({ orderID: order.id });
  } catch (err) {
    console.error('PayPal create-order error:', err.message);
    return res.status(500).json({ error: 'Payment setup failed. Please try again.' });
  }
}

async function handleCaptureOrder(req, res, body) {
  const orderID = String(body.orderID || '').trim();
  if (!orderID) {
    return res.status(400).json({ error: 'Missing PayPal order ID.' });
  }

  if (!isValidPayPalOrderId(orderID)) {
    return res.status(400).json({ error: 'Invalid PayPal order ID.' });
  }

  try {
    let saved;
    try {
      saved = await orderStore.load(orderID);
    } catch (error) {
      if (error.code !== 'PAYPAL_ORDER_NOT_FOUND') throw error;
      const cutoff = Date.parse(String(process.env.PAYPAL_LEGACY_ORDER_CUTOFF || ''));
      if (!Number.isFinite(cutoff)) throw error;
      const resolved = resolvePayPalPurchaseFromBody(body);
      if (resolved.error || getPayPalIneligibilityReason(body, resolved.purchase)) throw new Error('Invalid legacy checkout');
      const token = await getPayPalAccessToken();
      const response = await fetch(`${PAYPAL_API}/v2/checkout/orders/${encodeURIComponent(orderID)}`, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      if (!response.ok) throw new Error('Legacy PayPal order lookup failed');
      const order = await response.json();
      const unit = order.purchase_units?.[0];
      const created = Date.parse(order.create_time || '');
      if (order.id !== orderID || order.status !== 'APPROVED' || !Number.isFinite(created) || created >= cutoff ||
          order.purchase_units?.length !== 1 || unit.custom_id !== getPayPalPurchaseCustomId(resolved.purchase) ||
          unit.amount?.currency_code !== PAYPAL_CURRENCY || unit.amount?.value !== formatPayPalAmount(resolved.purchase.amount)) {
        throw new Error('Legacy PayPal order could not be verified');
      }
      await orderStore.save({ orderID, customer: resolved.customer, purchase: resolved.purchase, currency: PAYPAL_CURRENCY });
      saved = { ...resolved, amountCents: resolved.purchase.amount, currency: PAYPAL_CURRENCY };
    }
    const { purchase, customer } = saved;
    if (!purchase || purchase.amount !== saved.amountCents || saved.currency !== PAYPAL_CURRENCY || !customer.email) throw new Error('Invalid saved PayPal order');
    const rl = await checkRateLimit(req, { bucket: 'payment', email: customer.email });
    if (rl.limited) return res.status(429).json({ error: rl.message });
    const accessToken = await getPayPalAccessToken();

    const captureResponse = await fetch(
      `${PAYPAL_API}/v2/checkout/orders/${encodeURIComponent(orderID)}/capture`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!captureResponse.ok) {
      const errorData = await captureResponse.json().catch(() => ({}));
      console.error('PayPal capture failed:', errorData);
      return res.status(500).json({ error: 'Payment capture failed. Please try again.' });
    }

    const captureData = await captureResponse.json();

    const validation = validateCompletedPayPalOrder(captureData, purchase, orderID);
    if (validation.error) {
      console.error('PayPal capture validation failed:', validation.error);
      return res.status(400).json({ error: validation.error });
    }

    console.log('PayPal order captured:', {
      orderID: validation.orderID,
      status: 'COMPLETED',
      amount: validation.amount,
      currency: validation.currency,
      baseSlug: purchase.baseSlug,
      upsellSlug: purchase.upsellSlug || null,
      customerName: customer.customerName,
      email: customer.email,
      fulfillmentRequired: true,
    });

    return res.status(200).json({
      status: 'succeeded',
      orderID: validation.orderID,
      metadata: {
        base_slug: purchase.baseSlug,
        upsell_slug: purchase.upsellSlug || '',
      },
    });
  } catch (err) {
    console.error('PayPal capture error:', err.message);
    return res.status(500).json({ error: 'Payment capture failed. Please try again.' });
  }
}

async function payPalOrderHandler(req, res) {
  const origin = req.headers.origin || '';

  if (!isAllowedOrigin(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : null;
  if (!body) {
    return res.status(400).json({ error: 'Missing or invalid JSON body' });
  }

  const action = String(body.action || '').trim().toLowerCase();
  const isCapture = action === 'capture'
    || (!action && String(body.orderID || '').trim() !== '');

  if (isCapture) {
    return handleCaptureOrder(req, res, body);
  }

  return handleCreateOrder(req, res, body);
}

module.exports = payPalOrderHandler;
