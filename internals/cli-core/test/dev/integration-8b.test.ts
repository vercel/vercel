import { Readable } from 'stream';
import { fixture, testFixture, validateResponseHeaders } from './utils';
import nodeFetch from '../../src/util/fetch';

describe('[vercel dev] Multi-service with experimentalServices', () => {
  test('[vercel dev] explicit config with Next.js + 2 Python services', async () => {
    const dir = fixture('services-explicit-config');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_SERVICES: '1',
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      // FastAPI service
      const fastapiRes = await nodeFetch(
        `http://localhost:${port}/api/fastapi/`
      );
      expect(fastapiRes.status).toBe(200);
      const fastapiJson = await fastapiRes.json();
      expect(fastapiJson).toHaveProperty('framework', 'fastapi');
      expect(fastapiJson).toHaveProperty('service', 'service-fastapi');

      // Flask service
      const flaskRes = await nodeFetch(`http://localhost:${port}/api/flask/`);
      expect(flaskRes.status).toBe(200);
      const flaskJson = await flaskRes.json();
      expect(flaskJson).toHaveProperty('framework', 'flask');
      expect(flaskJson).toHaveProperty('service', 'service-flask');

      // Next.js frontend
      const frontendRes = await nodeFetch(`http://localhost:${port}/`);
      expect(frontendRes.status).toBe(200);
      const frontendHtml = await frontendRes.text();
      expect(frontendHtml).toContain('Frontend - Explicit Config (Next.js)');
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] Multi-service with experimentalServicesV2', () => {
  test('[vercel dev] service routing with a pyproject Python entrypoint', async () => {
    const dir = fixture('services-v2-frontend-backend');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      // /api/:path + headers rule
      const noPath = await nodeFetch(
        `http://localhost:${port}/api/echo?foo=bar`
      );
      validateResponseHeaders(noPath);
      expect(noPath.status).toBe(200);
      expect(noPath.headers.get('x-backend-service')).toBe('backend');
      const noPathJson = await noPath.json();
      expect(noPathJson).toMatchObject({
        service: 'backend',
        received_path: '/api/echo',
        received_query: 'foo=bar',
      });

      // /svc/:path top-level + header rule because of per-service /api/(.*)
      const withPath = await nodeFetch(`http://localhost:${port}/svc/echo`);
      validateResponseHeaders(withPath);
      expect(withPath.headers.get('x-backend-service')).toBe('backend');
      const withPathJson = await withPath.json();
      expect(withPathJson).toHaveProperty('received_path', '/svc/echo');

      // per-service rewrites are applied to the proxied path
      const stripped = await nodeFetch(
        `http://localhost:${port}/api/strip/echo?foo=bar`
      );
      validateResponseHeaders(stripped);
      expect(stripped.status).toBe(200);
      expect(stripped.headers.get('x-backend-service')).toBe('backend');
      const strippedJson = await stripped.json();
      expect(strippedJson).toMatchObject({
        service: 'backend',
        received_path: '/echo',
        received_query: 'foo=bar',
      });

      // top-level + per-service rewrites redirect
      const redirect = await nodeFetch(`http://localhost:${port}/api/old`, {
        redirect: 'manual',
      });
      expect(redirect.status).toBe(308);
      expect(redirect.headers.get('location')).toBe('/api/new');

      // top-level + per-service routes redirect
      const routeRedirect = await nodeFetch(
        `http://localhost:${port}/api/legacy`,
        { redirect: 'manual' }
      );
      expect(routeRedirect.status).toBe(308);
      expect(routeRedirect.headers.get('location')).toBe('/api/new');

      // top-level rule for /svc + per-service rewrites redirect for /api/
      const pathRedirect = await nodeFetch(`http://localhost:${port}/svc/old`, {
        redirect: 'manual',
      });
      expect(pathRedirect.status).toBe(308);
      expect(pathRedirect.headers.get('location')).toBe('/api/new');

      // route transforms
      const transformed = await nodeFetch(
        `http://localhost:${port}/transform/echo?foo=bar`
      );
      validateResponseHeaders(transformed);
      expect(transformed.status).toBe(200);
      expect(transformed.headers.get('x-resp-injected')).toBe('resp');
      expect(transformed.headers.get('x-overridden')).toBe('overridden');
      // a transform declared on the service-marker route is a marker-only
      // handoff in the proxy and must not be applied here either
      expect(transformed.headers.get('x-marker-should-not-apply')).toBeNull();
      const transformedJson = await transformed.json();
      expect(transformedJson).toMatchObject({
        service: 'backend',
        received_path: '/api/echo',
        received_x_injected: 'hdr',
      });
      expect(transformedJson.received_query).toContain('foo=bar');
      expect(transformedJson.received_query).toContain('injected=yes');

      // a non-redirect status route (410) proceeds past the transform step, so
      // its own `response.headers` transform DOES apply — the proxy's
      // handle_status only finishes routing for redirects.
      const gone = await nodeFetch(`http://localhost:${port}/gone`);
      expect(gone.status).toBe(410);
      expect(gone.headers.get('x-gone-resp')).toBe('1');

      // a redirect route, by contrast, exits before its own transforms run.
      const oldRedirect = await nodeFetch(`http://localhost:${port}/old`, {
        redirect: 'manual',
      });
      expect(oldRedirect.status).toBe(308);
      expect(oldRedirect.headers.get('location')).toBe('/new');
      expect(oldRedirect.headers.get('x-should-not-apply')).toBeNull();

      // a `request.path` transform declared directly on a service rewrite is a
      // no-op
      const markerNoop = await nodeFetch(`http://localhost:${port}/rw/echo`);
      validateResponseHeaders(markerNoop);
      expect(markerNoop.status).toBe(200);
      const markerNoopJson = await markerNoop.json();
      expect(markerNoopJson).toMatchObject({
        service: 'backend',
        received_path: '/rw/echo',
      });

      // frontend handler
      const frontend = await nodeFetch(`http://localhost:${port}/`);
      validateResponseHeaders(frontend);
      const frontendHtml = await frontend.text();
      expect(frontendHtml).toContain('Frontend in frontend/ directory');
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] experimentalServicesV2 service bindings', () => {
  test('[vercel dev] bindings for different runtime services', async () => {
    const dir = fixture('services-v2-bindings');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      // Each binding env var is injected as a local URL base with no trailing slash.
      const info = await nodeFetch(`http://localhost:${port}/binding-info`);
      expect(info.status).toBe(200);
      const infoJson = await info.json();
      expect(infoJson.node_api_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(infoJson.py_api_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(infoJson.go_api_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(infoJson.ruby_api_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      // The gateway reaches each internal service (one per runtime) through its
      // binding. None of the targets are publicly routed.
      const nodeRes = await nodeFetch(`http://localhost:${port}/call/node`);
      expect(nodeRes.status).toBe(200);
      expect((await nodeRes.text()).trim()).toBe('node_api: ok');

      const pyRes = await nodeFetch(`http://localhost:${port}/call/py`);
      expect(pyRes.status).toBe(200);
      expect(await pyRes.json()).toMatchObject({ service: 'py_api', ok: true });

      const goRes = await nodeFetch(`http://localhost:${port}/call/go`);
      expect(goRes.status).toBe(200);
      expect((await goRes.text()).trim()).toBe('go_api: pong');

      const rubyRes = await nodeFetch(`http://localhost:${port}/call/ruby`);
      expect(rubyRes.status).toBe(200);
      expect((await rubyRes.text()).trim()).toBe('ruby_api: ok');
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] services with a top-level proxy', () => {
  test('[vercel dev] proxy runs ahead of service rewrites', async () => {
    const dir = fixture('services-proxy');
    const { dev, port, readyResolver } = await testFixture(dir, {}, [
      '--local',
    ]);

    try {
      await readyResolver;

      // The proxy responds directly for its own path.
      const proxied = await nodeFetch(`http://localhost:${port}/from-proxy`);
      expect(proxied.status).toBe(200);
      expect(await proxied.text()).toBe('hi from proxy');

      // Everything else falls through the proxy to the routed service.
      const web = await nodeFetch(`http://localhost:${port}/`);
      expect(web.status).toBe(200);
      expect(await web.text()).toBe('web: /');

      const webPath = await nodeFetch(`http://localhost:${port}/some/path`);
      expect(webPath.status).toBe(200);
      expect(await webPath.text()).toBe('web: /some/path');
    } finally {
      await dev.kill();
    }
  });

  test('[vercel dev] proxy runs ahead of experimentalServices route prefixes', async () => {
    const dir = fixture('services-legacy-proxy');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_SERVICES: '1',
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      // The proxy denies a request under the service mounted at `/`.
      const denied = await nodeFetch(`http://localhost:${port}/private/data`);
      expect(denied.status).toBe(401);
      expect(await denied.text()).toBe('denied by proxy');

      const allowed = await nodeFetch(`http://localhost:${port}/private/data`, {
        headers: { authorization: 'Bearer letmein' },
      });
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual({
        service: 'web',
        path: '/private/data',
        query: '',
        proxyChecked: '1',
        body: '',
      });

      // A streamed (chunked) body goes through the proxy too.
      const streamedDenied = await nodeFetch(
        `http://localhost:${port}/private/upload`,
        { method: 'POST', body: Readable.from(['hello ', 'world']) }
      );
      expect(streamedDenied.status).toBe(401);

      const streamed = await nodeFetch(
        `http://localhost:${port}/private/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer letmein' },
          body: Readable.from(['hello ', 'world']),
        }
      );
      expect(streamed.status).toBe(200);
      expect(await streamed.json()).toMatchObject({
        service: 'web',
        path: '/private/upload',
        proxyChecked: '1',
        body: 'hello world',
      });

      // Request headers the proxy adds reach the service under its prefix.
      const api = await nodeFetch(`http://localhost:${port}/api/items`);
      expect(api.status).toBe(200);
      expect(await api.json()).toMatchObject({
        service: 'api',
        proxyChecked: '1',
      });

      // A proxy rewrite picks the service that owns the rewritten path. Like a
      // rewritten function, the service gets the original path and the
      // rewrite's query.
      const rewritten = await nodeFetch(`http://localhost:${port}/to-api`);
      expect(rewritten.status).toBe(200);
      expect(await rewritten.json()).toMatchObject({
        service: 'api',
        path: '/to-api',
        query: 'via=proxy',
      });
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] Python proxy', () => {
  test('[vercel dev] proxy only runs on paths matching its `matcher`', async () => {
    const dir = fixture('python-proxy-matchers');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      { skipNpmInstall: true, env: { VERCEL_PYTHON_PROXY: '1' } },
      ['--local']
    );

    try {
      await readyResolver;

      // Matching paths are handled by the proxy.
      for (const path of ['/about/page', '/dashboard/home']) {
        const res = await nodeFetch(`http://localhost:${port}${path}`);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(`hi from proxy: ${path}`);
      }

      // Non-matching paths skip the proxy.
      const index = await nodeFetch(`http://localhost:${port}/`);
      expect(index.status).toBe(200);
      expect((await index.text()).trim()).toBe('index');

      const missing = await nodeFetch(`http://localhost:${port}/another`);
      expect(missing.status).toBe(404);
    } finally {
      await dev.kill();
    }
  });
});
