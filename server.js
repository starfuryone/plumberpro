// server.js — Express entry point.
require('dotenv').config();
const express = require('express');

const webhookRoutes = require('./routes/webhook');
const { handleIncoming } = require('./services/conversation');

const app = express();
// Capture the raw request body so webhook routes can verify HMAC signatures
// (e.g. Meta's x-hub-signature-256 if WhatsApp is re-enabled). Express
// otherwise discards it after parsing JSON.
app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));

// Health check.
app.get('/', (_req, res) => res.json({ ok: true, service: 'plumberpro-assistant' }));
app.get('/health', (_req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// Channel webhook routes (SMS via Brevo; WhatsApp kept commented for later).
app.use('/webhook', webhookRoutes);

// --- Dev-only test endpoint ----------------------------------------------
// POST { phone, text, name? } to simulate an incoming SMS message.
// Useful for local testing without a real Brevo webhook.
if (process.env.NODE_ENV !== 'production') {
  app.post('/dev/simulate', async (req, res) => {
    const { phone, text, name } = req.body || {};
    if (!phone || !text) return res.status(400).json({ error: 'phone and text required' });
    try {
      const reply = await handleIncoming({ phone, text, name });
      return res.json({ reply });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });
}

const PORT = parseInt(process.env.PORT, 10) || 3000;
app.listen(PORT, () => {
  console.log(`[server] listening on :${PORT} (${process.env.NODE_ENV || 'dev'})`);
});

// Graceful shutdown.
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
