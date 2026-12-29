# Part 2: Processing Shopify webhooks reliably

**Goal:** receive events such as `orders/create` and `products/update` and process each one exactly once in effect, even when a service we depend on is down.

**Main idea:** save the event first, answer Shopify quickly, and do the work later from our own database.

![Architecture diagram](./architecture.png)

## The limits Shopify sets

From [Shopify's webhook documentation](https://shopify.dev/docs/apps/build/webhooks), checked on 29 December 2026:

- We must respond within **5 seconds**, or the delivery counts as failed.
- A failed delivery is retried up to **8 times over 4 hours**. After that, the subscription can be **removed**.
- The same webhook can arrive **more than once**. Retries keep the same `X-Shopify-Webhook-Id`.
- Each request carries a signature in `X-Shopify-Hmac-Sha256`.

So we can't do slow work while Shopify waits, and we can't rely on Shopify's retries to cover a long outage of our own services.

## 1. Receiving and storing events

The receiver does three small things:

1. **Checks the signature** on the raw request body, before parsing it. A wrong signature gets `401` and is counted.
2. **Saves the event** in PostgreSQL with one insert.
3. **Returns `200`.**

```sql
CREATE TABLE webhook_events (
  webhook_id      TEXT PRIMARY KEY,          -- X-Shopify-Webhook-Id
  shop            TEXT NOT NULL,
  topic           TEXT NOT NULL,
  payload         JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'waiting',  -- waiting, processing, done, dead
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until    TIMESTAMPTZ,
  last_error      TEXT,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

If the insert fails, we return `500` on purpose. Shopify still has the event and will retry. We only say "received" once it is really stored.

**Why PostgreSQL and not Redis, SQS or Kafka?** The volume of one store, or a few dozen, fits easily in a table. It means one less system to run, and events can be searched and replayed with SQL. If the volume outgrows it, a queue such as SQS can go between the receiver and the worker without changing either idea.

## 2. Retrying when processing fails

Workers take a few due events at a time:

```sql
SELECT * FROM webhook_events
WHERE (status = 'waiting' AND next_attempt_at <= now())
   OR (status = 'processing' AND locked_until < now())   -- the worker that had it crashed
ORDER BY next_attempt_at LIMIT 10
FOR UPDATE SKIP LOCKED;
```

`SKIP LOCKED` lets several workers run without taking the same event. The worker marks the event `processing` with a two-minute lock and commits, so no transaction stays open during a slow network call.

- **Temporary failure** (timeout, `5xx`, `429`): try again after 1, 2, 4, 8... minutes, plus a small random delay so everything doesn't retry at once. The wait doubles each time: ten attempts spread over about 8.5 hours.
- **Permanent failure** (bad data, `400`): don't retry. Mark it `dead` straight away.
- **After ten failed attempts:** mark it `dead`, keep the last error, and alert someone. After the fix, one command sets it back to `waiting`.

If one service is down, a circuit breaker stops calling it for a short time. Each event keeps track of which services are finished, so a broken email provider doesn't hold back inventory.

## 3. Not processing the same event twice

There are three layers, because no single one is enough:

1. **On arrival:** `webhook_id` is the primary key, and we insert with `ON CONFLICT DO NOTHING`. A repeat delivery changes nothing and still gets `200`.
2. **In our database:** the change and `status = 'done'` are saved in the **same transaction**. If the worker crashes, both happen or neither does.
3. **In other services:** a worker can crash after calling a service but before saving that it did. So we send the event ID as an idempotency key, and the service can ignore the repeat. If a service doesn't support this, a rare duplicate is possible, and I would choose per service whether a duplicate or a miss is worse.

**Order of events:** Shopify can deliver an older update after a newer one. For `products/update`, we compare `updated_at` in the payload with what we have and skip anything older.

**Missed events:** an hourly job asks Shopify's API what changed recently and adds anything we never received. This covers an outage longer than Shopify's four hours of retries.

## 4. What to monitor

| Signal | Why | Alert when |
|---|---|---|
| Age of the oldest waiting event | The best single sign that processing has stopped or is too slow | Over 5 minutes |
| Dead letters | Each one needs a person | Any new one |
| Failure rate per downstream service | Shows which service is broken | Over 10% for 5 minutes |
| Receiver response time | Shopify gives up at 5 seconds | p95 over 1 second |
| Time since the last event | Silence can mean the subscription was removed | Much longer than usual for that shop |
| Invalid signatures | Wrong secret, or someone sending fakes | A sudden rise |
| Events found by the hourly job | We are missing webhooks | More than zero, repeatedly |

Every log line includes the `webhook_id`, so one event can be followed from start to finish.

The thresholds are starting points. I would adjust them after watching real traffic.

## If the email service is down for an hour

1. Orders keep arriving. Each is saved and Shopify gets its `200`.
2. The worker updates inventory, but the email call fails, so that part waits and retries.
3. The failure-rate alert fires within about five minutes.
4. When the service returns, waiting events are sent on their next retry. Nobody has to resend anything.
