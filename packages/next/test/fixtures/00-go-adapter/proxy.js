import { NextResponse } from 'next/server';

export function proxy(request) {
  const headers = new Headers(request.headers);
  headers.set(
    'x-proxy-count',
    String(Number(headers.get('x-proxy-count') || 0) + 1)
  );
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ['/native/:path*'],
};
