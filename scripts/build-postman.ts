// Calls the API for real and saves each request with its actual response as a Postman collection.
// Usage: BASE_URL=https://... API_KEY=... npm run postman      (the key itself is never written to the file)
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { sampleOrder } from '../src/openapi.js';

const base = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const key = process.env.API_KEY ?? '';
let orderId = '';
const idem = `postman-${randomUUID()}`;
type Step = { name: string; method: string; path: string; body?: object; headers?: Record<string, string>; noKey?: boolean; expect: number; save?: boolean };
const steps: Step[] = [
  { name: 'Health', method: 'GET', path: '/health', noKey: true, expect: 200 },
  { name: 'Create order', method: 'POST', path: '/v1/orders', body: sampleOrder, headers: { 'Idempotency-Key': '{{idempotencyKey}}' }, expect: 201, save: true },
  { name: 'Create again with the same Idempotency-Key (returns the same order)', method: 'POST', path: '/v1/orders', body: sampleOrder, headers: { 'Idempotency-Key': '{{idempotencyKey}}' }, expect: 200 },
  { name: 'Get order', method: 'GET', path: '/v1/orders/{{orderId}}', expect: 200 },
  { name: 'List orders', method: 'GET', path: '/v1/orders?limit=2', expect: 200 },
  { name: 'Update items', method: 'PATCH', path: '/v1/orders/{{orderId}}', body: { items: [{ product: 'Silk saree', quantity: 2, unitPrice: 899900 }] }, expect: 200 },
  { name: 'Mark as paid', method: 'PATCH', path: '/v1/orders/{{orderId}}', body: { status: 'paid' }, expect: 200 },
  { name: 'Error: change items after payment', method: 'PATCH', path: '/v1/orders/{{orderId}}', body: { items: [{ product: 'x', quantity: 1, unitPrice: 1 }] }, expect: 409 },
  { name: 'Cancel order', method: 'POST', path: '/v1/orders/{{orderId}}/cancel', expect: 200 },
  { name: 'Error: invalid input', method: 'POST', path: '/v1/orders', body: { customer: { name: '', email: 'nope' }, items: [] }, expect: 400 },
  { name: 'Error: no API key', method: 'POST', path: '/v1/orders', body: sampleOrder, noKey: true, expect: 401 },
];

const fill = (s: string) => s.replaceAll('{{orderId}}', orderId).replaceAll('{{idempotencyKey}}', idem);
const items = [];
for (const s of steps) {
  const headers = { ...(s.noKey ? {} : { 'x-api-key': '{{apiKey}}' }), ...(s.body ? { 'content-type': 'application/json' } : {}), ...s.headers };
  const res = await fetch(base + fill(s.path), {
    method: s.method, body: s.body && JSON.stringify(s.body),
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, fill(v).replace('{{apiKey}}', key)])),
  });
  const data = await res.json() as { id?: string };
  if (res.status !== s.expect) throw new Error(`${s.name}: expected ${s.expect}, got ${res.status} ${JSON.stringify(data)}`);
  if (s.save) orderId = data.id!;
  console.log(`${res.status}  ${s.name}`);
  const request = {
    method: s.method, header: Object.entries(headers).map(([k, value]) => ({ key: k, value })), url: `{{baseUrl}}${s.path}`,
    ...(s.body ? { body: { mode: 'raw', raw: JSON.stringify(s.body, null, 2), options: { raw: { language: 'json' } } } } : {}),
  };
  items.push({
    name: s.name, request,
    event: [
      ...(s.save ? [{ listen: 'prerequest', script: { exec: ["pm.collectionVariables.set('idempotencyKey', 'postman-' + pm.variables.replaceIn('{{$guid}}'));"] } }] : []),
      { listen: 'test', script: { exec: [`pm.test('status is ${s.expect}', () => pm.response.to.have.status(${s.expect}));`, ...(s.save ? ["pm.collectionVariables.set('orderId', pm.response.json().id);"] : [])] } },
    ],
    response: [{ name: `Real response (${res.status})`, originalRequest: request, status: res.statusText, code: res.status, _postman_previewlanguage: 'json', header: [{ key: 'content-type', value: 'application/json' }], body: JSON.stringify(data, null, 2) }],
  });
}
mkdirSync('postman', { recursive: true });
writeFileSync('postman/order-api.postman_collection.json', `${JSON.stringify({
  info: { name: 'Order API (BE-CTC-2026)', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json', description: `Run top to bottom. Set the apiKey variable first. Example responses were recorded from ${base}.` },
  variable: [{ key: 'baseUrl', value: base }, { key: 'apiKey', value: '' }, { key: 'orderId', value: '' }, { key: 'idempotencyKey', value: '' }],
  item: items,
}, null, 2)}\n`);
console.log('\nSaved postman/order-api.postman_collection.json');
