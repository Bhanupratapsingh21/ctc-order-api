import request from 'supertest';
import { createApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';

export const KEY = 'test-key-0123456789';
export const body = () => ({
  customer: { name: 'Asha Verma', email: 'asha@example.com' },
  currency: 'INR',
  items: [{ product: 'Silk saree', quantity: 1, unitPrice: 899900 }, { product: 'Cotton kurta', quantity: 2, unitPrice: 149900 }],
});

// A fresh app; tests in one file share one in-memory database.
export function client(db: Db, limit = 100_000) {
  const app = createApp(db, { API_KEY: KEY, WRITE_RATE_LIMIT: limit, TRUST_PROXY: 0 });
  const auth = (r: request.Test) => r.set('x-api-key', KEY);
  return {
    app,
    get: (p: string) => auth(request(app).get(p)),
    post: (p: string, b?: object) => auth(request(app).post(p)).send(b),
    patch: (p: string, b: object) => auth(request(app).patch(p)).send(b),
    async order() { return (await auth(request(app).post('/v1/orders')).send(body())).body as { id: string; status: string; total: number; updatedAt: string }; },
  };
}
export const memoryDb = () => openDb({ url: process.env.TEST_DATABASE_URL });
