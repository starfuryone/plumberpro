// routes/webhook.js — Meta WhatsApp Cloud API webhook handlers.
const crypto = require('crypto');
const express = require('express');
const router = express.Router();

const { parseIncoming, sendMetaMessage } = require('../services/whatsapp');
const { handleIncoming } = require('../services/conversation');
const { markMessageProcessed } = require('../db');

const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN;
const APP_SECRET = process.env.META_APP_SECRET;

// Constant-time HMAC compare against Meta's x-hub-signature-256 header.
// Returns true when signature is valid OR when no APP_SECRET is configured
// (dev mode — logged loudly so it isn't shipped to prod by accident).
function verifyMetaSignature(req) {
  if (!APP_SECRET) {
    console.warn('[webhook] META_APP_SECRET not set — skipping signature check (DEV ONLY)');
    return true;
  }
  const header = req.get('x-hub-signature-256');
  if (!header || !header.startsWith('sha256=') || !req.rawBody) return false;
  const expected = 'sha256=' + crypto
    .createHmac('sha256', APP_SECRET)
    .update(req.rawBody)
    .digest('hex');
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- Meta webhook verification (GET) ---
// When you set up the webhook in Meta's dashboard, Meta sends a GET request
// with hub.mode=subscribe, hub.verify_token, hub.challenge.
router.get('/meta', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('[webhook] verified');
    return res.status(200).send(challenge);
  }
  console.warn('[webhook] verification FAILED', { mode, token });
  return res.sendStatus(403);
});

// --- Incoming messages (POST) ---
// Always respond 200 quickly, then process async — Meta retries on non-2xx.
router.post('/meta', async (req, res) => {
  if (!verifyMetaSignature(req)) {
    console.warn('[webhook] invalid signature — rejecting');
    return res.sendStatus(401);
  }
  res.sendStatus(200);

  const incoming = parseIncoming(req.body);
  if (!incoming) return;

  // Idempotency: Meta retries the same message on any non-2xx or timeout.
  // markMessageProcessed is an atomic INSERT ... ON CONFLICT DO NOTHING; only
  // the first delivery proceeds, all duplicates are silently dropped.
  try {
    const isFirst = await markMessageProcessed(incoming.messageId);
    if (!isFirst) {
      console.log(`[webhook] duplicate message ${incoming.messageId} — skipping`);
      return;
    }
  } catch (e) {
    console.error('[webhook] idempotency check failed', e.message);
    // Fall through and process anyway — better to risk a duplicate reply than
    // drop a real customer message because the dedupe table is unreachable.
  }

  // Skip non-text messages with a stock reply for MVP.
  if (incoming.nonText) {
    try {
      await sendMetaMessage(
        incoming.phone,
        "We currently handle text only. Please describe your plumbing issue in a message.",
      );
    } catch (e) { /* logged in service */ }
    return;
  }

  try {
    const reply = await handleIncoming(incoming);
    if (reply) {
      await sendMetaMessage(incoming.phone, reply);
    }
  } catch (err) {
    console.error('[webhook.meta POST] handler error', err);
    try {
      await sendMetaMessage(
        incoming.phone,
        "Sorry — we had a hiccup. Please send your message again or call us directly.",
      );
    } catch (_) { /* swallow */ }
  }
});

module.exports = router;
