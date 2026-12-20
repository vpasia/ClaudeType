import * as vscode from 'vscode';
import { portForWorkspace } from './core/port';
import { RunningMcpServer, startMcpServer } from './mcp/server';
import { SessionManager } from './session/sessionManager';
import { registerSessionCommands } from './session/typingController';

/** Returned from `activate`; used by the integration tests. */
export interface ClaudeTypeApi {
  sessionManager: SessionManager;
  serverUrl: string;
}

let server: RunningMcpServer | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<ClaudeTypeApi | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) { return undefined; }

  const sessionManager = new SessionManager(folder.uri);
  context.subscriptions.push(sessionManager, ...registerSessionCommands(() => sessionManager.active));

  const configured = vscode.workspace.getConfiguration('claudetype').get<number>('port', 0);
  const port = configured > 0 ? configured : portForWorkspace(folder.uri.fsPath);
  try {
    server = await startMcpServer({ port, handler: sessionManager });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      void vscode.window.showErrorMessage(
        `ClaudeType: port ${port} is already in use. Set "claudetype.port" to a free port and reload the window.`);
    } else {
      void vscode.window.showErrorMessage(`ClaudeType: could not start the MCP server: ${(e as Error).message}`);
    }
    return undefined;
  }
  return { sessionManager, serverUrl: server.url };
}

export async function deactivate(): Promise<void> {
  const running = server;
  server = undefined;
  await running?.close();
}
