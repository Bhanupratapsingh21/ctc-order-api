// Shows the rate limiter working. Usage: BASE_URL=https://... API_KEY=... npm run loadtest
import 'dotenv/config';

const base = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const key = process.env.API_KEY ?? '';
const total = Number(process.env.REQUESTS ?? 60), parallel = 10;
const order = JSON.stringify({ customer: { name: 'Load Test', email: 'load@example.com' }, items: [{ product: 'Test item', quantity: 1, unitPrice: 100 }] });

const seen: Record<number, number> = {}, times: number[] = [];
let sent = 0, retryAfter: string | null = null;
await fetch(`${base}/health`); // wake a sleeping free instance first
const started = performance.now();
await Promise.all(Array.from({ length: parallel }, async () => {
  while (sent++ < total) {
    const t = performance.now();
    const r = await fetch(`${base}/v1/orders`, { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: order });
    await r.text();
    times.push(performance.now() - t);
    seen[r.status] = (seen[r.status] ?? 0) + 1;
    if (r.status === 429) retryAfter ??= r.headers.get('retry-after');
  }
}));
const seconds = (performance.now() - started) / 1000;
const read = await fetch(`${base}/v1/orders?limit=1`, { headers: { 'x-api-key': key } });
times.sort((a, b) => a - b);
const pct = (p: number) => `${Math.round(times[Math.min(times.length - 1, Math.floor(times.length * p))]!)} ms`;

console.log(`\nLoad test: ${total} POST /v1/orders, ${parallel} at a time, against ${base}`);
console.log(`  201 created       ${seen[201] ?? 0}`);
console.log(`  429 rate limited  ${seen[429] ?? 0}${retryAfter ? `   (Retry-After: ${retryAfter} s)` : ''}`);
for (const [s, n] of Object.entries(seen)) if (s !== '201' && s !== '429') console.log(`  ${s} other         ${n}`);
console.log(`  time ${seconds.toFixed(1)} s, p50 ${pct(0.5)}, p95 ${pct(0.95)}`);
console.log(`  a read while writes are blocked: ${read.status}\n`);
