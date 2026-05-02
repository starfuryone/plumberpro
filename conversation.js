// services/conversation.js — Top-level orchestration. Webhook calls handleIncoming().
const ai = require('./ai');
const flows = require('./flows');
const { priceTableString } = require('./booking');
const {
  findOrCreateCustomer,
  updateCustomerName,
  getOrCreateConversation,
  saveConversation,
} = require('../db');

// Quick angry-customer / escalation check.
function shouldEscalate(message) {
  const m = message.toLowerCase();
  return /\b(speak to (a )?human|real person|manager|complaint|sue|terrible|awful|wtf|f\*+ck)\b/.test(m);
}

async function routeIntent(intent, message, conv, customer) {
  switch (intent) {
    case 'emergency':
      return flows.startEmergencyFlow(conv);
    case 'quote_request':
      return flows.handleQuote(message, conv);
    case 'booking_request':
      return flows.startBookingFlow(conv);
    case 'continue_flow':
      return flows.continueFlow(message, conv, customer);
    default: {
      // General — let the AI handle it but bias toward booking.
      const priceTable = await priceTableString();
      return ai.smartReply({
        message,
        history: conv.context_json?.history || [],
        priceTable,
      });
    }
  }
}

async function handleIncoming({ phone, text, name }) {
  const customer = await findOrCreateCustomer(phone, name);
  if (name && !customer.name) {
    await updateCustomerName(customer.id, name);
    customer.name = name;
  }

  const conv = await getOrCreateConversation(customer.id);

  // Reopen a closed-by-state conversation when we get a fresh message.
  if (conv.state === 'closed') {
    conv.state = 'idle';
    conv.context_json = {};
  }

  flows.appendHistory(conv, 'user', text);

  // Escalation short-circuit.
  if (shouldEscalate(text)) {
    flows.setState(conv, 'closed');
    flows.appendHistory(conv, 'assistant', 'escalated');
    await saveConversation(conv);
    const phoneOut = process.env.ESCALATION_PHONE || '';
    return phoneOut
      ? `Got it — connecting you with a human now. They'll call you at ${phone}. You can also reach us at ${phoneOut}.`
      : "Got it — connecting you with a human now. Someone will reach out shortly.";
  }

  // Intent: if we're mid-flow, keep going. Otherwise classify.
  let intent;
  if (conv.state && conv.state !== 'idle') {
    intent = 'continue_flow';
  } else {
    intent = await ai.classifyIntent(text);
  }

  let reply;
  try {
    reply = await routeIntent(intent, text, conv, customer);
  } catch (err) {
    console.error('[conversation.handleIncoming] routing failed', err);
    reply = "Something went wrong on our end. Can I take your address and we'll call you back?";
  }

  flows.appendHistory(conv, 'assistant', reply);
  await saveConversation(conv);

  return reply;
}

module.exports = { handleIncoming };
