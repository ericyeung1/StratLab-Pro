import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { callLiterouteCompletion } from '../../server/literouteClient.ts';

test('Literouter mock: all 3 aliases + 403 alias_not_allowed fallback', async () => {
  const seenModels: string[] = [];
  const seenHeaders: Array<http.IncomingHttpHeaders> = [];

  const server = http.createServer(async (req, res) => {
    seenHeaders.push(req.headers);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenModels.push(body.model);

    if (body.model === 'fast-research' && seenModels.filter((m) => m === 'fast-research').length === 2) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'alias_not_allowed', message: 'Alias not allowed' } }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': String(req.headers['x-request-id'] || '') });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: `ok:${body.model}` } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      })
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  process.env.LITEROUTE_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
  process.env.LITEROUTE_SERVICE_KEY = 'lgw_test_key';

  try {
    for (const alias of ['research-assistant', 'strategy-drafter', 'fast-research'] as const) {
      const r = await callLiterouteCompletion({
        alias,
        temperature: 0.2,
        messages: [{ role: 'user', content: 'hi' }],
        userAttribution: { id: 1, role: 'admin' },
      });
      assert.equal(r.content, `ok:${alias}`);
    }

    // Trigger 403 alias_not_allowed on fast-research -> should retry once with research-assistant
    const fallback = await callLiterouteCompletion({
      alias: 'fast-research',
      temperature: 0.2,
      messages: [{ role: 'user', content: 'hi' }],
      userAttribution: { id: 1, role: 'admin' },
    });
    assert.equal(fallback.content, 'ok:research-assistant');
    assert.ok(seenHeaders[0]['x-app-user-id']);
    assert.ok(seenHeaders[0]['x-request-id']);
  } finally {
    server.close();
  }
});
