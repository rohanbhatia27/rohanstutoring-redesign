const Stripe = require('stripe');
const fulfillPaymentIntent = require('./_lib/_fulfill-payment-intent.js');
const { sendGa4Purchase } = require('./_lib/_ga4-measurement-protocol.js');
const ensureInstalmentSchedule = require('./_lib/_instalment-schedule.js');
const { recordPromoRedemption } = require('./_lib/_promo-redemptions.js');
const sendFulfillmentAlert = require('./_lib/_fulfillment-alerts.js');

let stripeFactory = (secretKey) => Stripe(secretKey);
let fulfillPaymentIntentImpl = fulfillPaymentIntent;
let fulfillInstalmentCheckoutImpl = fulfillPaymentIntent.fulfillInstalmentCheckout;
let sendGa4PurchaseImpl = sendGa4Purchase;
let alertFn = sendFulfillmentAlert;
const INSTALMENT_WEBHOOK_EVENTS = new Set([
  'checkout.session.completed',
  'invoice.paid',
  'invoice.payment_failed',
]);

function getStripeClient() {
  const secretKey = String(process.env.STRIPE_SECRET_KEY || '').trim();

  if (!secretKey) {
    throw new Error('Missing STRIPE_SECRET_KEY environment variable');
  }

  return stripeFactory(secretKey);
}

function getWebhookSecret() {
  const webhookSecret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();

  if (!webhookSecret) {
    throw new Error('Missing STRIPE_WEBHOOK_SECRET environment variable');
  }

  return webhookSecret;
}

async function readRawBody(req) {
  if (Buffer.isBuffer(req.rawBody)) {
    return req.rawBody;
  }

  if (typeof req.rawBody === 'string') {
    return Buffer.from(req.rawBody, 'utf8');
  }

  if (req && typeof req.on === 'function') {
    const chunks = [];

    await new Promise((resolve, reject) => {
      req.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on('end', resolve);
      req.on('error', reject);
    });

    if (chunks.length > 0) {
      return Buffer.concat(chunks);
    }
  }

  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }

  if (typeof req.body === 'string') {
    return Buffer.from(req.body, 'utf8');
  }

  throw new Error('Raw Stripe webhook body unavailable.');
}

async function pingBetterStackHeartbeat() {
  const url = String(process.env.BETTER_STACK_PAYMENT_HEARTBEAT_URL || '').trim();
  if (!url) return;
  try {
    await fetch(url);
  } catch (err) {
    console.error('Better Stack heartbeat ping failed:', err.message);
  }
}

async function sendGa4PurchaseNonFatal(payload) {
  try {
    await sendGa4PurchaseImpl(payload);
  } catch (error) {
    console.warn('[stripe-webhook] GA4 purchase dispatch failed:', error.message);
  }
}

// Never fails the webhook: the student has paid and been fulfilled, so a
// tracking error only means the code may stay live. Alert so it can be
// switched off by hand.
async function recordPromoRedemptionNonFatal({ stripeClient, metadata, transactionId }) {
  const code = String((metadata && metadata.coupon_code) || '').trim();
  if (!code) return;
  try {
    await recordPromoRedemption({ stripeClient, code, transactionId });
  } catch (error) {
    console.error('[stripe-webhook] Promo code redemption tracking failed:', error.message);
    try {
      await alertFn({
        baseSlug: String(metadata.base_slug || metadata.product_slug || ''),
        upsellSlug: '',
        customerEmail: String(metadata.customer_email || ''),
        provider: 'stripe',
        paymentId: transactionId,
        failedStep: 'promo-code-redemption',
        errorMessage: `Coupon ${code} was used but could not be counted (${error.message}). Deactivate it in Stripe if it has reached its limit.`,
      });
    } catch (alertError) {
      console.error('[stripe-webhook] Promo code alert failed:', alertError.message);
    }
  }
}

