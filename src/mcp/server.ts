import { randomUUID } from 'node:crypto';
import * as http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Proposal } from '../core/proposal';

export interface ProposalHandler {
  handle(proposal: Proposal, signal: AbortSignal): Promise<string>;
}

export interface StartMcpServerOptions {
  port: number;
  handler: ProposalHandler;
  /** Interval between progress notifications while a tool call waits. Default 10 s. */
  progressIntervalMs?: number;
}

export interface RunningMcpServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const NEW_FILE_DESCRIPTION =
  'Create a new file. The developer must retype it by hand in ClaudeType before it is written. Blocks until they finish or reject. Paths are relative to the workspace root.';
const EDIT_DESCRIPTION =
  'Edit an existing file by exact text replacement; each old_text must match exactly once. The developer must retype the changed lines by hand before the edit is written. Blocks until they finish or reject.';
// Sent at connect time; Claude Code puts it in the agent's system prompt. Without it, agents whose
// Write/Edit tools are denied don't connect these tools with writing files and fall back to the shell.
const SERVER_INSTRUCTIONS =
  'ClaudeType is how files get written in this workspace. Built-in Write/Edit tools are disabled on purpose: to create a file call propose_new_file, to change a file call propose_edit. The developer retypes each proposal by hand, so a call can take minutes; wait for its result. Do not create or modify files through shell commands.';

type ToolExtra = {
  signal: AbortSignal;
  sessionId?: string;
  requestId: string | number;
  _meta?: { progressToken?: string | number };
  sendNotification: (n: {
    method: 'notifications/progress';
    params: { progressToken: string | number; progress: number };
  }) => Promise<void>;
};

export async function startMcpServer(opts: StartMcpServerOptions): Promise<RunningMcpServer> {
  const progressIntervalMs = opts.progressIntervalMs ?? 10_000;
  const transports = new Map<string, StreamableHTTPServerTransport>();
  // Aborted when the HTTP response carrying a request closes before it finished
  // (client dropped the connection). Keyed by session id + JSON-RPC id.
  const disconnects = new Map<string, AbortController>();
  const requestKey = (sessionId: string | undefined, id: unknown) => `${sessionId}\u0000${JSON.stringify(id)}`;
  let port = 0;

  async function runTool(proposal: Proposal, extra: ToolExtra) {
    const dropped = disconnects.get(requestKey(extra.sessionId, extra.requestId));
    const signal = dropped ? AbortSignal.any([extra.signal, dropped.signal]) : extra.signal;
    const progressToken = extra._meta?.progressToken;
    let timer: ReturnType<typeof setInterval> | undefined;
    if (progressToken !== undefined) {
      let progress = 0;
      timer = setInterval(() => {
        progress++;
        extra
          .sendNotification({ method: 'notifications/progress', params: { progressToken, progress } })
          .catch(() => {});
      }, progressIntervalMs);
    }
    try {
      const text = await opts.handler.handle(proposal, signal);
      return { content: [{ type: 'text' as const, text }] };
    } finally {
      if (timer) {
        clearInterval(timer);
      }
    }
  }

  function createMcpServer(): McpServer {
    const server = new McpServer({ name: 'claudetype', version: '0.0.1' }, { instructions: SERVER_INSTRUCTIONS });
    server.registerTool(
      'propose_new_file',
      { description: NEW_FILE_DESCRIPTION, inputSchema: { path: z.string(), content: z.string() } },
      (args, extra) => runTool({ kind: 'create', path: args.path, content: args.content }, extra as ToolExtra),
    );
    server.registerTool(
      'propose_edit',
      {
        description: EDIT_DESCRIPTION,
        inputSchema: {
          path: z.string(),
          edits: z.array(z.object({ old_text: z.string(), new_text: z.string() })).min(1),
        },
      },
      (args, extra) =>
        runTool(
          {
            kind: 'edit',
            path: args.path,
            edits: args.edits.map((e) => ({ oldText: e.old_text, newText: e.new_text })),
          },
          extra as ToolExtra,
        ),
    );
    return server;
  }

  function sendJsonError(res: http.ServerResponse, status: number, code: number, message: string) {
    if (res.headersSent) {
      return;
    }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
  }

  function readBody(req: http.IncomingMessage): Promise<string | undefined> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          resolve(undefined);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function trackDisconnects(sessionId: string, body: unknown, res: http.ServerResponse) {
    const messages = Array.isArray(body) ? body : [body];
    const keys: string[] = [];
    const controller = new AbortController();
    for (const m of messages) {
      if (m && typeof m === 'object' && 'method' in m && 'id' in m) {
        const key = requestKey(sessionId, (m as { id: unknown }).id);
        disconnects.set(key, controller);
        keys.push(key);
      }
    }
    if (keys.length === 0) {
      return;
    }
    res.on('close', () => {
      if (!res.writableFinished) {
        controller.abort(new Error('Client disconnected'));
      }
      for (const key of keys) {
        if (disconnects.get(key) === controller) {
          disconnects.delete(key);
        }
      }
    });
  }

  async function handlePost(req: http.IncomingMessage, res: http.ServerResponse, sessionId: string | undefined) {
    const text = await readBody(req);
    if (text === undefined) {
      return sendJsonError(res, 413, -32600, 'Request body too large');
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return sendJsonError(res, 400, -32700, 'Parse error');
    }

    if (sessionId !== undefined) {
      const transport = transports.get(sessionId);
      if (!transport) {
        return sendJsonError(res, 404, -32001, 'Session not found');
      }
      trackDisconnects(sessionId, body, res);
      return transport.handleRequest(req, res, body);
    }

    if (!isInitializeRequest(body)) {
      return sendJsonError(res, 400, -32000, 'Bad Request: No valid session ID provided');
    }
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableDnsRebindingProtection: true,
      allowedHosts: [`${HOST}:${port}`, `localhost:${port}`],
      onsessioninitialized: (id) => {
        transports.set(id, transport);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId !== undefined) {
        transports.delete(transport.sessionId);
      }
    };
    await createMcpServer().connect(transport);
    return transport.handleRequest(req, res, body);
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    const header = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(header) ? header[0] : header;

    if (req.method === 'POST') {
      return handlePost(req, res, sessionId);
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      if (sessionId === undefined) {
        return sendJsonError(res, 400, -32000, 'Bad Request: No valid session ID provided');
      }
      const transport = transports.get(sessionId);
      if (!transport) {
        return sendJsonError(res, 404, -32001, 'Session not found');
      }
      return transport.handleRequest(req, res);
    }
    res.writeHead(405, { allow: 'GET, POST, DELETE' }).end();
  }

  const httpServer = http.createServer((req, res) => {
    handle(req, res).catch(() => sendJsonError(res, 500, -32603, 'Internal server error'));
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    httpServer.once('error', onError);
    httpServer.listen(opts.port, HOST, () => {
      httpServer.off('error', onError);
      resolve();
    });
  });
  port = (httpServer.address() as { port: number }).port;

  return {
    port,
    url: `http://${HOST}:${port}/mcp`,
    async close() {
      const open = [...transports.values()];
      transports.clear();
      await Promise.allSettled(open.map((t) => t.close()));
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
