import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OffsetRange, TypingModel } from '../core/typingModel';

export type ControllerOutcome = 'completed' | 'cancelled' | 'closed';

const CONTEXT_KEY = 'claudetype.typing';

// Controllers whose session is still open. The `type` override is registered while this is non-empty.
const live = new Set<TypingController>();
let typeOverride: vscode.Disposable | undefined;

function controllerFor(doc: vscode.TextDocument | undefined): TypingController | undefined {
  if (!doc) { return undefined; }
  for (const c of live) { if (c.document === doc) { return c; } }
  return undefined;
}

function updateContext(): void {
  const active = controllerFor(vscode.window.activeTextEditor?.document) !== undefined;
  void vscode.commands.executeCommand('setContext', CONTEXT_KEY, active);
}

function addLive(c: TypingController): void {
  live.add(c);
  if (!typeOverride) {
    typeOverride = vscode.commands.registerCommand('type', (args: { text: string }) => {
      const target = controllerFor(vscode.window.activeTextEditor?.document);
      if (target) { target.handleType(args.text); return; }
      return vscode.commands.executeCommand('default:type', args);
    });
  }
  updateContext();
}

function removeLive(c: TypingController): void {
  live.delete(c);
  if (live.size === 0 && typeOverride) { typeOverride.dispose(); typeOverride = undefined; }
  updateContext();
}

function nonEmpty(ranges: OffsetRange[]): OffsetRange[] {
  return ranges.filter(r => r.end > r.start);
}

