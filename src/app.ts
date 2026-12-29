import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import type { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { ApiError } from './errors.js';
import { openapi } from './openapi.js';
import { CreateOrder, IdempotencyKey, ListQuery, OrderId, UpdateOrder } from './order.js';
import { Orders } from './repository.js';

function parse<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new ApiError(400, 'VALIDATION_ERROR', `The ${what} is not valid`, r.error.issues.map((i) => ({ path: i.path.join('.') || what, message: i.message })));
  return r.data;
}

const sha = (s: string) => createHash('sha256').update(s).digest();
function requireApiKey(expected: string) {
  const want = sha(expected);
  return (req: Request, _res: Response, next: NextFunction) => {
    // Equal-length hashes compared in constant time, so response timing reveals nothing about the key.
    if (!timingSafeEqual(sha(req.get('x-api-key') ?? ''), want)) throw new ApiError(401, 'UNAUTHORIZED', 'Send a valid API key in the x-api-key header');
    next();
  };
}

export function createApp(db: Db, config: Pick<Config, 'API_KEY' | 'WRITE_RATE_LIMIT' | 'TRUST_PROXY'>) {
  const app = express();
  const orders = new Orders(db);
  app.set('trust proxy', config.TRUST_PROXY);
  app.disable('x-powered-by');

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ status: 'ok' });
  });
  app.get('/openapi.json', (_req, res) => { res.json(openapi); });
  app.use('/docs', helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'Order API' }));
  app.get('/', (_req, res) => { res.redirect('/docs'); });

  const v1 = express.Router();
  // Before the key check on purpose, so guessing keys is limited too.
  v1.use(rateLimit({
    windowMs: 60_000, limit: config.WRITE_RATE_LIMIT, standardHeaders: 'draft-7', legacyHeaders: false,
    skip: (req) => req.method === 'GET' || req.method === 'HEAD',
    handler: (_req, _res, next) => next(new ApiError(429, 'RATE_LIMITED', 'Too many write requests; wait for the time in the Retry-After header')),
  }));
  v1.use(requireApiKey(config.API_KEY));
  v1.use(express.json({ limit: '100kb' }));

  v1.post('/orders', async (req, res) => {
    const raw = req.get('idempotency-key');
    const key = raw === undefined ? undefined : parse(IdempotencyKey, raw, 'Idempotency-Key header');
    const { order, replayed } = await orders.create(parse(CreateOrder, req.body, 'request body'), key);
    if (replayed) res.set('Idempotency-Replayed', 'true');
    res.status(replayed ? 200 : 201).location(`/v1/orders/${order.id}`).json(order);
  });
  v1.get('/orders', async (req, res) => { res.json(await orders.list(parse(ListQuery, req.query, 'query'))); });
  v1.get('/orders/:id', async (req, res) => { res.json(await orders.get(parse(OrderId, req.params.id, 'order id'))); });
  v1.patch('/orders/:id', async (req, res) => {
    res.json(await orders.update(parse(OrderId, req.params.id, 'order id'), parse(UpdateOrder, req.body, 'request body')));
  });
  v1.post('/orders/:id/cancel', async (req, res) => { res.json(await orders.cancel(parse(OrderId, req.params.id, 'order id'))); });
  app.use('/v1', helmet(), v1);

  app.use((req) => { throw new ApiError(404, 'ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}`); });

  // One place decides what an error looks like. Unexpected errors are logged and never leak their message.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    let e: ApiError;
    if (err instanceof ApiError) e = err;
    else if ((err as { type?: string })?.type === 'entity.parse.failed') e = new ApiError(400, 'INVALID_JSON', 'The request body is not valid JSON');
    else if ((err as { type?: string })?.type === 'entity.too.large') e = new ApiError(413, 'BODY_TOO_LARGE', 'The request body is larger than 100 KB');
    else {
      console.error(`${req.method} ${req.path} failed:`, err);
      e = new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side');
    }
    res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
  });
  return app;
}
