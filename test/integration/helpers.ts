import * as vscode from 'vscode';
import type { ClaudeTypeApi } from '../../src/extension';

export async function activateExtension(): Promise<ClaudeTypeApi> {
  const ext = vscode.extensions.getExtension<ClaudeTypeApi | undefined>('claudetype.claudetype');
  if (!ext) { throw new Error('extension claudetype.claudetype not found'); }
  const api = await ext.activate();
  if (!api) { throw new Error('extension did not return its API'); }
  return api;
}

export async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) { throw new Error('timed out waiting for condition'); }
    await new Promise(r => setTimeout(r, 20));
  }
}