async function stripeWebhookHandler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const signature = String(req.headers['stripe-signature'] || '').trim();
  if (!signature) {
    return res.status(400).json({ error: 'Missing Stripe signature.' });
  }

  let stripeClient;
  let event;

  try {
    stripeClient = getStripeClient();
    const rawBody = await readRawBody(req);
    event = stripeClient.webhooks.constructEvent(rawBody, signature, getWebhookSecret());
  } catch (error) {
    console.error('Stripe webhook verification failed:', error.message);
    return res.status(400).json({ error: 'Invalid Stripe webhook.' });
  }

  try {
    if (event.type === 'payment_intent.succeeded') {
      const pi = event.data.object;
      if (pi.invoice) {
        console.log(`[stripe-webhook] Skipping subscription-linked PI ${pi.id} (invoice: ${pi.invoice})`);
        return res.status(200).json({ received: true });
      }
      const piMeta = (pi.metadata && typeof pi.metadata === 'object') ? pi.metadata : {};
      const piSlug = String(piMeta.base_slug || piMeta.product_slug || '').trim();
      if (!piSlug) {
        console.log(`[stripe-webhook] Skipping PI ${pi.id} — no product slug in metadata`);
        return res.status(200).json({ received: true });
      }
      await fulfillPaymentIntentImpl({
        paymentIntent: pi,
        stripeClient,
      });
      await recordPromoRedemptionNonFatal({ stripeClient, metadata: piMeta, transactionId: pi.id });
      await sendGa4PurchaseNonFatal({
        transactionId: pi.id,
        amountCents: pi.amount_received || pi.amount,
        currency: pi.currency,
        metadata: piMeta,
      });
      await pingBetterStackHeartbeat();
    } else if (isInstalmentWebhookEvent(event)) {
      if (event.type === 'checkout.session.completed') {
        const session = event.data.object;
        if (session.metadata?.instalment_schedule_version === '1') {
          try {
            await ensureInstalmentSchedule({ stripeClient, session });
          } catch (error) {
            const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
            await sendFulfillmentAlert({ baseSlug: session.metadata?.base_slug || 'unknown', customerEmail: session.metadata?.customer_email || '', provider: 'stripe', paymentId: subscriptionId || session.id, failedStep: 'instalment_schedule', errorMessage: error.message });
            throw error;
          }
        }
        await fulfillInstalmentCheckoutImpl({ session, stripeClient });
        await recordPromoRedemptionNonFatal({
          stripeClient,
          metadata: session.metadata || {},
          transactionId: session.id,
        });
        await sendGa4PurchaseNonFatal({
          transactionId: session.id,
          amountCents: session.amount_total,
          currency: session.currency,
          metadata: session.metadata || {},
        });
        await pingBetterStackHeartbeat();
      }
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error('Stripe webhook fulfillment failed:', error.message);
    return res.status(500).json({ error: 'Webhook fulfillment failed.' });
  }
}

function isInstalmentWebhookEvent(event) {
  const eventType = String(event && event.type ? event.type : '').trim();

  if (!INSTALMENT_WEBHOOK_EVENTS.has(eventType)) {
    return false;
  }

  const eventObject = event?.data?.object || {};
  const metadata =
    eventType === 'checkout.session.completed'
      ? eventObject.metadata
      : eventObject.subscription_details?.metadata;

  return String(metadata?.payment_mode || '').trim() === 'instalments';
}

stripeWebhookHandler.readRawBody = readRawBody;
stripeWebhookHandler.__setStripeFactory = (value) => {
  stripeFactory = value;
};
stripeWebhookHandler.__setFulfillPaymentIntent = (value) => {
  fulfillPaymentIntentImpl = value;
};
stripeWebhookHandler.__setFulfillInstalmentCheckout = (value) => {
  fulfillInstalmentCheckoutImpl = value;
};
stripeWebhookHandler.__setSendGa4Purchase = (value) => {
  sendGa4PurchaseImpl = value;
};
stripeWebhookHandler.__setAlertFn = (value) => {
  alertFn = value;
};
stripeWebhookHandler.__isInstalmentWebhookEvent = isInstalmentWebhookEvent;
stripeWebhookHandler.__resetForTests = () => {
  stripeFactory = (secretKey) => Stripe(secretKey);
  fulfillPaymentIntentImpl = fulfillPaymentIntent;
  fulfillInstalmentCheckoutImpl = fulfillPaymentIntent.fulfillInstalmentCheckout;
  sendGa4PurchaseImpl = sendGa4Purchase;
  alertFn = sendFulfillmentAlert;
};

module.exports = stripeWebhookHandler;
