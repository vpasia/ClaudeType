import { afterEach, expect, test, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startMcpServer, type ProposalHandler } from '../../src/mcp/server';


const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!().catch(() => {});
  }
});

async function setup(handler: ProposalHandler, extra: { progressIntervalMs?: number } = {}) {
  const server = await startMcpServer({ port: 0, handler, ...extra });
  cleanups.push(() => server.close());
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
  cleanups.push(() => client.close());
  return { server, client };
}

function deferredHandler() {
  let release!: (s: string) => void;
  let signal!: AbortSignal;
  const handle = vi.fn((_p: unknown, s: AbortSignal) => {
    signal = s;
    return new Promise<string>((r) => (release = r));
  });
  return {
    handler: { handle } as ProposalHandler & { handle: typeof handle },
    release: (s: string) => release(s),
    signal: () => signal,
  };
}

test('lists both tools', async () => {
  const { client } = await setup({ handle: async () => 'x' });
  expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['propose_edit', 'propose_new_file']);
});

test('tells the agent at connect time that ClaudeType is how files get written', async () => {
  const { client } = await setup({ handle: async () => 'x' });
  const instructions = client.getInstructions() ?? '';
  expect(instructions).toContain('propose_new_file');
  expect(instructions).toContain('propose_edit');
  expect(instructions).toContain('shell');
});

test('blocks until handler resolves and maps edit arguments', async () => {
  const d = deferredHandler();
  const { client } = await setup(d.handler);
  let settled = false;
  const call = client
    .callTool({ name: 'propose_edit', arguments: { path: 'a.ts', edits: [{ old_text: 'x', new_text: 'y' }] } })
    .finally(() => (settled = true));
  await vi.waitFor(() => expect(d.handler.handle).toHaveBeenCalled());
  expect(d.handler.handle.mock.calls[0][0]).toEqual({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'x', newText: 'y' }] });
  await new Promise((r) => setTimeout(r, 50));
  expect(settled).toBe(false);
  d.release('applied: a.ts');
  expect((await call).content).toEqual([{ type: 'text', text: 'applied: a.ts' }]);
});

test('maps new file arguments', async () => {
  const handle = vi.fn(async (_p: unknown, _s: AbortSignal) => 'created: b.ts');
  const { client } = await setup({ handle });
  const res = await client.callTool({ name: 'propose_new_file', arguments: { path: 'b.ts', content: 'hi\n' } });
  expect(handle.mock.calls[0][0]).toEqual({ kind: 'create', path: 'b.ts', content: 'hi\n' });
  expect(res.content).toEqual([{ type: 'text', text: 'created: b.ts' }]);
});

test('rejects propose_edit with no edits', async () => {
  const handle = vi.fn(async (_p: unknown, _s: AbortSignal) => 'nope');
  const { client } = await setup({ handle });
  const res = await client.callTool({ name: 'propose_edit', arguments: { path: 'a.ts', edits: [] } });
  expect(res.isError).toBe(true);
  expect(handle).not.toHaveBeenCalled();
});

test('client abort (notifications/cancelled) fires the handler signal', async () => {
  const d = deferredHandler();
  const { client } = await setup(d.handler);
  const ac = new AbortController();
  const call = client.callTool({ name: 'propose_new_file', arguments: { path: 'a', content: 'b' } }, undefined, {
    signal: ac.signal,
  });
  await vi.waitFor(() => expect(d.handler.handle).toHaveBeenCalled());
  expect(d.signal().aborted).toBe(false);
  ac.abort();
  await expect(call).rejects.toThrow();
  await vi.waitFor(() => expect(d.signal().aborted).toBe(true));
});

test('dropped HTTP connection fires the handler signal', async () => {
  const d = deferredHandler();
  const { server, client } = await setup(d.handler);
  const sessionId = (client.transport as StreamableHTTPClientTransport).sessionId!;
  const ac = new AbortController();
  const res = await fetch(server.url, {
    method: 'POST',
    signal: ac.signal,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'propose_new_file', arguments: { path: 'a', content: 'b' } },
    }),
  });
  expect(res.status).toBe(200);
  await vi.waitFor(() => expect(d.handler.handle).toHaveBeenCalled());
  expect(d.signal().aborted).toBe(false);
  ac.abort();
  await vi.waitFor(() => expect(d.signal().aborted).toBe(true));
});

test('sends progress notifications only while waiting', async () => {
  const d = deferredHandler();
  const { client } = await setup(d.handler, { progressIntervalMs: 20 });
  const progress: number[] = [];
  const call = client.callTool({ name: 'propose_new_file', arguments: { path: 'a', content: 'b' } }, undefined, {
    onprogress: (p) => progress.push(p.progress),
  });
  await vi.waitFor(() => expect(progress.length).toBeGreaterThanOrEqual(2));
  expect(progress.slice(0, 2)).toEqual([1, 2]);
  d.release('done');
  await call;
  const count = progress.length;
  await new Promise((r) => setTimeout(r, 80));
  expect(progress.length).toBe(count);
});

test('binds loopback only', async () => {
  const { server } = await setup({ handle: async () => 'x' });
  expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  expect(server.url).toBe(`http://127.0.0.1:${server.port}/mcp`);
});

test('rejects with EADDRINUSE when the port is taken', async () => {
  const { server } = await setup({ handle: async () => 'x' });
  await expect(startMcpServer({ port: server.port, handler: { handle: async () => 'x' } })).rejects.toMatchObject({
    code: 'EADDRINUSE',
  });
});
