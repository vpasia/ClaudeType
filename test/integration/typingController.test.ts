import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { TypingModel } from '../../src/core/typingModel';
import { TypingController, registerSessionCommands } from '../../src/session/typingController';

function fixturePath(name: string): string {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? __dirname;
  return path.join(folder, name);
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) { throw new Error('timed out waiting for condition'); }
    await new Promise(r => setTimeout(r, 20));
  }
}

function sessionTabs(uri: vscode.Uri): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(
    t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
}

suite('TypingController', () => {
  let current: TypingController | undefined;
  let commands: vscode.Disposable[] = [];

  suiteSetup(() => { commands = registerSessionCommands(() => current); });
  suiteTeardown(() => { commands.forEach(d => d.dispose()); });

  async function open(model: TypingModel): Promise<TypingController> {
    current = await TypingController.open(model, fixturePath('x.ts'));
    return current;
  }

  teardown(async () => {
    if (current) { current.cancel(); await current.done; current = undefined; }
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
