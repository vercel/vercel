import { NotOk } from './error.js';

export async function fetchApi(opts: {
  token: string;
  endpoint: string;
  method?: string;
  body?: string;
}): Promise<unknown> {
  const response = await fetch(`https://vercel.com/api${opts.endpoint}`, {
    method: opts.method,
    body: opts.body,
    headers: {
      Authorization: `Bearer ${opts.token}`,
      'Content-Type': 'application/json',
    },
  });
  if (!response.ok) {
    let message = await response.text();

    try {
      const { error } = JSON.parse(message);
      message = `${error.code.toUpperCase()}: ${error.message}`;
    } catch {}

    throw new NotOk({
      responseText: message,
      statusCode: response.status,
    });
  }
  return (await response.json()) as unknown;
}