export class TypingController implements vscode.Disposable {
  readonly done: Promise<ControllerOutcome>;
  private resolveDone!: (o: ControllerOutcome) => void;
  private finished = false;
  private reverting = false;
  private revertAgain = false;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly ghostType = vscode.window.createTextEditorDecorationType({ opacity: '0.35' });
  private readonly deletedType = vscode.window.createTextEditorDecorationType({
    textDecoration: 'line-through',
    opacity: '0.6',
    color: new vscode.ThemeColor('errorForeground'),
  });
  private readonly errorType = vscode.window.createTextEditorDecorationType({
    before: {
      color: new vscode.ThemeColor('errorForeground'),
      backgroundColor: new vscode.ThemeColor('inputValidation.errorBackground'),
    },
  });
  private readonly progressItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  private readonly rejectItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  private readonly applyItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99.5);

  private constructor(
    private readonly model: TypingModel,
    readonly document: vscode.TextDocument,
    private readonly name: string,
    private readonly tempDir: string,
  ) {
    this.done = new Promise(r => { this.resolveDone = r; });
    this.rejectItem.text = '$(close) Reject';
    this.rejectItem.tooltip = 'Reject this ClaudeType proposal';
    this.rejectItem.command = 'claudetype.cancelSession';
    this.applyItem.text = '$(check) Apply';
    this.applyItem.tooltip = 'Apply this ClaudeType deletion';
    this.applyItem.command = 'claudetype.applyDeletion';
    this.disposables.push(
      this.ghostType, this.deletedType, this.errorType, this.progressItem, this.rejectItem, this.applyItem,
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document === this.document && e.contentChanges.length > 0) { void this.revert(); }
      }),
      vscode.window.onDidChangeActiveTextEditor(() => { updateContext(); this.redraw(false); }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.redraw(false)),
      vscode.window.tabGroups.onDidChangeTabs(e => {
        if (e.closed.some(t => this.isSessionTab(t))) { void this.finish('closed'); }
      }),
    );
  }

  static async open(model: TypingModel, realPath: string): Promise<TypingController> {
    const parsed = path.parse(realPath);
    const name = parsed.base;
    const tempDir = path.join(os.tmpdir(), 'claudetype', randomUUID());
    const file = path.join(tempDir, `${parsed.name}.claudetype${parsed.ext}`);
    await fs.mkdir(tempDir, { recursive: true });
    await fs.writeFile(file, model.displayText, 'utf8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    // Offsets in the model assume '\n'; a newline-free file may open as CRLF on Windows.
    if (document.eol !== vscode.EndOfLine.LF) {
      await editor.edit(b => b.setEndOfLine(vscode.EndOfLine.LF));
      await document.save();
    }
    const c = new TypingController(model, document, name, tempDir);
    addLive(c);
    c.redraw(true);
    c.progressItem.show();
    c.rejectItem.show();
    if (model.total === 0) { c.applyItem.show(); void c.askDeletion(); }
    return c;
  }

  handleType(text: string): void {
    for (const ch of text) {
      if (this.finished || this.model.isComplete) { return; }
      this.model.type(ch);
    }
    this.redraw(true);
    if (this.model.isComplete && this.model.total > 0) { void this.finish('completed'); }
  }

  handleBackspace(): void {
    if (this.finished || this.model.isComplete) { return; }
    this.model.backspace();
    this.redraw(true);
  }

  cancel(): void { void this.finish('cancelled'); }

  /** Accepts a deletion-only session (nothing to type); ignored for sessions with typing. */
  applyDeletion(): void {
    if (this.model.total === 0) { void this.finish('completed'); }
  }

  dispose(): void { this.cancel(); }

  private async askDeletion(): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      `ClaudeType: apply the deletion in ${this.name}?`, 'Apply', 'Reject');
    if (choice === 'Apply') { this.applyDeletion(); }
    else if (choice === 'Reject') { void this.finish('cancelled'); }
  }

  private isSessionTab(tab: vscode.Tab): boolean {
    return tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === this.document.uri.toString();
  }

  private async revert(): Promise<void> {
    if (this.finished) { return; }
    if (this.reverting) { this.revertAgain = true; return; }
    this.reverting = true;
    try {
      do {
        this.revertAgain = false;
        if (this.document.getText() !== this.model.displayText) {
          const edit = new vscode.WorkspaceEdit();
          const end = this.document.positionAt(this.document.getText().length);
          edit.replace(this.document.uri, new vscode.Range(new vscode.Position(0, 0), end), this.model.displayText);
          await vscode.workspace.applyEdit(edit);
        }
      } while (this.revertAgain && !this.finished);
      if (!this.finished && this.document.isDirty) { await this.document.save(); }
    } finally {
      this.reverting = false;
    }
    this.redraw(false);
  }

  private redraw(moveCursor: boolean): void {
    if (this.finished) { return; }
    const m = this.model;
    const errors = m.errors;
    this.progressItem.text = errors.length > 0
      ? `$(keyboard) ClaudeType ${m.typed}/${m.total} — backspace ${errors.length}`
      : `$(keyboard) ClaudeType ${m.typed}/${m.total}`;
    const doc = this.document;
    const toRange = (r: OffsetRange) => new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end));
    const ghost = nonEmpty(m.ghostRanges()).map(toRange);
    const deleted = nonEmpty(m.deletedRanges()).map(toRange);
    const cursor = doc.positionAt(m.cursor);
    const errorDecos: vscode.DecorationOptions[] = errors.length > 0
      ? [{ range: new vscode.Range(cursor, cursor), renderOptions: { before: { contentText: errors.replace(/\n/g, '↵') } } }]
      : [];
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document !== doc) { continue; }
      editor.setDecorations(this.ghostType, ghost);
      editor.setDecorations(this.deletedType, deleted);
      editor.setDecorations(this.errorType, errorDecos);
      if (moveCursor) {
        editor.selection = new vscode.Selection(cursor, cursor);
        editor.revealRange(new vscode.Range(cursor, cursor), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      }
    }
  }

  private async finish(outcome: ControllerOutcome): Promise<void> {
    if (this.finished) { return; }
    this.finished = true;
    removeLive(this);
    this.disposables.forEach(d => d.dispose());
    try {
      const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => this.isSessionTab(t));
      if (tabs.length > 0) {
        if (this.document.isDirty) { await this.document.save(); }
        await vscode.window.tabGroups.close(tabs);
      }
    } catch {
      // the tab may already be gone
    }
    // Retries cover transient Windows locks (EBUSY/EPERM) right after the tab closes.
    await fs.rm(this.tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
    this.resolveDone(outcome);
  }
}

export function registerSessionCommands(getActive: () => TypingController | undefined): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('claudetype.typeNewline', () => getActive()?.handleType('\n')),
    vscode.commands.registerCommand('claudetype.backspace', () => getActive()?.handleBackspace()),
    vscode.commands.registerCommand('claudetype.blocked', () => undefined),
    vscode.commands.registerCommand('claudetype.cancelSession', () => getActive()?.cancel()),
    vscode.commands.registerCommand('claudetype.applyDeletion', () => getActive()?.applyDeletion()),
  ];
}
