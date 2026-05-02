// services/whatsapp.js — Send / parse messages via Meta Cloud API.
const axios = require('axios');

const API_VERSION = process.env.META_API_VERSION || 'v19.0';
const PHONE_NUMBER_ID = process.env.META_PHONE_NUMBER_ID;
const ACCESS_TOKEN = process.env.META_ACCESS_TOKEN;

function endpoint() {
  return `https://graph.facebook.com/${API_VERSION}/${PHONE_NUMBER_ID}/messages`;
}

async function sendMetaMessage(toPhone, text) {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) {
    console.warn('[whatsapp] missing META_PHONE_NUMBER_ID / META_ACCESS_TOKEN — skipping send');
    console.log(`[whatsapp:DRY_RUN] -> ${toPhone}: ${text}`);
    return { dry_run: true };
  }
  try {
    const { data } = await axios.post(
      endpoint(),
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toPhone,
        type: 'text',
        text: { preview_url: false, body: text },
      },
      {
        headers: {
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        timeout: 10_000,
      },
    );
    return data;
  } catch (err) {
    const detail = err.response?.data || err.message;
    console.error('[whatsapp.send] error', JSON.stringify(detail));
    throw err;
  }
}

// Webhook payload -> { phone, text, name, messageId } or null if not a text msg.
function parseIncoming(body) {
  try {
    const change = body?.entry?.[0]?.changes?.[0]?.value;
    const msg = change?.messages?.[0];
    if (!msg) return null;
    if (msg.type !== 'text') {
      // For now we politely ignore audio/image/etc; could be extended.
      return {
        phone: msg.from,
        text: '[non-text message]',
        name: change?.contacts?.[0]?.profile?.name || null,
        messageId: msg.id,
        nonText: true,
      };
    }
    return {
      phone: msg.from,
      text: msg.text?.body || '',
      name: change?.contacts?.[0]?.profile?.name || null,
      messageId: msg.id,
      nonText: false,
    };
  } catch (e) {
    console.error('[whatsapp.parseIncoming] malformed body', e.message);
    return null;
  }
}

module.exports = { sendMetaMessage, parseIncoming };
