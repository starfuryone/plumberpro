# Plumber WhatsApp AI Assistant

A 24/7 AI dispatcher for plumbing businesses. Replies on WhatsApp instantly, qualifies the job, gives a price range, and books the appointment — built on the Meta WhatsApp Cloud API + Claude.

## Stack

- **Node.js 18+** (Express)
- **Meta WhatsApp Cloud API** (Graph API v19)
- **Anthropic Claude** (`@anthropic-ai/sdk`) — intent classification, extraction, smart replies
- **PostgreSQL** — customers, conversations, jobs, availability, pricing

## Project structure

```
plumber-whatsapp-assistant/
├── server.js                # Express entry
├── package.json
├── .env.example
├── db/
│   ├── schema.sql           # Tables + seed pricing
│   ├── index.js             # Pool + repository helpers
│   └── init.js              # `npm run db:init`
├── routes/
│   └── webhook.js           # /webhook/meta GET + POST
├── services/
│   ├── whatsapp.js          # Meta Cloud API send/parse
│   ├── ai.js                # Claude wrapper
│   ├── booking.js           # Slot formatting + booking
│   ├── flows.js             # State machine
│   └── conversation.js      # Top-level routing
└── config/
    └── prompts.js           # All AI prompts
```

## Quick start

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
# fill in META_*, ANTHROPIC_API_KEY, DATABASE_URL

# 3. Initialize DB
createdb plumber_assistant
npm run db:init

# 4. Run
npm run dev    # (or `npm start` in prod)
```

## Set up Meta WhatsApp Cloud API

1. Go to https://developers.facebook.com → create an app → add **WhatsApp** product.
2. Under **WhatsApp → API Setup**, copy your **Phone number ID** and a **temporary access token** (generate a permanent one for production via a System User).
3. Under **WhatsApp → Configuration → Webhook**:
   - **Callback URL:** `https://your-domain.com/webhook/meta`
   - **Verify token:** the same string you put in `META_VERIFY_TOKEN`
   - Click **Verify and save**.
4. Subscribe the webhook to the `messages` field.
5. Add a recipient test number, then message it from WhatsApp.

> Behind a tunnel? Use `ngrok http 3000` and use the HTTPS URL as your Callback URL.

## Test locally without WhatsApp

The dev server exposes a simulator endpoint:

```bash
curl -X POST http://localhost:3000/dev/simulate \
  -H "Content-Type: application/json" \
  -d '{"phone":"+15551234567","text":"my pipe burst"}'
```

You should see a `reply` field with the dispatcher response, and the conversation/job rows will land in Postgres.

## How it routes a message

```
WhatsApp -> POST /webhook/meta
         -> parseIncoming(body)
         -> handleIncoming({ phone, text, name })
            -> findOrCreateCustomer + getOrCreateConversation
            -> escalation check (angry words / "human")
            -> if mid-flow:    continueFlow(...)        (state machine)
               else:           classifyIntent(text)
                                 -> emergency       -> startEmergencyFlow
                                 -> quote_request   -> handleQuote
                                 -> booking_request -> startBookingFlow
                                 -> general         -> ai.smartReply
            -> saveConversation
         -> sendMetaMessage(phone, reply)
```

## State machine

| State                  | Next input expected      | Transitions to             |
| ---------------------- | ------------------------ | -------------------------- |
| `idle`                 | any                      | classified by intent       |
| `emergency_address`    | address                  | `emergency_issue`          |
| `emergency_issue`      | issue description        | `closed` (job created)     |
| `quote_offer_book`     | yes/no/free-text         | `booking_select_slot` or `idle` |
| `booking_select_slot`  | "1" / "2" / "3"          | `booking_address`          |
| `booking_address`      | address                  | `closed` (job created)     |
| `closed`               | new message              | resets to `idle`           |

Sessions auto-expire after 24h (per the spec's guardrails).

## Guardrails (already implemented)

- **No fixed prices** — every quote is a `$min–$max` range from `pricing_rules`.
- **24h timeout** — `getOrCreateConversation` closes stale conversations.
- **Escalation** — angry/"speak to a human" hands off and closes the bot session.
- **All interactions logged** — every message stored in `conversations.context_json.history`.
- **One question at a time** — enforced in prompts and flow design.

## Production checklist

- [ ] Swap temp Meta token for a permanent System User token.
- [ ] Verify Meta webhook signature on `POST /webhook/meta` (`x-hub-signature-256` HMAC of body using your App Secret).
- [ ] Run behind HTTPS (Meta requires it).
- [ ] Move from in-process queue to a real job queue (BullMQ + Redis) for retries.
- [ ] Add a small admin panel to view/edit `pricing_rules`, `availability`, and `jobs`.
- [ ] Wire in WhatsApp **template messages** for the 24h+ re-engagement window.
- [ ] Hook job confirmations into your calendar (Google Calendar / iCal feed).

## License

MIT — adapt freely.
# plumberpro
# plumberpro
# plumberpro
# plumberpro
