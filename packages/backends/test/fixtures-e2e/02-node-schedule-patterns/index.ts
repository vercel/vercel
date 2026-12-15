import { Hono } from 'hono';
import { getCache } from '@vercel/functions';
import { Schedules, SchedulesApiError } from '@vercel/schedules';

const app = new Hono();

app.get('/', c => c.json({ ok: true }));

app.post('/invoke/:name', async c => {
  const name = c.req.param('name');
  try {
    await Schedules.invoke({ name });
    return c.json({ ok: true, schedule: name });
  } catch (err) {
    if (err instanceof SchedulesApiError && err.status === 404) {
      return c.json({ ok: false, error: err.message }, 503);
    }
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ ok: false, error: message }, 500);
  }
});

app.get('/status/:name', async c => {
  const name = c.req.param('name');
  const key = process.env.RANDOMNESS_ENV_VAR;
  if (!key) {
    return c.json({ ok: false, error: 'missing RANDOMNESS_ENV_VAR' }, 500);
  }
  const cache = getCache({ namespace: 'schedules' });
  const result = await cache.get(`${key}:${name}`);
  if (!result) {
    return c.json({ ok: false, ran: false }, 404);
  }
  return c.json({ ok: true, ran: true, result });
});

export default app;
