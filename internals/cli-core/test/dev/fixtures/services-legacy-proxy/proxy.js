export default function proxy(request) {
  const url = new URL(request.url);

  if (
    url.pathname.startsWith('/private') &&
    request.headers.get('authorization') !== 'Bearer letmein'
  ) {
    return new Response('denied by proxy', { status: 401 });
  }

  if (url.pathname === '/to-api') {
    return new Response(null, {
      headers: { 'x-middleware-rewrite': '/api/from-proxy?via=proxy' },
    });
  }

  // Same as `next({ request: { headers } })` from `@vercel/functions`.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-proxy-checked', '1');
  const headers = new Headers({ 'x-middleware-next': '1' });
  for (const [key, value] of requestHeaders) {
    headers.set(`x-middleware-request-${key}`, value);
  }
  headers.set(
    'x-middleware-override-headers',
    [...requestHeaders.keys()].join(',')
  );
  return new Response(null, { headers });
}
