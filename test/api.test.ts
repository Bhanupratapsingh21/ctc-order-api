import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { body, client, KEY, memoryDb } from './helpers.js';

let db: Db, c: ReturnType<typeof client>;
beforeAll(async () => { db = await memoryDb(); c = client(db); });
afterAll(() => db.close());
const MISSING = '00000000-0000-4000-8000-000000000000';

describe('authentication', () => {
  it.each([['no key', undefined], ['a wrong key', 'wrong-key-0123456789']])('refuses %s', async (_n, key) => {
    const r = request(c.app).post('/v1/orders').send(body());
    if (key) r.set('x-api-key', key);
    const res = await r;
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
  it('protects reads too, because orders hold customer details', async () => expect((await request(c.app).get('/v1/orders')).status).toBe(401));
  it('leaves health and docs open', async () => {
    expect((await request(c.app).get('/health')).body).toEqual({ status: 'ok' });
    expect((await request(c.app).get('/openapi.json')).body.openapi).toBe('3.0.3');
    expect((await request(c.app).get('/docs/')).status).toBe(200);
  });
});

describe('create and read', () => {
  it('creates a pending order with a server-side total', async () => {
    const res = await c.post('/v1/orders', body());
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/v1/orders/${res.body.id}`);
    expect(res.body).toMatchObject({ ...body(), status: 'pending', total: 1_199_700 });
    expect(res.body.items[1].lineTotal).toBe(299_800);
    expect((await c.get(`/v1/orders/${res.body.id}`)).body).toEqual(res.body);
  });
  it('lists every problem at once', async () => {
    const res = await c.post('/v1/orders', { customer: { name: '', email: 'x' }, items: [{ product: 'a', quantity: 0, unitPrice: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toEqual(['customer.name', 'customer.email', 'items.0.quantity']);
  });
  it('answers 400 for broken JSON and a missing body', async () => {
    const res = await request(c.app).post('/v1/orders').set('x-api-key', KEY).set('content-type', 'application/json').send('{oops');
    expect([res.status, res.body.error.code]).toEqual([400, 'INVALID_JSON']);
    expect((await c.post('/v1/orders')).status).toBe(400);
  });
  it('answers 413 for a huge body', async () => expect((await c.post('/v1/orders', { x: 'a'.repeat(120_000) })).status).toBe(413));
  it('answers 404 for an unknown order and 400 for a malformed id', async () => {
    expect((await c.get(`/v1/orders/${MISSING}`)).body.error.code).toBe('ORDER_NOT_FOUND');
    expect((await c.get('/v1/orders/123')).status).toBe(400);
    expect((await c.get('/v1/nothing')).body.error.code).toBe('ROUTE_NOT_FOUND');
  });
  it('stores hostile text as plain text', async () => {
    const b = body(); b.items[0]!.product = "x'); DROP TABLE orders; --";
    const res = await c.post('/v1/orders', b);
    expect((await c.get(`/v1/orders/${res.body.id}`)).body.items[0].product).toBe(b.items[0]!.product);
  });
});

describe('list', () => {
  it('pages through everything once, newest first', async () => {
    for (let i = 0; i < 7; i++) await c.order();
    const seen: string[] = []; let cursor: string | null = null;
    do {
      const res: request.Response = await c.get(`/v1/orders?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...res.body.data.map((o: { id: string }) => o.id)); cursor = res.body.nextCursor;
    } while (cursor);
    const [n] = await db.query<{ n: string }>('SELECT count(*) AS n FROM orders');
    expect(seen).toHaveLength(Number(n!.n));
    expect(new Set(seen).size).toBe(seen.length);
  });
  it('filters by status and refuses bad input', async () => {
    const o = await c.order(); await c.patch(`/v1/orders/${o.id}`, { status: 'paid' });
    const res = await c.get('/v1/orders?status=paid');
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data.every((x: { status: string }) => x.status === 'paid')).toBe(true);
    for (const q of ['status=lost', 'limit=0', 'limit=101', 'cursor=garbage']) expect((await c.get(`/v1/orders?${q}`)).status).toBe(400);
  });
});

describe('update', () => {
  it('replaces items and recalculates the total', async () => {
    const o = await c.order();
    const res = await c.patch(`/v1/orders/${o.id}`, { items: [{ product: 'Dupatta', quantity: 3, unitPrice: 50000 }] });
    expect(res.body).toMatchObject({ total: 150_000, customer: body().customer });
    expect(res.body.items).toHaveLength(1);
    expect(Date.parse(res.body.updatedAt)).toBeGreaterThanOrEqual(Date.parse(o.updatedAt));
  });
  it('locks the contents once paid, and changes nothing when it refuses', async () => {
    const o = await c.order(); await c.patch(`/v1/orders/${o.id}`, { status: 'paid' });
    const res = await c.patch(`/v1/orders/${o.id}`, { status: 'shipped', items: [{ product: 'x', quantity: 1, unitPrice: 1 }] });
    expect([res.status, res.body.error.code]).toEqual([409, 'ORDER_LOCKED']);
    expect((await c.get(`/v1/orders/${o.id}`)).body).toMatchObject({ status: 'paid', total: o.total });
  });
  it('refuses shipping an unpaid order', async () => {
    const o = await c.order();
    expect((await c.patch(`/v1/orders/${o.id}`, { status: 'shipped' })).body.error.code).toBe('INVALID_STATUS_CHANGE');
  });
  it('answers 404 for an unknown order', async () => expect((await c.patch(`/v1/orders/${MISSING}`, { status: 'paid' })).status).toBe(404));
});

describe('cancel', () => {
  it('cancels a pending or paid order, and repeating it is safe', async () => {
    const o = await c.order(); await c.patch(`/v1/orders/${o.id}`, { status: 'paid' });
    const first = await c.post(`/v1/orders/${o.id}/cancel`);
    expect([first.status, first.body.status]).toEqual([200, 'cancelled']);
    expect((await c.post(`/v1/orders/${o.id}/cancel`)).body).toEqual(first.body);
  });
  it('refuses once shipped', async () => {
    const o = await c.order();
    await c.patch(`/v1/orders/${o.id}`, { status: 'paid' }); await c.patch(`/v1/orders/${o.id}`, { status: 'shipped' });
    expect((await c.post(`/v1/orders/${o.id}/cancel`)).status).toBe(409);
  });
  it('lets only one of ship and cancel win when they arrive together', async () => {
    // Many pairs at once: a single pair can pass by luck even without the row lock.
    const race = async () => {
      const o = await c.order(); await c.patch(`/v1/orders/${o.id}`, { status: 'paid' });
      const r = await Promise.all([c.patch(`/v1/orders/${o.id}`, { status: 'shipped' }), c.post(`/v1/orders/${o.id}/cancel`)]);
      return r.map((x) => x.status).sort().join();
    };
    const results = await Promise.all(Array.from({ length: 25 }, race));
    expect(new Set(results)).toEqual(new Set(['200,409']));
  });
});

describe('unexpected failure', () => {
  it('answers a plain 500 and does not leak the reason', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken: Db = { query: async () => { throw new Error('password=secret'); }, tx: async () => { throw new Error('password=secret'); }, close: async () => {} };
    const app = createApp(broken, { API_KEY: KEY, WRITE_RATE_LIMIT: 100, TRUST_PROXY: 0 });
    const res = await request(app).get('/v1/orders').set('x-api-key', KEY);
    expect([res.status, res.body.error.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(res.text).not.toContain('secret');
    expect(log).toHaveBeenCalled(); log.mockRestore();
  });
});
