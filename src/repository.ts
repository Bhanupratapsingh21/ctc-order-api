import { createHash, randomUUID } from 'node:crypto';
import type { Db, Query } from './db.js';
import { ApiError, conflict, notFound } from './errors.js';
import { assertTransition, totalOf, type CreateOrder, type Item, type Order, type Status, type UpdateOrder } from './order.js';

type OrderRow = {
  id: string; customer_name: string; customer_email: string; currency: string; status: Status;
  total: string | number | bigint; created_at: string | Date; updated_at: string | Date;
};
type ItemRow = { order_id: string; product: string; quantity: number; unit_price: string | number | bigint };

const toOrder = (o: OrderRow, items: ItemRow[]): Order => ({
  id: o.id,
  customer: { name: o.customer_name, email: o.customer_email },
  currency: o.currency,
  items: items.map((i) => ({ product: i.product, quantity: i.quantity, unitPrice: Number(i.unit_price), lineTotal: i.quantity * Number(i.unit_price) })),
  total: Number(o.total),
  status: o.status,
  createdAt: new Date(o.created_at).toISOString(),
  updatedAt: new Date(o.updated_at).toISOString(),
});

async function withItems(q: Query, orders: OrderRow[]): Promise<Order[]> {
  if (!orders.length) return [];
  const rows = await q<ItemRow>('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, position', [orders.map((o) => o.id)]);
  const byOrder = new Map<string, ItemRow[]>();
  for (const r of rows) byOrder.set(r.order_id, [...(byOrder.get(r.order_id) ?? []), r]);
  return orders.map((o) => toOrder(o, byOrder.get(o.id) ?? []));
}

const insertItems = (q: Query, id: string, items: Item[]) => q(
  `INSERT INTO order_items (order_id, position, product, quantity, unit_price)
   SELECT $1::uuid, t.ord, t.product, t.quantity, t.unit_price
   FROM unnest($2::text[], $3::int[], $4::bigint[]) WITH ORDINALITY AS t(product, quantity, unit_price, ord)`,
  [id, items.map((i) => i.product), items.map((i) => i.quantity), items.map((i) => i.unitPrice)]);

async function read(q: Query, id: string, lock = false): Promise<Order> {
  const [row] = await q<OrderRow>(`SELECT * FROM orders WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!row) throw notFound(id);
  return (await withItems(q, [row]))[0]!;
}

const encodeCursor = (o: { created: string; id: string }) => Buffer.from(`${o.created}|${o.id}`).toString('base64url');
function decodeCursor(c: string) {
  const [created, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!created || !id || !/^\d{4}-\d\d-\d\d/.test(created) || !/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(400, 'INVALID_CURSOR', 'The cursor is not valid');
  return { created, id };
}

export class Orders {
  constructor(private readonly db: Db) {}

  /**
   * Creates an order. With an idempotency key, the key and the order are saved in ONE transaction, so they
   * can never disagree. Two identical requests at the same moment both try to insert the key; the primary key
   * lets one win, and the other waits for it to commit and then returns the same order.
   */
  create(input: CreateOrder, key?: string): Promise<{ order: Order; replayed: boolean }> {
    return this.db.tx(async (q) => {
      const id = randomUUID();
      if (key) {
        const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        const won = await q('INSERT INTO idempotency_keys (key, request_hash, order_id) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING RETURNING key', [key, hash, id]);
        if (!won.length) {
          const [prev] = await q<{ request_hash: string; order_id: string }>('SELECT request_hash, order_id FROM idempotency_keys WHERE key = $1', [key]);
          if (prev!.request_hash !== hash) throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request body');
          return { order: await read(q, prev!.order_id), replayed: true };
        }
      }
      await q('INSERT INTO orders (id, customer_name, customer_email, currency, total) VALUES ($1, $2, $3, $4, $5)',
        [id, input.customer.name, input.customer.email, input.currency, totalOf(input.items)]);
      await insertItems(q, id, input.items);
      return { order: await read(q, id), replayed: false };
    });
  }

  get(id: string) { return read(this.db.query, id); }

  /** Newest first. Cursor paging stays correct while new orders arrive, which page numbers do not. */
  async list(f: { status?: Status; limit: number; cursor?: string }) {
    const after = f.cursor ? decodeCursor(f.cursor) : undefined;
    // created_at is read as text for the cursor: a JavaScript Date would drop the microseconds and skip rows.
    const rows = await this.db.query<OrderRow & { created: string }>(
      `SELECT *, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created FROM orders
       WHERE ($1::text IS NULL OR status = $1) AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC LIMIT $4`,
      [f.status ?? null, after?.created ?? null, after?.id ?? null, f.limit + 1]);
    const page = rows.slice(0, f.limit);
    return { data: await withItems(this.db.query, page), nextCursor: rows.length > f.limit ? encodeCursor(page.at(-1)!) : null };
  }

  /** The row is locked first, so "pay" and "cancel" arriving together cannot both succeed. */
  update(id: string, patch: UpdateOrder): Promise<Order> {
    return this.db.tx(async (q) => {
      const cur = await read(q, id, true);
      if ((patch.customer || patch.items) && cur.status !== 'pending') throw conflict('ORDER_LOCKED', `Customer and items can only change while the order is pending; it is ${cur.status}`);
      if (patch.status) assertTransition(cur.status, patch.status);
      const customer = patch.customer ?? cur.customer;
      if (patch.items) {
        await q('DELETE FROM order_items WHERE order_id = $1', [id]);
        await insertItems(q, id, patch.items);
      }
      await q('UPDATE orders SET customer_name = $2, customer_email = $3, total = $4, status = $5, updated_at = now() WHERE id = $1',
        [id, customer.name, customer.email, patch.items ? totalOf(patch.items) : cur.total, patch.status ?? cur.status]);
      return read(q, id);
    });
  }

  /** Cancelling twice is not an error: the caller wanted it cancelled and it is. */
  cancel(id: string): Promise<Order> {
    return this.db.tx(async (q) => {
      const cur = await read(q, id, true);
      if (cur.status === 'cancelled') return cur;
      assertTransition(cur.status, 'cancelled');
      await q("UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1", [id]);
      return read(q, id);
    });
  }
}
