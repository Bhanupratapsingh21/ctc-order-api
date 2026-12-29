import 'dotenv/config';
import { z } from 'zod';

const Env = z.object({
  API_KEY: z.string().min(16, 'API_KEY must be at least 16 characters'),
  DATABASE_URL: z.string().optional().transform((v) => v || undefined),
  PORT: z.coerce.number().int().default(3000),
  WRITE_RATE_LIMIT: z.coerce.number().int().positive().default(30),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
});
export type Config = z.infer<typeof Env>;

// Fail at startup with a readable message, not on the first request.
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = Env.safeParse(env);
  if (!r.success) throw new Error(`Bad configuration: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}
