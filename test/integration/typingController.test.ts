import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { TypingModel } from '../../src/core/typingModel';
import { isTabHeld, resetTabHold, setTabHoldMs, TypingController } from '../../src/session/typingController';
import { activateExtension, waitFor } from './helpers';

function fixturePath(name: string): string {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? __dirname;
  return path.join(folder, name);
}

function sessionTabs(uri: vscode.Uri): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(
    t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
}

suite('TypingController', () => {
  let current: TypingController | undefined;
  let manager: object;

  // The activated extension owns the session commands; they act on its SessionManager's `active`.
  // Point that getter at the controller under test (an own property shadows the prototype getter).
  suiteSetup(async () => {
    manager = (await activateExtension()).sessionManager;
    Object.defineProperty(manager, 'active', { get: () => current, configurable: true });
  });
  suiteTeardown(() => { if (manager) { delete (manager as { active?: unknown }).active; } });

  async function open(model: TypingModel): Promise<TypingController> {
    current = await TypingController.open(model, fixturePath('x.ts'));
    return current;
  }

  teardown(async () => {
    if (current) { current.cancel(); await current.done; current = undefined; }
    resetTabHold();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('mistakes must be backspaced; correct chars advance; Enter via typeNewline', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'ab' }, { kind: 'added', text: 'c' }]);
    const c = await open(model);
    assert.ok(path.basename(c.document.uri.fsPath).endsWith('x.claudetype.ts'));
    await vscode.commands.executeCommand('type', { text: 'z' }); assert.strictEqual(model.errors, 'z');
    await vscode.commands.executeCommand('type', { text: 'a' }); assert.strictEqual(model.typed, 0);
    await vscode.commands.executeCommand('claudetype.backspace');
    await vscode.commands.executeCommand('claudetype.backspace');
    assert.strictEqual(model.errors, '');
    assert.strictEqual(c.document.getText(), model.displayText);
    await vscode.commands.executeCommand('type', { text: 'ab' }); assert.strictEqual(model.typed, 2);
    await vscode.commands.executeCommand('claudetype.typeNewline');
    await vscode.commands.executeCommand('type', { text: 'c' });
    assert.strictEqual(await c.done, 'completed');
    assert.strictEqual(sessionTabs(c.document.uri).length, 0);
    // keys after completion are ignored rather than recorded as errors
    c.handleType('x');
    assert.strictEqual(model.errors, '');
  });

  test('Tab skips the current line; typing the rest completes', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'abc' }, { kind: 'added', text: 'd' }]);
    const c = await open(model);
    await vscode.commands.executeCommand('type', { text: 'a' });
    await vscode.commands.executeCommand('claudetype.skipLine');
    assert.strictEqual(model.typed, 4);
    await vscode.commands.executeCommand('type', { text: 'd' });
    assert.strictEqual(await c.done, 'completed');
  });

  test('Tab on every line completes the session; extra Tabs are ignored', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'ab' }, { kind: 'added', text: 'cd' }]);
    const c = await open(model);
    await vscode.commands.executeCommand('claudetype.skipLine');
    await vscode.commands.executeCommand('claudetype.skipLine');
    assert.strictEqual(await c.done, 'completed');
    await vscode.commands.executeCommand('claudetype.skipLine');
    assert.strictEqual(model.typed, model.total);
    assert.strictEqual(sessionTabs(c.document.uri).length, 0);
  });

  test('a held Tab after finishing is swallowed instead of reaching the next editor', async () => {
    // The swallow binding exists only for the "Tab still held, no session" state.
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'));
    const bindings = pkg.contributes.keybindings as { key: string; command: string; when: string }[];
    assert.ok(bindings.some(b => b.key === 'tab' && b.command === 'claudetype.swallowTab'
      && b.when === 'claudetype.tabHeld && !claudetype.typing'));

    const normal = await vscode.workspace.openTextDocument({ content: 'keep' });
    await vscode.window.showTextDocument(normal);
    const previous = setTabHoldMs(600);
    try {
      assert.strictEqual(isTabHeld(), false);
      const model = new TypingModel([{ kind: 'added', text: 'ab' }]);
      const c = await open(model);
      await vscode.commands.executeCommand('claudetype.skipLine');
      assert.strictEqual(await c.done, 'completed');
      current = undefined;
      await waitFor(() => vscode.window.activeTextEditor?.document === normal, 1000);
      assert.strictEqual(isTabHeld(), true);
      // Key repeat keeps sending Tab; each swallowed press extends the window.
      for (let i = 0; i < 3; i++) {
        await new Promise(r => setTimeout(r, 400));
        await vscode.commands.executeCommand('claudetype.swallowTab');
        assert.strictEqual(isTabHeld(), true);
      }
      assert.strictEqual(normal.getText(), 'keep');
      // Released: the window lapses.
      await waitFor(() => !isTabHeld(), 2000);
    } finally {
      setTabHoldMs(previous);
      await vscode.window.showTextDocument(normal);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  test('a multi-character type that completes mid-string still completes', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'abc' }]);
    const c = await open(model);
    await vscode.commands.executeCommand('type', { text: 'ab' });
    await vscode.commands.executeCommand('type', { text: 'cX' });
    assert.strictEqual(await c.done, 'completed');
    assert.strictEqual(model.errors, '');
  });

  test('an emoji in the proposal is filled in; typing the ASCII completes', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'x = "\u{1F680}"' }]);
    const c = await open(model);
    await vscode.commands.executeCommand('type', { text: 'x = ""' });
    assert.strictEqual(await c.done, 'completed');
    assert.strictEqual(model.errors, '');
  });

  test('external edits are reverted without running save participants', async () => {
    const files = vscode.workspace.getConfiguration('files');
    await files.update('insertFinalNewline', true, vscode.ConfigurationTarget.Global);
    await files.update('trimTrailingWhitespace', true, vscode.ConfigurationTarget.Global);
    try {
      const model = new TypingModel([{ kind: 'added', text: 'foo  ' }, { kind: 'context', text: 'bar' }]);
      assert.strictEqual(model.displayText, 'foo  \nbar');
      const c = await open(model);
      assert.strictEqual(c.document.getText(), model.displayText);
      let settled = false;
      void c.done.then(() => { settled = true; });
      const edit = new vscode.WorkspaceEdit();
      edit.insert(c.document.uri, new vscode.Position(1, 0), 'PASTED');
      await vscode.workspace.applyEdit(edit);
      await waitFor(() => c.document.getText() === model.displayText && !c.document.isDirty);
      await new Promise(r => setTimeout(r, 300));
      assert.strictEqual(c.document.getText(), model.displayText);
      assert.strictEqual(settled, false);
    } finally {
      await files.update('insertFinalNewline', undefined, vscode.ConfigurationTarget.Global);
      await files.update('trimTrailingWhitespace', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test('a document that keeps changing cancels the session after 3 rounds', async () => {
    const original = vscode.window.showWarningMessage;
    let warned = '';
    (vscode.window as { showWarningMessage: unknown }).showWarningMessage =
      async (msg: string) => { warned = msg; return undefined; };
    const model = new TypingModel([{ kind: 'added', text: 'abc' }]);
    const c = await open(model);
    // a misbehaving "extension" that re-edits the file every time it is restored
    const meddler = vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document === c.document && e.document.getText() === model.displayText) {
        // Racing the controller's own edits makes VS Code log "IGNORING workspace edit"; that is expected here.
        const edit = new vscode.WorkspaceEdit();
        edit.insert(c.document.uri, new vscode.Position(0, 0), 'Z');
        void vscode.workspace.applyEdit(edit);
      }
    });
    try {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(c.document.uri, new vscode.Position(0, 0), 'Z');
      await vscode.workspace.applyEdit(edit);
      assert.strictEqual(await c.done, 'cancelled');
      assert.strictEqual(warned, 'ClaudeType: the session file kept changing (a formatter or extension?); session cancelled.');
      current = undefined;
    } finally {
      meddler.dispose();
      (vscode.window as { showWarningMessage: unknown }).showWarningMessage = original;
    }
  });

  test('external edits are reverted', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'hello' }]);
    const c = await open(model);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(c.document.uri, new vscode.Position(0, 0), 'PASTED');
    await vscode.workspace.applyEdit(edit);
    await waitFor(() => c.document.getText() === model.displayText && !c.document.isDirty);
    assert.strictEqual(c.document.getText(), model.displayText);
    assert.strictEqual(model.typed, 0);
  });

  test('cancel resolves cancelled and closes the tab', async () => {
    const c = await open(new TypingModel([{ kind: 'added', text: 'abc' }]));
    assert.strictEqual(sessionTabs(c.document.uri).length, 1);
    c.cancel();
    assert.strictEqual(await c.done, 'cancelled');
    assert.strictEqual(sessionTabs(c.document.uri).length, 0);
    assert.ok(!fs.existsSync(path.dirname(c.document.uri.fsPath)), 'temp folder removed');
  });

  test('closing the tab resolves closed', async () => {
    const c = await open(new TypingModel([{ kind: 'added', text: 'abc' }]));
    await vscode.window.tabGroups.close(sessionTabs(c.document.uri));
    assert.strictEqual(await c.done, 'closed');
  });

  test('deletion-only session applies via the Apply status command', async () => {
    const original = vscode.window.showInformationMessage;
    let asked = '';
    (vscode.window as { showInformationMessage: unknown }).showInformationMessage =
      async (msg: string) => { asked = msg; return undefined; };
    try {
      const model = new TypingModel([{ kind: 'context', text: 'keep' }, { kind: 'deleted', text: 'gone' }]);
      const c = await open(model);
      assert.strictEqual(asked, 'ClaudeType: apply the deletion in x.ts?');
      await vscode.commands.executeCommand('claudetype.applyDeletion');
      assert.strictEqual(await c.done, 'completed');
      current = undefined;
    } finally {
      (vscode.window as { showInformationMessage: unknown }).showInformationMessage = original;
    }
  });

  test('a session with nothing to type and no deletions asks to apply the change', async () => {
    const original = vscode.window.showInformationMessage;
    let asked = '';
    (vscode.window as { showInformationMessage: unknown }).showInformationMessage =
      async (msg: string) => { asked = msg; return undefined; };
    try {
      const model = new TypingModel([{ kind: 'context', text: 'keep' }, { kind: 'added', text: '' }]);
      assert.strictEqual(model.total, 0);
      const c = await open(model);
      assert.strictEqual(asked, 'ClaudeType: apply the change to x.ts? (nothing to type)');
      await vscode.commands.executeCommand('claudetype.applyDeletion');
      assert.strictEqual(await c.done, 'completed');
      current = undefined;
    } finally {
      (vscode.window as { showInformationMessage: unknown }).showInformationMessage = original;
    }
  });

  test('applyDeletion is ignored for sessions with typing', async () => {
    const model = new TypingModel([{ kind: 'added', text: 'abc' }]);
    const c = await open(model);
    let settled = false;
    void c.done.then(() => { settled = true; });
    await vscode.commands.executeCommand('claudetype.applyDeletion');
    await new Promise(r => setTimeout(r, 100));
    assert.strictEqual(settled, false);
  });

  test('type outside a session reaches the normal editor', async () => {
    const c = await open(new TypingModel([{ kind: 'added', text: 'abc' }]));
    c.cancel();
    await c.done;
    current = undefined;
    const doc = await vscode.workspace.openTextDocument({ content: '' });
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand('type', { text: 'q' });
    assert.strictEqual(doc.getText(), 'q');
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  });
});
