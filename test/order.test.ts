import { describe, expect, it } from 'vitest';
import { assertTransition, CreateOrder, STATUSES, totalOf, UpdateOrder, type Status } from '../src/order.js';
import { body } from './helpers.js';

describe('total', () => {
  it('adds quantity x price in whole minor units', () => expect(totalOf(body().items)).toBe(1_199_700));
  it('stays exact where decimals would not', () => expect(totalOf([{ product: 'a', quantity: 3, unitPrice: 10 }, { product: 'b', quantity: 1, unitPrice: 20 }])).toBe(50));
});

describe('status changes', () => {
  const allowed = new Set(['pending>paid', 'pending>cancelled', 'paid>shipped', 'paid>cancelled']);
  // Every pair, so a new status or a loosened rule fails here.
  for (const from of STATUSES) for (const to of STATUSES) {
    const ok = allowed.has(`${from}>${to}`);
    it(`${from} to ${to} is ${ok ? 'allowed' : 'refused'}`, () => {
      const run = () => assertTransition(from as Status, to as Status);
      if (ok) expect(run).not.toThrow(); else expect(run).toThrow(/cannot become/);
    });
  }
});

describe('input rules', () => {
  const bad = (change: (b: any) => void) => { const b: any = body(); change(b); return CreateOrder.safeParse(b).success; };
  it('accepts a correct order', () => expect(bad(() => {})).toBe(true));
  it.each([
    ['no items', (b: any) => { b.items = []; }],
    ['quantity 0', (b: any) => { b.items[0].quantity = 0; }],
    ['fractional quantity', (b: any) => { b.items[0].quantity = 1.5; }],
    ['negative price', (b: any) => { b.items[0].unitPrice = -1; }],
    ['decimal price', (b: any) => { b.items[0].unitPrice = 10.5; }],
    ['price as text', (b: any) => { b.items[0].unitPrice = '100'; }],
    ['bad email', (b: any) => { b.customer.email = 'nope'; }],
    ['blank name', (b: any) => { b.customer.name = '   '; }],
    ['lowercase currency', (b: any) => { b.currency = 'inr'; }],
    ['a total sent by the client', (b: any) => { b.total = 1; }],
    ['a status sent on create', (b: any) => { b.status = 'paid'; }],
  ])('refuses %s', (_n, change) => expect(bad(change)).toBe(false));
  it('refuses an empty update', () => expect(UpdateOrder.safeParse({}).success).toBe(false));
  it('refuses cancelling through update', () => expect(UpdateOrder.safeParse({ status: 'cancelled' }).success).toBe(false));
});
