// routes/webhook.js — Meta WhatsApp Cloud API webhook handlers.
const express = require('express');
const router = express.Router();

const { parseIncoming, sendMetaMessage } = require('../services/whatsapp');
const { handleIncoming } = require('../services/conversation');

const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN;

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
  res.sendStatus(200);

  const incoming = parseIncoming(req.body);
  if (!incoming) return;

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
