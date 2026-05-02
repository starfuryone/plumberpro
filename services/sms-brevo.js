// services/sms-brevo.js — Send / parse SMS via Brevo (formerly Sendinblue).
//
// Outbound: POST https://api.brevo.com/v3/transactionalSMS/sms
// Inbound:  Brevo POSTs incoming SMS to a webhook URL configured in their
//           dashboard. Payload field names vary slightly between API versions,
//           so parseIncoming tolerates a few common shapes.
//
// Inbound webhook auth: Brevo doesn't sign inbound-SMS callbacks the way Meta
// does. We require a shared secret supplied via the URL path
// (/webhook/brevo-sms/:secret) or the X-Brevo-Webhook-Secret header. Configure
// the same value as BREVO_INBOUND_SECRET on both ends.

const axios = require('axios');

const API_URL = 'https://api.brevo.com/v3/transactionalSMS/sms';
const API_KEY = process.env.BREVO_API_KEY;
const SENDER = process.env.BREVO_SMS_SENDER; // alpha tag (max 11 chars) OR E.164 number

async function sendBrevoSms(toPhone, text) {
  if (!API_KEY || !SENDER) {
    console.warn('[brevo-sms] missing BREVO_API_KEY / BREVO_SMS_SENDER — skipping send');
    console.log(`[brevo-sms:DRY_RUN] -> ${toPhone}: ${text}`);
    return { dry_run: true };
  }
  // Brevo expects the recipient without the leading "+" for some accounts; the
  // API also accepts E.164 with the "+" so we normalise to E.164.
  const recipient = toPhone.startsWith('+') ? toPhone : `+${toPhone}`;
  try {
    const { data } = await axios.post(
      API_URL,
      {
        sender: SENDER,
        recipient,
        content: text,
        type: 'transactional',
      },
      {
        headers: {
          'api-key': API_KEY,
          'Content-Type': 'application/json',
          accept: 'application/json',
        },
        timeout: 10_000,
      },
    );
    return data;
  } catch (err) {
    const detail = err.response?.data || err.message;
    console.error('[brevo-sms.send] error', JSON.stringify(detail));
    throw err;
  }
}

// Webhook payload -> { phone, text, name, messageId, nonText } or null.
// Brevo's inbound SMS payload uses one of these field shapes depending on
// account/API version; we accept the common variants.
function parseIncoming(body) {
  try {
    if (!body || typeof body !== 'object') return null;

    // Sender phone in E.164
    const fromRaw = body.from || body.msisdn || body.sender || body.phone;
    if (!fromRaw) return null;
    const phone = String(fromRaw).startsWith('+') ? String(fromRaw) : `+${fromRaw}`;

    // Message body
    const text = body.text || body.message || body.content || '';

    // Stable message id (used for idempotency)
    const messageId = body.message_id || body.messageId || body.id ||
      // Fallback: synthesize an id from from+date+text-prefix so retries dedupe
      `brevo:${phone}:${body.date_received || body.received_at || ''}:${(text || '').slice(0, 24)}`;

    return {
      phone,
      text: typeof text === 'string' ? text : String(text || ''),
      name: body.from_name || body.sender_name || null,
      messageId,
      nonText: !text,
    };
  } catch (e) {
    console.error('[brevo-sms.parseIncoming] malformed body', e.message);
    return null;
  }
}

module.exports = { sendBrevoSms, parseIncoming };
