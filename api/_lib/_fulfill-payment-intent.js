const fs = require('fs');
const path = require('path');
const { Resend } = require('resend');
const sendEmail = require('./_send-email.js');
const emailDelivery = require('./_email-delivery-store.js');
const { syncPurchaseTag } = require('./_kit.js');
const { shareProductAccess } = require('./_google-drive.js');
const { SERVER_CATALOG } = require('./catalog.server.js');
const {
  ESSAY_UPLOAD_INSTRUCTIONS,
  buildEssayUploadToken,
  buildEssayUploadUrl,
} = require('./_essay-upload.js');
const sendFulfillmentAlert = require('./_fulfillment-alerts.js');
const logPurchaseEvent = require('./_purchase-log.js');
const sendFulfillmentEmail = require('./_send-fulfillment-email.js');

let resendFactory = (apiKey) => new Resend(apiKey);
let alertFn = sendFulfillmentAlert;

async function safeAlert(args) {
  try {
    await alertFn(args);
  } catch (err) {
    console.error('[fulfill-payment-intent] Alert send failed:', err.message);
  }
}

function orderItems(metadata) {
  return [
    { slug: String(metadata.base_slug || metadata.product_slug || '').trim(), quantity: 1 },
    { slug: String(metadata.upsell_slug || '').trim(), quantity: Math.max(1, Math.floor(Number(metadata.upsell_quantity) || 1)) },
    { slug: String(metadata.upsell_slug_2 || '').trim(), quantity: 1 },
  ].filter(item => item.slug);
}

function productLabel(baseSlug, upsellSlug, upsellSlug2 = '', upsellQuantity = 1) {
  return orderItems({ base_slug: baseSlug, upsell_slug: upsellSlug, upsell_slug_2: upsellSlug2, upsell_quantity: upsellQuantity })
    .map(({ slug, quantity }) => `${SERVER_CATALOG[slug]?.name || slug}${quantity > 1 ? ` × ${quantity}` : ''}`).join(' + ');
}

