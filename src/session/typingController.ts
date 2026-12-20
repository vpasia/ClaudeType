import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OffsetRange, TypingModel } from '../core/typingModel';

export type ControllerOutcome = 'completed' | 'cancelled' | 'closed';

const CONTEXT_KEY = 'claudetype.typing';
// Saves the active editor with skipSaveParticipants (no format, trim or final-newline on save).
const SAVE_WITHOUT_PARTICIPANTS = 'workbench.action.files.saveWithoutFormatting';
// Reverts that follow each other within this window count as one unconverged run.
const REVERT_WINDOW_MS = 500;
const MAX_REVERT_ROUNDS = 3;

// Controllers whose session is still open. The `type` override is registered while this is non-empty.
const live = new Set<TypingController>();
let typeOverride: vscode.Disposable | undefined;

// A held Tab keeps repeating after the last line is skipped. For this long after each Tab press (skip
// or swallowed), Tab is swallowed outside a session and can't skip in a session that opened meanwhile.
// Long enough to cover the OS key-repeat initial delay.
const TAB_HELD_KEY = 'claudetype.tabHeld';
const DEFAULT_TAB_HOLD_MS = 1000;
let tabHoldMs = DEFAULT_TAB_HOLD_MS;
let tabHeldTimer: ReturnType<typeof setTimeout> | undefined;

/** True while a Tab press happened within the last `tabHoldMs`. */
export function isTabHeld(): boolean { return tabHeldTimer !== undefined; }

/** Records a Tab press: (re)starts the window during which Tab counts as still held. */
function noteTabPress(): void {
  if (tabHeldTimer === undefined) { void vscode.commands.executeCommand('setContext', TAB_HELD_KEY, true); }
  else { clearTimeout(tabHeldTimer); }
  tabHeldTimer = setTimeout(resetTabHold, tabHoldMs);
}

/** Ends the Tab-held window now (also used on deactivate and between tests). */
export function resetTabHold(): void {
  if (tabHeldTimer === undefined) { return; }
  clearTimeout(tabHeldTimer);
  tabHeldTimer = undefined;
  void vscode.commands.executeCommand('setContext', TAB_HELD_KEY, false);
}

/** For tests: sets the window length for later presses; returns the previous one. */
export function setTabHoldMs(ms: number): number {
  const previous = tabHoldMs;
  tabHoldMs = ms;
  return previous;
}

const TYPE_CONFLICT = 'another extension (such as Vim) is handling typing; disable it to use ClaudeType';

function controllerFor(doc: vscode.TextDocument | undefined): TypingController | undefined {
  if (!doc) { return undefined; }
  for (const c of live) { if (c.document === doc) { return c; } }
  return undefined;
}

function updateContext(): void {
  const active = controllerFor(vscode.window.activeTextEditor?.document) !== undefined;
  void vscode.commands.executeCommand('setContext', CONTEXT_KEY, active);
}

/**
 * Registers the `type` override if it is not already. Throws a readable error (and tells the developer)
 * when another extension, such as VSCodeVim, already owns `type`.
 */
function ensureTypeOverride(): void {
  if (typeOverride) { return; }
  try {
    typeOverride = vscode.commands.registerCommand('type', (args: { text: string }) => {
      const target = controllerFor(vscode.window.activeTextEditor?.document);
      if (target) { target.handleType(args.text); return; }
      return vscode.commands.executeCommand('default:type', args);
    });
  } catch {
    void vscode.window.showErrorMessage(`ClaudeType: ${TYPE_CONFLICT}.`);
    throw new Error(TYPE_CONFLICT);
  }
}

function releaseTypeOverride(): void {
  if (live.size === 0 && typeOverride) { typeOverride.dispose(); typeOverride = undefined; }
}

function addLive(c: TypingController): void {
  live.add(c);
  updateContext();
}

function removeLive(c: TypingController): void {
  live.delete(c);
  releaseTypeOverride();
  updateContext();
}

/** Saves `doc` (which must be in the active editor) without running save participants. */
async function saveWithoutParticipants(doc: vscode.TextDocument): Promise<void> {
  if (vscode.window.activeTextEditor?.document !== doc) { return; }
  await vscode.commands.executeCommand(SAVE_WITHOUT_PARTICIPANTS);
}

function nonEmpty(ranges: OffsetRange[]): OffsetRange[] {
  return ranges.filter(r => r.end > r.start);
}

