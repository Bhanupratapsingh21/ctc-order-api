import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { body, client, KEY, memoryDb } from './helpers.js';

let db: Db;
beforeAll(async () => { db = await memoryDb(); });
afterAll(() => db.close());
const count = async () => Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM orders'))[0]!.n);

describe('idempotency', () => {
  const send = (c: ReturnType<typeof client>, key: string, b: object = body()) => c.post('/v1/orders', b).set('Idempotency-Key', key);

  it('returns the first order when a request is repeated', async () => {
    const c = client(db), before = await count();
    const a = await send(c, 'repeat-0001'), b = await send(c, 'repeat-0001');
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.headers['idempotency-replayed']).toBe('true');
    expect(b.body).toEqual(a.body);
    expect(await count()).toBe(before + 1);
  });
  it('creates one order from ten simultaneous requests', async () => {
    const c = client(db), before = await count();
    const r = await Promise.all(Array.from({ length: 10 }, () => send(c, 'burst-00001')));
    expect(new Set(r.map((x) => x.body.id)).size).toBe(1);
    expect(r.filter((x) => x.status === 201)).toHaveLength(1);
    expect(await count()).toBe(before + 1);
  });
  it('refuses the same key with a different body', async () => {
    const c = client(db); await send(c, 'changed-001');
    const other = body(); other.items[0]!.quantity = 9;
    expect((await send(c, 'changed-001', other)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
  it('does not burn the key when the input was invalid', async () => {
    const c = client(db);
    expect((await send(c, 'fix-then-ok', { items: [] })).status).toBe(400);
    expect((await send(c, 'fix-then-ok')).status).toBe(201);
  });
  it('creates two orders without a key', async () => {
    const c = client(db), before = await count(); await c.order(); await c.order();
    expect(await count()).toBe(before + 2);
  });
  it('refuses a key that is too short', async () => expect((await send(client(db), 'abc')).status).toBe(400));
});

describe('rate limiting', () => {
  it('limits writes, says when to retry, and leaves reads alone', async () => {
    const c = client(db, 3);
    const codes = []; for (let i = 0; i < 4; i++) codes.push((await c.post('/v1/orders', body())).status);
    expect(codes).toEqual([201, 201, 201, 429]);
    const res = await c.post('/v1/orders', body());
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect((await c.get('/v1/orders')).status).toBe(200);
  });
  it('also limits guessing the API key', async () => {
    const { app } = client(db, 2);
    const codes = []; for (let i = 0; i < 3; i++) codes.push((await request(app).post('/v1/orders').set('x-api-key', `guess-${i}`)).status);
    expect(codes).toEqual([401, 401, 429]);
    expect(KEY).toBeTruthy();
  });
});
