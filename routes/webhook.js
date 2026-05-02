// routes/webhook.js — Channel webhook handlers.
//
// Active channel:    SMS via Brevo  (POST /webhook/brevo-sms)
// Disabled (kept):   WhatsApp via Meta Cloud API
//
// The WhatsApp implementation is intentionally preserved (commented out) so it
// can be re-enabled later without rewriting the integration. Uncomment the
// block below + the WhatsApp service import to bring it back online.

const crypto = require('crypto');
const express = require('express');
const router = express.Router();

const brevo = require('../services/sms-brevo');
const { handleIncoming } = require('../services/conversation');
const { markMessageProcessed } = require('../db');

const BREVO_INBOUND_SECRET = process.env.BREVO_INBOUND_SECRET;

// Brevo doesn't sign inbound SMS callbacks. We require a shared secret that
// Brevo includes in either the URL path (preferred) or a custom header.
function verifyBrevoAuth(req) {
  if (!BREVO_INBOUND_SECRET) {
    console.warn('[webhook] BREVO_INBOUND_SECRET not set — skipping auth (DEV ONLY)');
    return true;
  }
  const fromPath = req.params?.secret;
  const fromHeader = req.get('x-brevo-webhook-secret');
  const supplied = fromPath || fromHeader || '';
  if (!supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(BREVO_INBOUND_SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- Brevo inbound SMS (POST) ---------------------------------------------
// Configure Brevo's inbound-SMS webhook to:
//   https://your-domain.com/webhook/brevo-sms/<BREVO_INBOUND_SECRET>
//
// Always respond 200 quickly. Brevo retries on any non-2xx.
async function handleBrevoSms(req, res) {
  if (!verifyBrevoAuth(req)) {
    console.warn('[webhook] invalid Brevo secret — rejecting');
    return res.sendStatus(401);
  }
  res.sendStatus(200);

  const incoming = brevo.parseIncoming(req.body);
  if (!incoming) return;

  // Idempotency: Brevo retries on any non-2xx or timeout.
  try {
    const isFirst = await markMessageProcessed(incoming.messageId);
    if (!isFirst) {
      console.log(`[webhook] duplicate message ${incoming.messageId} — skipping`);
      return;
    }
  } catch (e) {
    console.error('[webhook] idempotency check failed', e.message);
    // Fall through — better a duplicate reply than a dropped customer message.
  }

  if (incoming.nonText) {
    try {
      await brevo.sendBrevoSms(
        incoming.phone,
        "We currently handle text only. Please describe your plumbing issue in a message.",
      );
    } catch (_) { /* logged in service */ }
    return;
  }

  try {
    const reply = await handleIncoming(incoming);
    if (reply) {
      await brevo.sendBrevoSms(incoming.phone, reply);
    }
  } catch (err) {
    console.error('[webhook.brevo-sms POST] handler error', err);
    try {
      await brevo.sendBrevoSms(
        incoming.phone,
        "Sorry — we had a hiccup. Please send your message again or call us directly.",
      );
    } catch (_) { /* swallow */ }
  }
}

router.post('/brevo-sms/:secret', handleBrevoSms);
router.post('/brevo-sms', handleBrevoSms);

// =========================================================================
// WhatsApp (Meta Cloud API) — DISABLED. Kept for re-enabling later.
// =========================================================================
// const { parseIncoming: parseMeta, sendMetaMessage } = require('../services/whatsapp');
//
// const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN;
// const APP_SECRET = process.env.META_APP_SECRET;
//
// // Constant-time HMAC compare against Meta's x-hub-signature-256 header.
// function verifyMetaSignature(req) {
//   if (!APP_SECRET) {
//     console.warn('[webhook] META_APP_SECRET not set — skipping signature check (DEV ONLY)');
//     return true;
//   }
//   const header = req.get('x-hub-signature-256');
//   if (!header || !header.startsWith('sha256=') || !req.rawBody) return false;
//   const expected = 'sha256=' + crypto
//     .createHmac('sha256', APP_SECRET)
//     .update(req.rawBody)
//     .digest('hex');
//   const a = Buffer.from(header);
//   const b = Buffer.from(expected);
//   return a.length === b.length && crypto.timingSafeEqual(a, b);
// }
//
// router.get('/meta', (req, res) => {
//   const mode = req.query['hub.mode'];
//   const token = req.query['hub.verify_token'];
//   const challenge = req.query['hub.challenge'];
//   if (mode === 'subscribe' && token === VERIFY_TOKEN) {
//     console.log('[webhook] verified');
//     return res.status(200).send(challenge);
//   }
//   console.warn('[webhook] verification FAILED', { mode, token });
//   return res.sendStatus(403);
// });
//
// router.post('/meta', async (req, res) => {
//   if (!verifyMetaSignature(req)) {
//     console.warn('[webhook] invalid signature — rejecting');
//     return res.sendStatus(401);
//   }
//   res.sendStatus(200);
//
//   const incoming = parseMeta(req.body);
//   if (!incoming) return;
//
//   try {
//     const isFirst = await markMessageProcessed(incoming.messageId);
//     if (!isFirst) {
//       console.log(`[webhook] duplicate message ${incoming.messageId} — skipping`);
//       return;
//     }
//   } catch (e) {
//     console.error('[webhook] idempotency check failed', e.message);
//   }
//
//   if (incoming.nonText) {
//     try {
//       await sendMetaMessage(
//         incoming.phone,
//         "We currently handle text only. Please describe your plumbing issue in a message.",
//       );
//     } catch (_) { /* logged in service */ }
//     return;
//   }
//
//   try {
//     const reply = await handleIncoming(incoming);
//     if (reply) {
//       await sendMetaMessage(incoming.phone, reply);
//     }
//   } catch (err) {
//     console.error('[webhook.meta POST] handler error', err);
//     try {
//       await sendMetaMessage(
//         incoming.phone,
//         "Sorry — we had a hiccup. Please send your message again or call us directly.",
//       );
//     } catch (_) { /* swallow */ }
//   }
// });

module.exports = router;
