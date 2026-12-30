# Order API

A small REST API for managing orders, built for the Code To Couture backend assignment (**BE-CTC-2026**).

| | |
|---|---|
| Live API | https://ctc-order-api-oqzh.onrender.com |
| Interactive docs (Swagger) | https://ctc-order-api-oqzh.onrender.com/docs |
| Postman collection | [postman/order-api.postman_collection.json](postman/order-api.postman_collection.json) |
| Part 2: system design | [docs/system-design.md](docs/system-design.md) |
| Walkthrough video | `VIDEO_URL_HERE` |

The API key is in the submission email. The live API runs on a free plan, so the first request after a quiet period can take about a minute.

**Stack:** TypeScript, Node.js, Express 5, PostgreSQL, Zod, Vitest.

## Run it locally

You need Node.js 20 or newer. You don't need to install a database.

```bash
npm install
cp .env.example .env      # then set API_KEY to any 16+ characters
npm run dev               # http://localhost:3000/docs
npm test
```

With no `DATABASE_URL`, the app uses [PGlite](https://pglite.dev), which is PostgreSQL running inside Node.js. Set `DATABASE_URL` to use a normal PostgreSQL server. The SQL is the same for both.

## Endpoints

Send the key in the `x-api-key` header.

| Method | Path | What it does |
|---|---|---|
| POST | `/v1/orders` | Create an order. Accepts an optional `Idempotency-Key` header |
| GET | `/v1/orders` | List orders, newest first. Options: `status`, `limit`, `cursor` |
| GET | `/v1/orders/:id` | Get one order |
| PATCH | `/v1/orders/:id` | Change the customer or items, or move the status forward |
| POST | `/v1/orders/:id/cancel` | Cancel an order |
| GET | `/health` | Health check, including the database (no key needed) |

```bash
curl -X POST $BASE_URL/v1/orders \
  -H "x-api-key: $API_KEY" -H "Idempotency-Key: my-order-0001" -H "content-type: application/json" \
  -d '{"customer":{"name":"Asha Verma","email":"asha@example.com"},"items":[{"product":"Silk saree","quantity":1,"unitPrice":899900}]}'
```

Errors always have the same shape, and validation errors list every problem at once:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "The request body is not valid", "details": [{ "path": "items.0.quantity", "message": "..." }] } }
```

## Design choices

- **Prices are whole numbers in paise.** `149900` means ₹1,499.00. Decimals cause rounding errors with money.
- **The server calculates the total.** If a client sends its own `total`, the request is refused, not silently ignored.
- **Statuses only move forward:** `pending` → `paid` → `shipped`, with `cancelled` possible before shipping. Customer and items are locked once the order is paid.
- **Cancelling keeps the order.** It has its own endpoint and never deletes anything, because order history matters.
- **Each update locks the order's row.** If "ship" and "cancel" arrive at the same moment, only one succeeds. A test runs 25 of these races. I checked that it fails when the lock is removed.
- **Reads need the key too.** The brief only asks to protect writes, but orders contain names and emails.
- **API key, not JWT.** This is one trusted client calling a server, with no user accounts. JWT would add login and token handling with nothing to use them.

## Bonus: idempotency

Send the same `Idempotency-Key` twice and you get the same order back, with `200` and an `Idempotency-Replayed: true` header.

The key and the order are saved in **one transaction**, and the key is a primary key in the database. If ten identical requests arrive together, the database lets one create the order. The others wait, then return it. The same key with a different body gets `422`, because that is almost certainly a client bug.

## Bonus: rate limiting

Writes are limited to 30 per minute per IP address. Extra requests get `429` with a `Retry-After` header, and reads still work. The limit is checked before the API key, so it also slows down anyone guessing keys.

```bash
BASE_URL=... API_KEY=... npm run loadtest
```

Result against the live API on 30 December 2026: of 60 requests, 30 were created and 30 were limited. Reads kept working.

![Load test output](docs/loadtest.png)

**A mistake I caught only after deploying:** at first, none of the 60 requests were limited. Render puts several proxies in front of the app, so every request seemed to come from a different address. Setting `TRUST_PROXY=3` fixed it. I also checked that a faked `X-Forwarded-For` header does not get around the limit.

## Tests

60 tests cover every status change, input rules, the API itself, idempotency and rate limiting. They run on in-memory PostgreSQL by default. To run the API tests on a real server, point `TEST_DATABASE_URL` at an **empty** database and run one file at a time.

## Trade-offs

What I left simple, and what I would change for a real product:

- **Rate limits are counted in memory.** That works for one server. With several, I would count in Redis.
- **One shared API key.** Real clients should each have their own key, stored hashed, with permissions.
- **Table setup runs at startup.** I would use versioned migrations.
- **Idempotency keys are never deleted.** I would remove them after about 24 hours.
- **No record of who changed what.** An `order_events` table would be my next addition.
- **Status is set by the client.** In production, `paid` should come from the payment provider's webhook.

## Use of AI

I used Claude Code as an assistant to write the code, tests and documents. I reviewed the work and can explain any part of it.