function esc(v) {
  return String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildConfirmationHtml(firstName, productLine) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 16px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;overflow:hidden;">
        <tr><td style="background:#0a0f1e;padding:28px 32px;">
          <p style="margin:0;color:#3b82f6;font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">ROHAN'S GAMSAT</p>
        </td></tr>
        <tr><td style="padding:36px 32px 28px;">
          <h1 style="margin:0 0 16px;font-size:22px;font-weight:700;color:#0a0f1e;line-height:1.3;">Payment confirmed.</h1>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">Hi ${esc(firstName)},</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">We've received your payment for <strong>${esc(productLine)}</strong>. Your content will be sent to this email address within 24 hours.</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">If you have any questions in the meantime, reply to this email or contact us at <a href="mailto:hello@rohanstutoring.com" style="color:#3b82f6;text-decoration:none;">hello@rohanstutoring.com</a>.</p>
          <p style="margin:0;font-size:15px;color:#374151;line-height:1.6;">Rohan's GAMSAT</p>
        </td></tr>
        <tr><td style="background:#f9fafb;padding:20px 32px;border-top:1px solid #e5e7eb;">
          <p style="margin:0;font-size:12px;color:#9ca3af;line-height:1.5;">This is an automated confirmation from Rohan's GAMSAT. You're receiving this because you made a purchase at rohanstutoring.com.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function buildCourseWelcomeHtml(firstName, startLine) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 16px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;overflow:hidden;">
        <tr><td style="background:#0a0f1e;padding:28px 32px;">
          <p style="margin:0;color:#3b82f6;font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">ROHAN'S GAMSAT</p>
        </td></tr>
        <tr><td style="padding:36px 32px 28px;">
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">Hey ${esc(firstName)},</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">Good to see your enrolment come through. I'm excited to have you in the cohort.</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">You should have just received a separate email with your link to access Rohan's GAMSAT Blueprint library via Google Drive. If you haven't seen it yet, just reply to this email and let me know.</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">${startLine} I'll be in touch with more details before then.</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">Talk soon,</p>
          <p style="margin:0;font-size:15px;color:#374151;line-height:1.6;">Rohan</p>
        </td></tr>
        <tr><td style="background:#f9fafb;padding:20px 32px;border-top:1px solid #e5e7eb;">
          <p style="margin:0;font-size:12px;color:#9ca3af;line-height:1.5;">This is an automated confirmation from Rohan's GAMSAT. You're receiving this because you made a purchase at rohanstutoring.com.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

const ESSAY_COLLECTION_PDF_PATH = path.join(__dirname, 'assets', 'expert-essay-collection.pdf');
const ESSAY_COLLECTION_PDF_FILENAME = 'The Expert Essay Collection.pdf';

let essayCollectionPdfCache = null;

// Read once per warm lambda; the file ships via the includeFiles entry in vercel.json.
function loadEssayCollectionPdf() {
  if (!essayCollectionPdfCache) {
    essayCollectionPdfCache = fs.readFileSync(ESSAY_COLLECTION_PDF_PATH).toString('base64');
  }
  return essayCollectionPdfCache;
}

function buildEssayCollectionHtml(firstName) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 16px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;overflow:hidden;">
        <tr><td style="background:#0a0f1e;padding:28px 32px;">
          <p style="margin:0;color:#3b82f6;font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">ROHAN'S GAMSAT</p>
        </td></tr>
        <tr><td style="padding:36px 32px 28px;">
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">Hey ${esc(firstName)},</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">Thanks for grabbing the Expert Essay Collection. The PDF is attached, all 25 essays across Task A and Task B.</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">One thing worth saying: reading these straight through won't do much. Pick an essay, work out what the contention is and how each paragraph earns it, then write your own response to the same theme before you come back to mine.</p>
          <p style="margin:0 0 20px;font-size:15px;color:#374151;line-height:1.6;">If the attachment doesn't come through, just reply and I'll sort it out.</p>
          <p style="margin:0 0 4px;font-size:15px;color:#374151;line-height:1.6;">Rohan</p>
          <p style="margin:0;font-size:15px;color:#374151;line-height:1.6;">Rohan's GAMSAT</p>
        </td></tr>
        <tr><td style="background:#f9fafb;padding:20px 32px;border-top:1px solid #e5e7eb;">
          <p style="margin:0;font-size:12px;color:#9ca3af;line-height:1.5;">This is an automated email from Rohan's GAMSAT. You're receiving this because you purchased a product at rohanstutoring.com.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

async function sendConfirmationEmail({ customerName, customerEmail, baseSlug, upsellSlug, upsellSlug2 = '', upsellQuantity = 1, idempotencyKey }) {
  const firstName = (customerName || '').split(' ')[0] || 'there';
  const productLine = productLabel(baseSlug, upsellSlug, upsellSlug2, upsellQuantity);
  const variant = SERVER_CATALOG[baseSlug] ? SERVER_CATALOG[baseSlug].cohortEmail : null;

  let emailOptions;

  if (baseSlug === 'essay-collection') {
    emailOptions = {
      from: 'hello@rohanstutoring.com',
      to: customerEmail,
      subject: 'Your Expert Essay Collection is attached',
      html: buildEssayCollectionHtml(firstName),
      text: [
        `Hey ${firstName},`,
        '',
        'Thanks for grabbing the Expert Essay Collection. The PDF is attached, all 25 essays across Task A and Task B.',
        '',
        "One thing worth saying: reading these straight through won't do much. Pick an essay, work out what the contention is and how each paragraph earns it, then write your own response to the same theme before you come back to mine.",
        '',
        "If the attachment doesn't come through, just reply and I'll sort it out.",
        '',
        'Rohan',
        "Rohan's GAMSAT",
      ].join('\n'),
    };
  } else if (variant) {
    emailOptions = {
      from: 'hello@rohanstutoring.com',
      to: customerEmail,
      subject: variant.subject,
      html: buildCourseWelcomeHtml(firstName, variant.startLine),
      text: `Hey ${firstName},\n\nGood to see your enrolment come through. I'm excited to have you in the cohort.\n\nYou should have just received a separate email with your link to access Rohan's GAMSAT Blueprint library via Google Drive. If you haven't seen it yet, just reply to this email and let me know.\n\n${variant.startLine} I'll be in touch with more details before then.\n\nTalk soon,\n\nRohan`,
    };
  } else {
    emailOptions = {
      from: 'hello@rohanstutoring.com',
      to: customerEmail,
      subject: `Payment confirmed: ${productLine}`,
      html: buildConfirmationHtml(firstName, productLine),
      text: `Hi ${firstName},\n\nWe've received your payment for ${productLine}. Your content will be sent to this email address within 24 hours.\n\nIf you have any questions, contact us at hello@rohanstutoring.com.\n\nRohan's GAMSAT`,
    };
  }

  const items = orderItems({ base_slug: baseSlug, upsell_slug: upsellSlug, upsell_slug_2: upsellSlug2, upsell_quantity: upsellQuantity });
  if (items.length > 1) {
    const extra = `Your order: ${productLine}.`;
    emailOptions.text += `\n\n${extra}`;
    emailOptions.html = emailOptions.html.replace('</body>', `<p>${esc(extra)}</p></body>`);
  }
  if (items.some(item => item.slug === 'essay-pack-10' || item.slug === 'essay-marking')) {
    const instructions = 'To submit your essays, email essays@rohanstutoring.com with your payment reference.';
    emailOptions.text += `\n\n${instructions}`;
    emailOptions.html = emailOptions.html.replace('</body>', `<p>${esc(instructions)}</p></body>`);
  }
  if (baseSlug === 'essay-collection') {
    emailOptions.attachments = [
      { filename: ESSAY_COLLECTION_PDF_FILENAME, content: loadEssayCollectionPdf() },
    ];
  }

  const result = await sendEmail({ resendFactory, options: emailOptions, idempotencyKey });

  console.log(`[fulfill-payment-intent] Confirmation email sent to ${customerEmail} for ${productLine}`);
  return result;
}

function getFulfillmentPlan(productSlug, upsellSlug, upsellSlug2 = '') {
  const items = orderItems({ base_slug: productSlug, upsell_slug: upsellSlug, upsell_slug_2: upsellSlug2 });
  const entries = items.map(item => SERVER_CATALOG[item.slug]);
  if (!entries.length || entries.some(entry => !entry)) return null;
  const plan = {
    productSlug: entries[0].fulfillmentSlug || items[0].slug,
    deliveryType: entries.map(entry => entry.deliveryType).join('+'),
    fulfillmentLabel: entries.map(entry => entry.fulfillmentLabel).join(' + '),
  };
  if (entries[1]) plan.upsellSlug = entries[1].fulfillmentSlug || items[1].slug;
  if (entries[2]) plan.upsellSlug2 = entries[2].fulfillmentSlug || items[2].slug;
  return plan;
}

function needsStarterPackAutomation(metadata, baseSlug) {
  if (String(baseSlug || '').trim() !== 'starter-pack') return false;

  return (
    metadata.drive_share_status !== 'shared' &&
    metadata.drive_share_status !== 'already_shared'
  ) || metadata.kit_purchase_tag_status !== 'tagged';
}

function productRequiresDriveAccess(baseSlug) {
  const entry = SERVER_CATALOG[String(baseSlug || '').trim()];
  return Boolean(entry && entry.driveFolderSlug);
}

function productUsesBlueprintDrive(baseSlug) {
  const entry = SERVER_CATALOG[String(baseSlug || '').trim()];
  return Boolean(entry && entry.driveFolderSlug === 'blueprint');
}

function hasCompletedDriveShare(metadata) {
  return (
    metadata.drive_share_status === 'shared' ||
    metadata.drive_share_status === 'already_shared'
  );
}

function needsDriveAutomation(metadata, baseSlug) {
  return productRequiresDriveAccess(baseSlug) && !hasCompletedDriveShare(metadata);
}

function needsAutomationRetry(metadata, baseSlug) {
  return needsDriveAutomation(metadata, baseSlug) || needsStarterPackAutomation(metadata, baseSlug) || ['pending', 'failed'].includes(metadata.confirmation_email_status) || ['pending', 'failed'].includes(metadata.blueprint_access_email_status) || ['pending', 'failed'].includes(metadata.essay_pdf_email_status);
}

function buildFulfillmentMetadata({
  metadata,
  baseSlug,
  upsellSlug,
  plan,
  fulfillmentProductSlugs,
  requestedAt,
  extra = {},
}) {
  return {
    ...metadata,
    product_slug: baseSlug,
    base_slug: baseSlug,
    ...(upsellSlug ? { upsell_slug: upsellSlug } : {}),
    fulfillment_status: 'manual_fulfillment_pending',
    manual_fulfillment_required: 'true',
    fulfillment_requested_at: requestedAt,
    fulfillment_source: 'stripe-webhook',
    fulfillment_delivery_type: plan.deliveryType,
    fulfillment_label: plan.fulfillmentLabel,
    fulfillment_product_slugs: fulfillmentProductSlugs,
    ...extra,
  };
}

async function fulfillPaymentIntent(options) {
  const paymentIntent = options && options.paymentIntent ? options.paymentIntent : null;
  const stripeClient = options && options.stripeClient ? options.stripeClient : null;
  const now = options && typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  const forceAutomation = Boolean(options && options.forceAutomation);

  if (!paymentIntent || !paymentIntent.id) {
    throw new Error('Missing PaymentIntent to fulfill.');
  }

  if (!stripeClient || !stripeClient.paymentIntents || typeof stripeClient.paymentIntents.update !== 'function') {
    throw new Error('Missing Stripe client.');
  }

  const currentPaymentIntent = stripeClient.paymentIntents.retrieve
    ? await stripeClient.paymentIntents.retrieve(paymentIntent.id, { expand: ['charges'] })
    : paymentIntent;

  if (currentPaymentIntent.status !== 'succeeded') {
    throw new Error('Cannot fulfill a PaymentIntent that has not succeeded.');
  }

  let metadata = currentPaymentIntent.metadata && typeof currentPaymentIntent.metadata === 'object'
    ? currentPaymentIntent.metadata
    : {};
  const baseSlug = String(metadata.base_slug || metadata.product_slug || '').trim();
  const upsellSlug = String(metadata.upsell_slug || '').trim();
  const upsellSlug2 = String(metadata.upsell_slug_2 || '').trim();
  const upsellQuantity = Math.max(1, Math.floor(Number(metadata.upsell_quantity) || 1));
  const essayPdfRequired = baseSlug !== 'essay-collection' && orderItems(metadata).some(item => item.slug === 'essay-collection');

  const finalFulfillmentStatuses = new Set(['fulfilled', 'manual_fulfillment_pending']);
  if (
    finalFulfillmentStatuses.has(metadata.fulfillment_status) &&
    !forceAutomation &&
    !needsAutomationRetry(metadata, baseSlug)
  ) {
    return {
      alreadyFulfilled: true,
      plan: getFulfillmentPlan(baseSlug, upsellSlug, upsellSlug2),
    };
  }

  const plan = getFulfillmentPlan(baseSlug, upsellSlug, upsellSlug2);
  if (!plan) {
    const unknownEmail = String(metadata.customer_email || currentPaymentIntent.receipt_email || '').trim();
    await safeAlert({
      baseSlug: baseSlug || 'unknown',
      upsellSlug,
      customerEmail: unknownEmail,
      provider: 'stripe',
      paymentId: paymentIntent.id,
      failedStep: 'unknown_product',
      errorMessage: `No fulfillment plan for slug: ${baseSlug || 'unknown'}`,
    });
    throw new Error(`Unsupported fulfillment product slug: ${baseSlug || 'unknown'}`);
  }
  if (upsellSlug && upsellQuantity > 1) plan.fulfillmentLabel += ` (${upsellQuantity} × ${upsellSlug})`;

  const fulfillmentProductSlugs = [plan.productSlug, plan.upsellSlug, plan.upsellSlug2].filter(Boolean).join(',');
  const requestedAt = now();
  const needsEssayUpload = !!(SERVER_CATALOG[baseSlug] || {}).requiresEssayUpload;
  const essayUploadToken = needsEssayUpload
    ? buildEssayUploadToken({
        paymentIntentId: paymentIntent.id,
        productSlug: baseSlug,
        upsellSlug,
      })
    : '';
  const essayUploadMetadata = needsEssayUpload
    ? {
        essay_upload_required: 'true',
        essay_upload_url: buildEssayUploadUrl({
          paymentIntentId: paymentIntent.id,
          productSlug: baseSlug,
          upsellSlug,
          uploadToken: essayUploadToken,
          source: 'stripe_webhook',
        }),
        essay_upload_token: essayUploadToken,
        essay_upload_instructions: ESSAY_UPLOAD_INSTRUCTIONS,
      }
    : {};

  let nextMetadata = buildFulfillmentMetadata({
    metadata,
    baseSlug,
    upsellSlug,
    plan,
    fulfillmentProductSlugs,
    requestedAt,
    extra: { ...essayUploadMetadata, confirmation_email_status: metadata.confirmation_email_status || 'pending', ...(productUsesBlueprintDrive(baseSlug) ? { blueprint_access_email_status: metadata.blueprint_access_email_status || 'pending' } : {}), ...(essayPdfRequired ? { essay_pdf_email_status: metadata.essay_pdf_email_status || 'pending' } : {}) },
  });
  metadata = nextMetadata;

  await stripeClient.paymentIntents.update(paymentIntent.id, {
    metadata: nextMetadata,
  });

  async function updateFulfillmentMetadata(extra) {
    const updatedMetadata = buildFulfillmentMetadata({
      metadata,
      baseSlug,
      upsellSlug,
      plan,
      fulfillmentProductSlugs,
      requestedAt,
      extra,
    });
    metadata = updatedMetadata;
    return stripeClient.paymentIntents.update(paymentIntent.id, {
      metadata: updatedMetadata,
    });
  }

  const customerEmail = String(metadata.customer_email || currentPaymentIntent.receipt_email || '').trim();
  const stripeBillingName = String(currentPaymentIntent.charges?.data?.[0]?.billing_details?.name || '').trim();
  const customerName = String(stripeBillingName || metadata.customer_name || '').trim();

  let emailFailure = null;
  const logBase = {
    provider: 'stripe',
    paymentId: paymentIntent.id,
    productSlug: baseSlug,
    upsellSlug,
    customerEmail,
    customerName,
    amountCents: currentPaymentIntent.amount || null,
    currency: currentPaymentIntent.currency || 'aud',
  };

  if (customerEmail) {
    if (productRequiresDriveAccess(baseSlug)) {
      try {
        const driveResult = hasCompletedDriveShare(metadata)
          ? { alreadyShared: true, folderId: metadata.drive_share_folder_id, folderEnvName: metadata.drive_share_folder_env, permissionId: metadata.drive_share_permission_id }
          : await shareProductAccess({ baseSlug, email: customerEmail });

      if (driveResult && !driveResult.skipped) {
        console.log(
          `[fulfill-payment-intent] Google Drive access ${driveResult.alreadyShared ? 'already existed' : 'shared'} for ${customerEmail} (${baseSlug})`
        );

        await updateFulfillmentMetadata({
          drive_share_status: driveResult.alreadyShared ? 'already_shared' : 'shared',
          drive_share_folder_id: driveResult.folderId || '',
          drive_share_folder_env: driveResult.folderEnvName || '',
          drive_share_permission_id: driveResult.permissionId || '',
          ...essayUploadMetadata,
        });

        await logPurchaseEvent({ ...logBase, eventType: 'drive_share.success', outcome: 'success' });

        if (productUsesBlueprintDrive(baseSlug) && metadata.blueprint_access_email_status !== 'sent') {
          const driveFolderUrl = String(process.env.BLUEPRINT_DRIVE_URL || '').trim();
          const firstName = (customerName || '').split(' ')[0] || 'there';
          try {
            const emailResult = await emailDelivery.run({ provider: 'stripe', paymentId: paymentIntent.id, purpose: 'blueprint-access', send: idempotencyKey => sendFulfillmentEmail({ firstName, customerEmail, driveFolderUrl, idempotencyKey }) });
            if (emailResult.skipped) {
              await updateFulfillmentMetadata({
                blueprint_access_email_status: 'skipped',
                ...essayUploadMetadata,
              });
            } else {
              await updateFulfillmentMetadata({
                blueprint_access_email_status: 'sent',
                blueprint_access_email_sent_at: now(),
                blueprint_access_email_message_id: emailResult.messageId,
                ...essayUploadMetadata,
              });
            }
            await logPurchaseEvent({ ...logBase, eventType: 'blueprint_access_email.sent', outcome: (emailResult.skipped || emailResult.alreadySent) ? 'skipped' : 'success' });
            console.log(`[fulfill-payment-intent] Blueprint access email ${emailResult.skipped ? 'skipped' : 'sent'} for ${customerEmail}`);
          } catch (emailErr) {
            emailFailure = emailErr;
            console.error('[fulfill-payment-intent] Blueprint access email failed:', emailErr.message);
            try {
              await updateFulfillmentMetadata({
                blueprint_access_email_status: 'failed',
                blueprint_access_email_error: String(emailErr.message || emailErr).slice(0, 480),
                ...essayUploadMetadata,
              });
            } catch (metadataErr) {
              console.error('[fulfill-payment-intent] Could not record Blueprint email failure metadata:', metadataErr.message);
            }
            await logPurchaseEvent({ ...logBase, eventType: 'blueprint_access_email.failed', outcome: 'failure', errorMessage: emailErr.message });
            await safeAlert({
              baseSlug,
              upsellSlug,
              customerEmail,
              provider: 'stripe',
              paymentId: paymentIntent.id,
              failedStep: 'blueprint_access_email',
              errorMessage: emailErr.message,
            });
          }
        }
      } else if (driveResult && driveResult.reason === 'missing_folder_mapping') {
        console.warn(`[fulfill-payment-intent] No Google Drive folder configured for ${baseSlug} (${driveResult.folderEnvName})`);
        await updateFulfillmentMetadata({
          drive_share_status: 'missing_folder_mapping',
          drive_share_folder_env: driveResult.folderEnvName || '',
          drive_share_error: `Missing ${driveResult.folderEnvName || 'Google Drive folder'} environment variable`,
          drive_share_failed_at: requestedAt,
          ...essayUploadMetadata,
        });
        await logPurchaseEvent({ ...logBase, eventType: 'drive_share.success', outcome: 'skipped', meta: { reason: driveResult.reason } });
        await safeAlert({
          baseSlug,
          upsellSlug,
          customerEmail,
          provider: 'stripe',
          paymentId: paymentIntent.id,
          failedStep: 'drive',
          errorMessage: `Missing ${driveResult.folderEnvName || 'Google Drive folder'} environment variable`,
        });
      }
    } catch (driveErr) {
      console.error('[fulfill-payment-intent] Google Drive sharing failed:', driveErr.message);
      try {
        await updateFulfillmentMetadata({
          drive_share_status: 'failed',
          drive_share_error: String(driveErr.message || driveErr).slice(0, 480),
          drive_share_failed_at: requestedAt,
          ...essayUploadMetadata,
        });
      } catch (metadataErr) {
        console.error('[fulfill-payment-intent] Could not record Drive failure metadata:', metadataErr.message);
      }
      await logPurchaseEvent({ ...logBase, eventType: 'drive_share.failed', outcome: 'failure', errorMessage: driveErr.message });
      await safeAlert({
        baseSlug,
        upsellSlug,
        customerEmail,
        provider: 'stripe',
        paymentId: paymentIntent.id,
        failedStep: 'drive',
        errorMessage: driveErr.message,
      });
    }
    }

    try {
      if (metadata.confirmation_email_status !== 'sent') {
        const emailResult = await emailDelivery.run({ provider: 'stripe', paymentId: paymentIntent.id, purpose: 'confirmation', send: idempotencyKey => sendConfirmationEmail({ customerName, customerEmail, baseSlug, upsellSlug, upsellSlug2, upsellQuantity, idempotencyKey }) });
        await updateFulfillmentMetadata({ confirmation_email_status: 'sent', confirmation_email_message_id: emailResult.messageId });
        await logPurchaseEvent({ ...logBase, eventType: 'email.sent', outcome: emailResult.alreadySent ? 'skipped' : 'success', meta: { messageId: emailResult.messageId, ...(emailResult.alreadySent ? { reason: 'already_sent' } : {}) } });
      }
    } catch (emailErr) {
      emailFailure = emailErr;
      console.error('[fulfill-payment-intent] Confirmation email failed:', emailErr.message);
      await updateFulfillmentMetadata({ confirmation_email_status: 'failed', confirmation_email_error: String(emailErr.message).slice(0, 480) });
      await logPurchaseEvent({ ...logBase, eventType: 'email.failed', outcome: 'failure', errorMessage: emailErr.message });
      await safeAlert({
        baseSlug,
        upsellSlug,
        customerEmail,
        provider: 'stripe',
        paymentId: paymentIntent.id,
        failedStep: 'email',
        errorMessage: emailErr.message,
      });
    }

    if (essayPdfRequired && metadata.essay_pdf_email_status !== 'sent') {
      try {
        const result = await emailDelivery.run({ provider: 'stripe', paymentId: paymentIntent.id, purpose: 'essay-pdf', send: idempotencyKey => sendConfirmationEmail({ customerName, customerEmail, baseSlug: 'essay-collection', idempotencyKey }) });
        await updateFulfillmentMetadata({ essay_pdf_email_status: 'sent', essay_pdf_email_message_id: result.messageId });
        await logPurchaseEvent({ ...logBase, eventType: 'essay_pdf_email.sent', outcome: result.alreadySent ? 'skipped' : 'success', meta: { messageId: result.messageId, ...(result.alreadySent ? { reason: 'already_sent' } : {}) } });
      } catch (error) {
        emailFailure = error;
        await updateFulfillmentMetadata({ essay_pdf_email_status: 'failed', essay_pdf_email_error: String(error.message).slice(0, 480) });
        await logPurchaseEvent({ ...logBase, eventType: 'essay_pdf_email.failed', outcome: 'failure', errorMessage: error.message });
        await safeAlert({ baseSlug, upsellSlug, customerEmail, provider: 'stripe', paymentId: paymentIntent.id, failedStep: 'essay_pdf_email', errorMessage: error.message });
      }
    }

    try {
      const kitResult = await syncPurchaseTag({
        baseSlug,
        email: customerEmail,
        customerName,
      });

      if (kitResult && !kitResult.skipped) {
        console.log(`[fulfill-payment-intent] Kit purchase tag synced for ${customerEmail}`);
        await updateFulfillmentMetadata({
          kit_purchase_tag_status: 'tagged',
          kit_purchase_tagged_at: requestedAt,
          ...essayUploadMetadata,
        });
        await logPurchaseEvent({ ...logBase, eventType: 'kit_tag.success', outcome: 'success' });
      } else if (kitResult && kitResult.skipped) {
        await logPurchaseEvent({ ...logBase, eventType: 'kit_tag.success', outcome: 'skipped' });
      }
    } catch (kitErr) {
      console.error('[fulfill-payment-intent] Kit purchase sync failed:', kitErr.message);
      await logPurchaseEvent({ ...logBase, eventType: 'kit_tag.failed', outcome: 'failure', errorMessage: kitErr.message });
      await safeAlert({
        baseSlug,
        upsellSlug,
        customerEmail,
        provider: 'stripe',
        paymentId: paymentIntent.id,
        failedStep: 'kit',
        errorMessage: kitErr.message,
      });
    }
  } else {
    console.warn('[fulfill-payment-intent] No customer email found — skipping confirmation email');
  }

  if (emailFailure) throw emailFailure;
  await logPurchaseEvent({ ...logBase, eventType: 'stripe.fulfilled', outcome: 'success' });

  return {
    alreadyFulfilled: false,
    plan,
  };
}

async function fulfillInstalmentCheckout({ session, stripeClient }) {
  const metadata = (session && session.metadata) || {};
  const baseSlug = String(metadata.base_slug || metadata.product_slug || '').trim();
  const upsellSlug = String(metadata.upsell_slug || '').trim();
  const upsellSlug2 = String(metadata.upsell_slug_2 || '').trim();
  const upsellQuantity = Math.max(1, Math.floor(Number(metadata.upsell_quantity) || 1));
  const customerDetails = (session && session.customer_details) || {};
  const customerEmail = String(metadata.customer_email || session.customer_email || customerDetails.email || '').trim();
  const customerName = String(metadata.customer_name || customerDetails.name || '').trim();

  if (!customerEmail) {
    throw new Error('Missing instalment checkout customer email');
  }

  const instalmentSessionId = (session && session.id) || '';
  let emailFailure = null;

  const plan = getFulfillmentPlan(baseSlug, upsellSlug, upsellSlug2);
  if (!plan) {
    await safeAlert({
      baseSlug: baseSlug || 'unknown',
      upsellSlug,
      customerEmail,
      provider: 'stripe',
      paymentId: instalmentSessionId,
      failedStep: 'unknown_product',
      errorMessage: `No fulfillment plan for slug: ${baseSlug || 'unknown'}`,
    });
    throw new Error(`Unsupported fulfillment product slug: ${baseSlug || 'unknown'}`);
  }
  if (upsellSlug && upsellQuantity > 1) plan.fulfillmentLabel += ` (${upsellQuantity} × ${upsellSlug})`;

  if (stripeClient) {
    const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
    if (!subscriptionId || !stripeClient.subscriptions?.update) throw new Error('Cannot record instalment fulfilment on subscription');
    await stripeClient.subscriptions.update(subscriptionId, { metadata: {
      fulfillment_status: 'manual_fulfillment_pending',
      fulfillment_product_slugs: [plan.productSlug, plan.upsellSlug, plan.upsellSlug2].filter(Boolean).join(','),
      fulfillment_label: plan.fulfillmentLabel,
      upsell_quantity: String(upsellQuantity),
      ...(upsellSlug2 ? { upsell_slug_2: upsellSlug2 } : {}),
    } });
  }

  if (productRequiresDriveAccess(baseSlug)) {
    try {
      const driveResult = await shareProductAccess({ baseSlug, email: customerEmail });
      if (driveResult && !driveResult.skipped) {
        console.log(
          `[fulfill-instalment-checkout] Google Drive access ${driveResult.alreadyShared ? 'already existed' : 'shared'} for ${customerEmail} (${baseSlug})`
        );

        if (productUsesBlueprintDrive(baseSlug)) {
          const driveFolderUrl = String(process.env.BLUEPRINT_DRIVE_URL || '').trim();
          const firstName = (customerName || '').split(' ')[0] || 'there';
          try {
            const emailResult = await emailDelivery.run({ provider: 'stripe', paymentId: instalmentSessionId, purpose: 'blueprint-access', send: idempotencyKey => sendFulfillmentEmail({ firstName, customerEmail, driveFolderUrl, idempotencyKey }) });
            console.log(`[fulfill-instalment-checkout] Blueprint access email ${emailResult.skipped ? 'skipped' : 'sent'} for ${customerEmail}`);
          } catch (emailErr) {
            emailFailure = emailErr;
            console.error('[fulfill-instalment-checkout] Blueprint access email failed:', emailErr.message);
            await safeAlert({
              baseSlug,
              upsellSlug,
              customerEmail,
              provider: 'stripe',
              paymentId: instalmentSessionId,
              failedStep: 'blueprint_access_email',
              errorMessage: emailErr.message,
            });
          }
        }
      } else if (driveResult?.skipped) {
        emailFailure = new Error(`Missing ${driveResult.folderEnvName || 'Google Drive folder'} configuration`);
        await safeAlert({ baseSlug, upsellSlug, customerEmail, provider: 'stripe', paymentId: instalmentSessionId, failedStep: 'drive', errorMessage: emailFailure.message });
      }
    } catch (driveErr) {
      emailFailure = driveErr;
      console.error('[fulfill-instalment-checkout] Google Drive sharing failed:', driveErr.message);
      await safeAlert({
        baseSlug,
        upsellSlug,
        customerEmail,
        provider: 'stripe',
        paymentId: instalmentSessionId,
        failedStep: 'drive',
        errorMessage: driveErr.message,
      });
    }
  }

  try {
    await emailDelivery.run({ provider: 'stripe', paymentId: instalmentSessionId, purpose: 'confirmation', send: idempotencyKey => sendConfirmationEmail({ customerName, customerEmail, baseSlug, upsellSlug, upsellSlug2, upsellQuantity, idempotencyKey }) });
  } catch (emailErr) {
    emailFailure = emailErr;
    console.error('[fulfill-instalment-checkout] Confirmation email failed:', emailErr.message);
    await safeAlert({
      baseSlug,
      upsellSlug,
      customerEmail,
      provider: 'stripe',
      paymentId: instalmentSessionId,
      failedStep: 'email',
      errorMessage: emailErr.message,
    });
  }

  if (baseSlug !== 'essay-collection' && [upsellSlug, upsellSlug2].includes('essay-collection')) {
    try {
      await emailDelivery.run({ provider: 'stripe', paymentId: instalmentSessionId, purpose: 'essay-pdf', send: idempotencyKey => sendConfirmationEmail({ customerName, customerEmail, baseSlug: 'essay-collection', idempotencyKey }) });
    } catch (error) {
      emailFailure = error;
      await safeAlert({ baseSlug, upsellSlug, customerEmail, provider: 'stripe', paymentId: instalmentSessionId, failedStep: 'essay_pdf_email', errorMessage: error.message });
    }
  }

  try {
    const kitResult = await syncPurchaseTag({
      baseSlug,
      email: customerEmail,
      customerName,
    });

    if (kitResult && !kitResult.skipped) {
      console.log(`[fulfill-instalment-checkout] Kit purchase tag synced for ${customerEmail}`);
    }
  } catch (kitErr) {
    console.error('[fulfill-instalment-checkout] Kit purchase sync failed:', kitErr.message);
    await safeAlert({
      baseSlug,
      upsellSlug,
      customerEmail,
      provider: 'stripe',
      paymentId: instalmentSessionId,
      failedStep: 'kit',
      errorMessage: kitErr.message,
    });
  }

  if (emailFailure && stripeClient) throw emailFailure;
  return { plan };
}

fulfillPaymentIntent.getFulfillmentPlan = getFulfillmentPlan;
fulfillPaymentIntent.needsStarterPackAutomation = needsStarterPackAutomation;
fulfillPaymentIntent.productRequiresDriveAccess = productRequiresDriveAccess;
fulfillPaymentIntent.needsDriveAutomation = needsDriveAutomation;
fulfillPaymentIntent.buildEssayUploadToken = buildEssayUploadToken;
fulfillPaymentIntent.buildEssayUploadUrl = buildEssayUploadUrl;
fulfillPaymentIntent.sendConfirmationEmail = sendConfirmationEmail;
fulfillPaymentIntent.fulfillPaymentIntent = fulfillPaymentIntent;
fulfillPaymentIntent.__setResendFactory = (factory) => { resendFactory = factory; };
fulfillPaymentIntent.__setAlertFn = (fn) => { alertFn = fn; };
fulfillPaymentIntent.__resetForTests = () => {
  resendFactory = (apiKey) => new Resend(apiKey);
  alertFn = sendFulfillmentAlert;
};
fulfillPaymentIntent.fulfillInstalmentCheckout = fulfillInstalmentCheckout;

module.exports = fulfillPaymentIntent;