export class TypingController implements vscode.Disposable {
  readonly done: Promise<ControllerOutcome>;
  private resolveDone!: (o: ControllerOutcome) => void;
  private finished = false;
  // Opened while a Tab was still held from the previous session: ignore skips until it is released.
  private skipBlocked = isTabHeld();
  private reverting = false;
  private revertAgain = false;
  private revertRounds = 0;
  private lastRevertEnd = 0;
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
    this.applyItem.tooltip = model.deletedRanges().length > 0
      ? 'Apply this ClaudeType deletion'
      : 'Apply this ClaudeType change (nothing to type)';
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
    // Claim `type` before anything is shown, so a conflict leaves no tab, listener or temp folder behind.
    ensureTypeOverride();
    const parsed = path.parse(realPath);
    const name = parsed.base;
    const tempDir = path.join(os.tmpdir(), 'claudetype', randomUUID());
    const file = path.join(tempDir, `${parsed.name}.claudetype${parsed.ext}`);
    let document: vscode.TextDocument;
    try {
      await fs.mkdir(tempDir, { recursive: true });
      await fs.writeFile(file, model.displayText, 'utf8');
      document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const editor = await vscode.window.showTextDocument(document, { preview: false });
      // Offsets in the model assume '\n'; a newline-free file may open as CRLF on Windows.
      if (document.eol !== vscode.EndOfLine.LF) {
        await editor.edit(b => b.setEndOfLine(vscode.EndOfLine.LF));
        await saveWithoutParticipants(document);
      }
    } catch (e) {
      releaseTypeOverride();
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
    const c = new TypingController(model, document, name, tempDir);
    addLive(c);
    if (document.getText() !== model.displayText) { await c.revert(); }
    c.redraw(true);
    c.progressItem.show();
    c.rejectItem.show();
    if (model.total === 0) { c.applyItem.show(); void c.askDeletion(); }
    return c;
  }

  handleType(text: string): void {
    if (this.finished || this.model.isComplete) { return; }
    // UTF-16 code units, matching the model's offsets (non-ASCII is never typable anyway).
    for (let i = 0; i < text.length; i++) {
      if (this.model.isComplete) { break; }
      this.model.type(text[i]);
    }
    this.redraw(true);
    if (this.model.isComplete && this.model.total > 0) { void this.finish('completed'); }
  }

  /** `tabHeld`: whether the Tab-held window was open when this press arrived. */
  handleSkipLine(tabHeld = false): void {
    if (this.skipBlocked) {
      if (tabHeld) { return; }
      this.skipBlocked = false;
    }
    if (this.finished || this.model.isComplete) { return; }
    this.model.skipLine();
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
    const prompt = this.model.deletedRanges().length > 0
      ? `ClaudeType: apply the deletion in ${this.name}?`
      : `ClaudeType: apply the change to ${this.name}? (nothing to type)`;
    const choice = await vscode.window.showInformationMessage(prompt, 'Apply', 'Reject');
    if (choice === 'Apply') { this.applyDeletion(); }
    else if (choice === 'Reject') { void this.finish('cancelled'); }
  }

  private isSessionTab(tab: vscode.Tab): boolean {
    return tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === this.document.uri.toString();
  }

  /**
   * Restores the document to `displayText`. Saves only without save participants, and only when the
   * session editor is active (otherwise the document is left dirty). If the document keeps diverging
   * for more than MAX_REVERT_ROUNDS consecutive rounds, the session is cancelled.
   */
  private async revert(): Promise<void> {
    if (this.finished) { return; }
    if (this.reverting) { this.revertAgain = true; return; }
    this.reverting = true;
    if (Date.now() - this.lastRevertEnd > REVERT_WINDOW_MS) { this.revertRounds = 0; }
    try {
      do {
        this.revertAgain = false;
        if (this.document.getText() !== this.model.displayText) {
          if (++this.revertRounds > MAX_REVERT_ROUNDS) {
            void vscode.window.showWarningMessage(
              'ClaudeType: the session file kept changing (a formatter or extension?); session cancelled.');
            this.cancel();
            return;
          }
          const edit = new vscode.WorkspaceEdit();
          const end = this.document.positionAt(this.document.getText().length);
          edit.replace(this.document.uri, new vscode.Range(new vscode.Position(0, 0), end), this.model.displayText);
          await vscode.workspace.applyEdit(edit);
        }
        if (!this.finished && this.document.isDirty && this.isActive()) { await saveWithoutParticipants(this.document); }
      } while (!this.finished && (this.revertAgain || this.document.getText() !== this.model.displayText));
    } finally {
      this.reverting = false;
      this.lastRevertEnd = Date.now();
    }
    this.redraw(false);
  }

  private isActive(): boolean {
    return vscode.window.activeTextEditor?.document === this.document;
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
        if (this.document.isDirty) {
          // Avoid the unsaved-changes prompt on close without running save participants:
          // bring the session editor forward and save it participant-free.
          if (!this.isActive()) {
            await vscode.window.showTextDocument(this.document, { preview: false, viewColumn: tabs[0].group.viewColumn });
          }
          await saveWithoutParticipants(this.document);
        }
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
    vscode.commands.registerCommand('claudetype.skipLine', () => {
      const held = isTabHeld();
      noteTabPress();
      getActive()?.handleSkipLine(held);
    }),
    // Tab outside a session while still held from a skip: swallow it, and keep swallowing until released.
    vscode.commands.registerCommand('claudetype.swallowTab', () => noteTabPress()),
    vscode.commands.registerCommand('claudetype.blocked', () => undefined),
    vscode.commands.registerCommand('claudetype.cancelSession', () => getActive()?.cancel()),
    vscode.commands.registerCommand('claudetype.applyDeletion', () => getActive()?.applyDeletion()),
    { dispose: resetTabHold },
  ];
}

