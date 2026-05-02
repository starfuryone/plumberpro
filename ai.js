// services/ai.js — Wrapper around the Anthropic Claude API.
const Anthropic = require('@anthropic-ai/sdk').default;
const {
  SYSTEM_PROMPT,
  INTENT_CLASSIFIER_PROMPT,
  EXTRACTION_PROMPT,
  SMART_REPLY_PROMPT,
} = require('../config/prompts');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';

const VALID_INTENTS = ['emergency', 'quote_request', 'booking_request', 'general'];

// Cheap keyword pre-check so we don't burn an API call on obvious cases.
function quickIntent(message) {
  const m = message.toLowerCase();
  const emergencyHits = ['burst', 'flood', 'flooding', 'sewage', 'leaking everywhere', 'no water', 'gas smell', 'emergency', 'asap', 'urgent'];
  if (emergencyHits.some((w) => m.includes(w))) return 'emergency';
  if (/\b(price|cost|how much|quote|estimate)\b/.test(m)) return 'quote_request';
  if (/\b(book|schedule|appointment|tomorrow|today|come over|visit)\b/.test(m)) return 'booking_request';
  return null;
}

async function classifyIntent(message) {
  const fast = quickIntent(message);
  if (fast) return fast;

  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 16,
      messages: [
        { role: 'user', content: INTENT_CLASSIFIER_PROMPT.replace('{{message}}', message) },
      ],
    });
    const text = (res.content?.[0]?.text || '').trim().toLowerCase();
    return VALID_INTENTS.includes(text) ? text : 'general';
  } catch (err) {
    console.error('[ai.classifyIntent] error', err.message);
    return 'general';
  }
}

async function extract(message) {
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 200,
      messages: [
        { role: 'user', content: EXTRACTION_PROMPT.replace('{{message}}', message) },
      ],
    });
    const text = (res.content?.[0]?.text || '').trim();
    // Strip code fences if the model added any.
    const cleaned = text.replace(/```json|```/g, '').trim();
    return JSON.parse(cleaned);
  } catch (err) {
    console.error('[ai.extract] error', err.message);
    return { job_type: null, urgency: null, location: null, name: null };
  }
}

async function smartReply({ message, history = [], priceTable = '' }) {
  try {
    const historyStr = history
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'Customer' : 'Dispatcher'}: ${m.content}`)
      .join('\n');

    const userPrompt = SMART_REPLY_PROMPT
      .replace('{{history}}', historyStr || '(no prior messages)')
      .replace('{{message}}', message)
      .replace('{{priceTable}}', priceTable);

    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 150,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPrompt }],
    });
    return (res.content?.[0]?.text || '').trim();
  } catch (err) {
    console.error('[ai.smartReply] error', err.message);
    return "Sorry, we're having trouble right now. Can I take your address and someone will reach out?";
  }
}

module.exports = { classifyIntent, extract, smartReply };
