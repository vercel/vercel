const assert = require('assert/strict');

module.exports = async ({ deploymentUrl, fetch }) => {
  const base = `https://${deploymentUrl}/adapter-base`;
  const request = (path, options) => fetch(`${base}${path}`, options);
  const native = async (path, id, options) => {
    const response = await request(path, options);
    assert.equal(response.status, 201, path);
    assert.equal(response.headers.get('x-native-route'), 'yes');
    const data = await response.json();
    assert.equal(data.id, id, path);
    assert.equal(data.proxy, '1', 'proxy must execute exactly once');
    assert.equal(data.dependency, '00000000-0000-0000-0000-000000000000');
    assert.equal(data.transitive, 'transitive source');
    assert.equal(data.sibling, 'sibling source');
    assert.equal(data.embedded, 'embedded source');
    assert.equal(data.requestURI, `/adapter-base${path}`);
    const queryStart = path.indexOf('?');
    assert.equal(data.path, `/adapter-base${path.split('?')[0]}`);
    assert.equal(data.query, queryStart < 0 ? '' : path.slice(queryStart + 1));
    return { response, data };
  };

  const { response: direct } = await native(
    '/native/direct?keep=one',
    'direct'
  );
  assert.equal(direct.headers.get('x-from-config'), 'yes');
  await native('/native/a%2Fb?key=one&key=two', 'a/b');
  await native('/native/old?nxtPid=forged', 'old');

  const { response: post, data } = await native(
    '/native/post?keep=one',
    'post',
    {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'source deployment body',
    }
  );
  assert.equal(data.method, 'POST');
  assert.equal(data.body, 'source deployment body');
  const cookies = post.headers.raw()['set-cookie'] || [];
  assert(cookies.some(value => value.startsWith('first=1;')));
  assert(cookies.some(value => value.startsWith('second=2;')));

  const head = await request('/native/head', { method: 'HEAD' });
  assert.equal(head.status, 201);
  assert.equal(head.headers.get('x-native-route'), 'yes');
  assert.equal(await head.text(), '');
  const options = await request('/native/options', { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  assert.deepEqual(options.headers.get('allow').split(/,\s*/).sort(), [
    'GET',
    'HEAD',
    'OPTIONS',
    'POST',
  ]);
  assert.equal(
    (await request('/native/delete', { method: 'DELETE' })).status,
    405
  );

  const node = await request('/js');
  assert.equal(node.status, 200);
  assert.deepEqual(await node.json(), { runtime: 'node' });
  const page = await request('');
  assert.equal(page.status, 200);
  assert((await page.text()).includes('Mixed Go and Node.js deployment'));

  const neighborGo = await request('/routing/123/data.segments/piece.txt');
  assert.equal(neighborGo.status, 200);
  assert.deepEqual(await neighborGo.json(), {
    runtime: 'neighbor-go',
    id: '123',
    slug: 'piece.txt',
  });
  // Preserve the existing Node branch's precedence for segment-prefetch URLs.
  const segment = await request('/routing/123/data.segments/piece.segment.rsc');
  assert.equal(segment.status, 200);
  assert.deepEqual(await segment.json(), { runtime: 'neighbor-node' });
  const neighborNode = await request('/routing/123/data');
  assert.equal(neighborNode.status, 200);
  assert.deepEqual(await neighborNode.json(), { runtime: 'neighbor-node' });
};
