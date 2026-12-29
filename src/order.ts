import { z } from 'zod';
import { conflict } from './errors.js';

export const STATUSES = ['pending', 'paid', 'shipped', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];

// An order only moves forward. Shipped and cancelled are final.
const NEXT: Record<Status, readonly Status[]> = {
  pending: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: [],
  cancelled: [],
};
export function assertTransition(from: Status, to: Status) {
  if (!NEXT[from].includes(to)) throw conflict('INVALID_STATUS_CHANGE', `An order that is ${from} cannot become ${to}`);
}

const MAX_PRICE = 1_000_000_000; // minor units
const Customer = z.strictObject({ name: z.string().trim().min(1).max(120), email: z.email().max(254) });
const Item = z.strictObject({
  product: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(10_000),
  unitPrice: z.number().int().min(0).max(MAX_PRICE), // minor units: 249900 = INR 2,499.00
});
const Items = z.array(Item).min(1).max(100);
export type Item = z.infer<typeof Item>;

// strictObject rejects unknown fields, so a client that sends its own "total" is told, not ignored.
export const CreateOrder = z.strictObject({
  customer: Customer,
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter code such as INR').default('INR'),
  items: Items,
});
export type CreateOrder = z.infer<typeof CreateOrder>;

export const UpdateOrder = z.strictObject({
  customer: Customer.optional(),
  items: Items.optional(),
  status: z.enum(['paid', 'shipped']).optional(), // cancelling has its own endpoint
}).refine((b) => Object.values(b).some((v) => v !== undefined), 'Send at least one of customer, items or status');
export type UpdateOrder = z.infer<typeof UpdateOrder>;

export const ListQuery = z.object({
  status: z.enum(STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});
export const OrderId = z.uuid();
export const IdempotencyKey = z.string().trim().min(8).max(200);

/** The server always works out the total. Whole numbers only, so no rounding errors. */
export const totalOf = (items: Item[]) => items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0);

export type Order = {
  id: string;
  customer: { name: string; email: string };
  currency: string;
  items: (Item & { lineTotal: number })[];
  total: number;
  status: Status;
  createdAt: string;
  updatedAt: string;
};
