import * as path from 'path';
import * as vscode from 'vscode';
import { detectEol, normalizeEol, withEol } from '../core/eol';
import { applyEdits, Proposal } from '../core/proposal';
import { buildDisplay, TypingModel } from '../core/typingModel';
import type { ProposalHandler } from '../mcp/server';
import { TypingController } from './typingController';

const REJECTED = 'rejected by developer';
const AGENT_STOPPED = 'ClaudeType: the agent stopped waiting; session closed.';

interface QueueItem {
  proposal: Proposal;
  signal: AbortSignal;
  resolve: (text: string) => void;
  onAbort: () => void;
}

interface Target { uri: vscode.Uri; rel: string }

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const n = path.normalize(p);
    return process.platform === 'win32' ? n.toLowerCase() : n;
  };
  return norm(a) === norm(b);
}

/** UTF-8 decode that keeps a BOM as U+FEFF, so it round-trips on write. */
function decode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('utf8');
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Runs proposals one at a time in arrival order: validates each, opens a typing session for it,
 * and writes the proposed text to disk once the developer has typed it.
 */
export class SessionManager implements ProposalHandler, vscode.Disposable {
  private queue: QueueItem[] = [];
  private running = false;
  private disposed = false;
  private current: TypingController | undefined;

  constructor(private readonly workspaceRoot: vscode.Uri) {}

  /** The open typing session, if any. There is never more than one. */
  get active(): TypingController | undefined { return this.current; }

  /** Proposals waiting behind the active one. */
  get queueLength(): number { return this.queue.length; }

  handle(proposal: Proposal, signal: AbortSignal): Promise<string> {
    if (this.disposed || signal.aborted) { return Promise.resolve(REJECTED); }
    return new Promise(resolve => {
      const item: QueueItem = {
        proposal,
        signal,
        resolve,
        onAbort: () => {
          // The agent has gone while waiting in line; drop it.
          const i = this.queue.indexOf(item);
          if (i !== -1) { this.queue.splice(i, 1); resolve(REJECTED); }
        },
      };
      signal.addEventListener('abort', item.onAbort, { once: true });
      this.queue.push(item);
      void this.pump();
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const item of this.queue.splice(0)) {
      item.signal.removeEventListener('abort', item.onAbort);
      item.resolve(REJECTED);
    }
    this.current?.cancel();
  }

  private async pump(): Promise<void> {
    if (this.running) { return; }
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()!;
        item.signal.removeEventListener('abort', item.onAbort);
        let result: string;
        try {
          result = await this.run(item.proposal, item.signal);
        } catch (e) {
          result = `error: ${message(e)}`;
        }
        item.resolve(result);
      }
    } finally {
      this.running = false;
    }
  }

  private async run(proposal: Proposal, signal: AbortSignal): Promise<string> {
    if (signal.aborted) { return REJECTED; }
    const target = this.resolveTarget(proposal.path);
    if (!target) { return `error: ${proposal.path} is outside the workspace`; }
    const { uri, rel } = target;
    if (this.isDirtyInEditor(uri)) {
      return `error: ${rel} has unsaved changes in the editor; ask the developer to save it`;
    }
    const bytes = await this.readBytes(uri);
    const existing = bytes === undefined ? undefined : decode(bytes);
    let snapshot: string;
    let proposedLF: string;
    if (proposal.kind === 'create') {
      if (existing !== undefined) { return `error: ${rel} already exists; use propose_edit`; }
      snapshot = '';
      proposedLF = normalizeEol(proposal.content);
    } else {
      if (existing === undefined) { return `error: ${rel} does not exist; use propose_new_file`; }
      // Decoding replaced invalid bytes (e.g. Latin-1); writing back would silently re-encode the file.
      if (!Buffer.from(existing, 'utf8').equals(Buffer.from(bytes!))) {
        return `error: ${rel} is not UTF-8; ClaudeType only edits UTF-8 files`;
      }
      const applied = applyEdits(existing, proposal.edits);
      if (!applied.ok) { return `error: ${rel}: ${applied.error}`; }
      snapshot = existing;
      proposedLF = applied.text;
      // Nothing would change: no session needed.
      if (proposedLF === normalizeEol(snapshot)) { return `applied: ${rel}`; }
    }
    if (signal.aborted) { return REJECTED; }

    const model = new TypingModel(buildDisplay(normalizeEol(snapshot), proposedLF));
    const controller = await TypingController.open(model, uri.fsPath);
    this.current = controller;
    const onAbort = () => {
      void vscode.window.showInformationMessage(AGENT_STOPPED);
      controller.cancel();
    };
    let outcome;
    try {
      if (signal.aborted) { onAbort(); } else { signal.addEventListener('abort', onAbort, { once: true }); }
      outcome = await controller.done;
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.current = undefined;
    }
    if (outcome !== 'completed') { return REJECTED; }

    const now = await this.readRaw(uri);
    // Unsaved edits in an editor count as a change too: writing to disk would clobber them.
    const changed = this.isDirtyInEditor(uri)
      || (proposal.kind === 'create' ? now !== undefined : now !== snapshot);
    if (changed) {
      return `rejected: ${rel} changed while you were waiting; read it again and propose a new edit`;
    }
    try {
      if (proposal.kind === 'create') {
        await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(uri.fsPath)));
      }
      await vscode.workspace.fs.writeFile(uri, Buffer.from(withEol(proposedLF, detectEol(snapshot)), 'utf8'));
    } catch (e) {
      return `error: ${rel}: ${message(e)}`;
    }
    return `applied: ${rel}`;
  }

  /** Resolves `p` against the workspace root; undefined if it lands outside it (or on the root itself). */
  private resolveTarget(p: string): Target | undefined {
    const root = this.workspaceRoot.fsPath;
    const abs = path.resolve(root, p);
    const rel = path.relative(root, abs);
    if (rel === '' || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) {
      return undefined;
    }
    return { uri: vscode.Uri.file(abs), rel: rel.split(path.sep).join('/') };
  }

  private isDirtyInEditor(uri: vscode.Uri): boolean {
    return vscode.workspace.textDocuments.some(
      d => d.isDirty && d.uri.scheme === 'file' && samePath(d.uri.fsPath, uri.fsPath));
  }

  /** The file's raw text (EOLs and BOM preserved), or undefined if it does not exist. */
  private async readRaw(uri: vscode.Uri): Promise<string | undefined> {
    const bytes = await this.readBytes(uri);
    return bytes === undefined ? undefined : decode(bytes);
  }

  /** The file's bytes, or undefined if it does not exist. */
  private async readBytes(uri: vscode.Uri): Promise<Uint8Array | undefined> {
    try {
      return await vscode.workspace.fs.readFile(uri);
    } catch (e) {
      if (e instanceof vscode.FileSystemError && e.code === 'FileNotFound') { return undefined; }
      throw e;
    }
  }
}
