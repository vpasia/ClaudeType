import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { SessionManager } from '../../src/session/sessionManager';
import { isTabHeld, resetTabHold, TypingController } from '../../src/session/typingController';
import { activateExtension, waitFor } from './helpers';

const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
const abs = (rel: string) => path.join(root, rel);
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
  fs.writeFileSync(abs(rel), text, 'utf8');
};
const read = (rel: string) => fs.readFileSync(abs(rel), 'utf8');
const signal = () => new AbortController().signal;
/** Resolves to 'timeout' if `p` has not settled within `ms` (a session opened instead of returning). */
const within = <T>(p: Promise<T>, ms = 2000) =>
  Promise.race([p, new Promise<'timeout'>(r => setTimeout(() => r('timeout'), ms))]);

suite('SessionManager', () => {
  let mgr: SessionManager;

  suiteSetup(async () => {
    const api = await activateExtension();
    mgr = api.sessionManager;
    assert.ok(api.serverUrl.startsWith('http://127.0.0.1:'));
  });

  teardown(async () => {
    if (mgr.active) { mgr.active.cancel(); await mgr.active.done; }
    await waitFor(() => mgr.active === undefined && mgr.queueLength === 0);
    resetTabHold();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const name of fs.readdirSync(root)) {
      if (name !== '.gitkeep') { fs.rmSync(abs(name), { recursive: true, force: true }); }
    }
  });

  async function session(after?: TypingController): Promise<TypingController> {
    await waitFor(() => mgr.active !== undefined && mgr.active !== after
      && vscode.window.activeTextEditor?.document === mgr.active.document);
    return mgr.active!;
  }

  async function typeAll(text: string, after?: TypingController): Promise<TypingController> {
    const c = await session(after);
    for (const ch of text) {
      if (ch === '\n') { await vscode.commands.executeCommand('claudetype.typeNewline'); }
      else { await vscode.commands.executeCommand('type', { text: ch }); }
    }
    return c;
  }

  test('edit applied after typing', async () => {
    write('a.ts', 'one\nthree\n');
    const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
    await typeAll('two\n');
    assert.strictEqual(await r, 'applied: a.ts');
    assert.strictEqual(read('a.ts'), 'one\ntwo\nthree\n');
  });

  test('CRLF file stays CRLF', async () => {
    write('c.ts', 'one\r\nthree\r\n');
    const r = mgr.handle({ kind: 'edit', path: 'c.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
    await typeAll('two\n');
    assert.strictEqual(await r, 'applied: c.ts');
    assert.strictEqual(read('c.ts'), 'one\r\ntwo\r\nthree\r\n');
  });

  test('file without a trailing newline: only the new line is typed', async () => {
    write('t.ts', 'one\ntwo');
    const r = mgr.handle({ kind: 'edit', path: 't.ts', edits: [{ oldText: 'two', newText: 'two\nthree' }] }, signal());
    await typeAll('three');
    assert.strictEqual(await r, 'applied: t.ts');
    assert.strictEqual(read('t.ts'), 'one\ntwo\nthree');
  });

  test('new file created in a new folder', async () => {
    const r = mgr.handle({ kind: 'create', path: 'sub/n.ts', content: 'hi\n' }, signal());
    await typeAll('hi');
    assert.strictEqual(await r, 'applied: sub/n.ts');
    assert.strictEqual(read('sub/n.ts'), 'hi\n');
  });

  test('absolute path inside the workspace is accepted', async () => {
    const r = mgr.handle({ kind: 'create', path: abs('abs.ts'), content: 'x' }, signal());
    await typeAll('x');
    assert.strictEqual(await r, 'applied: abs.ts');
  });

  test('cancel → rejected by developer, file untouched', async () => {
    write('a.ts', 'one\n');
    const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
    await session();
    await vscode.commands.executeCommand('claudetype.cancelSession');
    assert.strictEqual(await r, 'rejected by developer');
    assert.strictEqual(read('a.ts'), 'one\n');
  });

  test('closing the tab → rejected by developer, next queued proposal opens', async () => {
    const r = mgr.handle({ kind: 'create', path: 'n.ts', content: 'hi\n' }, signal());
    const r2 = mgr.handle({ kind: 'create', path: 'p2.ts', content: 'bb\n' }, signal());
    const c = await session();
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(
      t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === c.document.uri.toString());
    await vscode.window.tabGroups.close(tabs);
    assert.strictEqual(await r, 'rejected by developer');
    assert.ok(!fs.existsSync(abs('n.ts')));
    await typeAll('bb', c);
    assert.strictEqual(await r2, 'applied: p2.ts');
  });

  test('real file changed during session → rejected changed', async () => {
    write('a.ts', 'one\nthree\n');
    const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
    await session();
    write('a.ts', 'other\n');
    await typeAll('two\n');
    assert.strictEqual(await r, 'rejected: a.ts changed while you were waiting; read it again and propose a new edit');
    assert.strictEqual(read('a.ts'), 'other\n');
  });

  test('new file created by someone else during session → rejected changed', async () => {
    const r = mgr.handle({ kind: 'create', path: 'n.ts', content: 'hi\n' }, signal());
    await session();
    write('n.ts', 'mine\n');
    await typeAll('hi');
    assert.strictEqual(await r, 'rejected: n.ts changed while you were waiting; read it again and propose a new edit');
    assert.strictEqual(read('n.ts'), 'mine\n');
  });

  test('second proposal queues until first resolves', async () => {
    const r1 = mgr.handle({ kind: 'create', path: 'p1.ts', content: 'aa\n' }, signal());
    const r2 = mgr.handle({ kind: 'create', path: 'p2.ts', content: 'bb\n' }, signal());
    const c1 = await session();
    assert.strictEqual(mgr.queueLength, 1);
    await typeAll('aa');
    assert.strictEqual(await r1, 'applied: p1.ts');
    const c2 = await session(c1);
    assert.ok(path.basename(c2.document.uri.fsPath).startsWith('p2.claudetype'));
    assert.strictEqual(mgr.queueLength, 0);
    await typeAll('bb', c1);
    assert.strictEqual(await r2, 'applied: p2.ts');
  });

  test('a held Tab cannot skip through the next queued proposal', async () => {
    const r1 = mgr.handle({ kind: 'create', path: 'p1.ts', content: 'aa\n' }, signal());
    const r2 = mgr.handle({ kind: 'create', path: 'p2.ts', content: 'bb\n' }, signal());
    const c1 = await session();
    await vscode.commands.executeCommand('claudetype.skipLine');
    assert.strictEqual(await r1, 'applied: p1.ts');
    // Tab is still held: key repeat keeps arriving while the next session opens.
    // With no session focused the swallow binding gets it; once one is, skipLine does.
    while (!(mgr.active && mgr.active !== c1 && vscode.window.activeTextEditor?.document === mgr.active.document)) {
      await vscode.commands.executeCommand('claudetype.swallowTab');
      await new Promise(r => setTimeout(r, 30));
    }
    const c2 = mgr.active!;
    const model = (c2 as unknown as { model: { typed: number } }).model;
    for (let i = 0; i < 5; i++) {
      await vscode.commands.executeCommand('claudetype.skipLine');
      await new Promise(r => setTimeout(r, 30));
    }
    assert.strictEqual(model.typed, 0);
    // Typing is unaffected.
    await vscode.commands.executeCommand('type', { text: 'b' });
    assert.strictEqual(model.typed, 1);
    // Once Tab is released and the window lapses, Tab skips again.
    await waitFor(() => !isTabHeld(), 3000);
    await vscode.commands.executeCommand('claudetype.skipLine');
    assert.strictEqual(await r2, 'applied: p2.ts');
    assert.strictEqual(read('p2.ts'), 'bb\n');
  });

  test('abort while queued resolves without opening a session', async () => {
    const r1 = mgr.handle({ kind: 'create', path: 'p1.ts', content: 'aa\n' }, signal());
    const ac = new AbortController();
    const r2 = mgr.handle({ kind: 'create', path: 'p2.ts', content: 'bb\n' }, ac.signal);
    const c1 = await session();
    assert.strictEqual(mgr.queueLength, 1);
    ac.abort();
    assert.strictEqual(await r2, 'rejected by developer');
    assert.strictEqual(mgr.queueLength, 0);
    assert.strictEqual(mgr.active, c1);
    c1.cancel();
    assert.strictEqual(await r1, 'rejected by developer');
  });

  test('abort during session closes it and starts the next', async () => {
    const original = vscode.window.showInformationMessage;
    let shown = '';
    (vscode.window as { showInformationMessage: unknown }).showInformationMessage =
      async (msg: string) => { shown = msg; return undefined; };
    try {
      const ac = new AbortController();
      const r1 = mgr.handle({ kind: 'create', path: 'p1.ts', content: 'aa\n' }, ac.signal);
      const r2 = mgr.handle({ kind: 'create', path: 'p2.ts', content: 'bb\n' }, signal());
      const c1 = await session();
      ac.abort();
      assert.strictEqual(await c1.done, 'cancelled');
      assert.strictEqual(await r1, 'rejected by developer');
      assert.strictEqual(shown, 'ClaudeType: the agent stopped waiting; session closed.');
      assert.ok(!fs.existsSync(abs('p1.ts')));
      await typeAll('bb', c1);
      assert.strictEqual(await r2, 'applied: p2.ts');
    } finally {
      (vscode.window as { showInformationMessage: unknown }).showInformationMessage = original;
    }
  });

  test('validation errors return immediately', async () => {
    write('a.ts', 'x\nx\n');
    assert.strictEqual(await mgr.handle({ kind: 'create', path: 'a.ts', content: 'y' }, signal()),
      'error: a.ts already exists; use propose_edit');
    assert.strictEqual(await mgr.handle({ kind: 'edit', path: 'sub/missing.ts', edits: [{ oldText: 'a', newText: 'b' }] }, signal()),
      'error: sub/missing.ts does not exist; use propose_new_file');
    assert.strictEqual(await mgr.handle({ kind: 'create', path: '../x.ts', content: 'y' }, signal()),
      'error: ../x.ts is outside the workspace');
    assert.strictEqual(await mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'x\n', newText: 'y\n' }] }, signal()),
      'error: a.ts: old_text matches 2 places (edit 1); include more surrounding text');
    assert.strictEqual(mgr.active, undefined);

    write('d.ts', 'clean\n');
    const doc = await vscode.workspace.openTextDocument(abs('d.ts'));
    await vscode.window.showTextDocument(doc);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(0, 0), 'dirty ');
    await vscode.workspace.applyEdit(edit);
    assert.ok(doc.isDirty);
    try {
      assert.strictEqual(await mgr.handle({ kind: 'edit', path: 'd.ts', edits: [{ oldText: 'clean', newText: 'c' }] }, signal()),
        'error: d.ts has unsaved changes in the editor; ask the developer to save it');
    } finally {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  test('non-UTF-8 file → error, no session, bytes untouched', async () => {
    const bytes = Buffer.from([0x63, 0xe9, 0x0a]); // "cé\n" in Latin-1
    fs.writeFileSync(abs('l.ts'), bytes);
    const r = mgr.handle({ kind: 'edit', path: 'l.ts', edits: [{ oldText: 'c', newText: 'd' }] }, signal());
    assert.strictEqual(await within(r), 'error: l.ts is not UTF-8; ClaudeType only edits UTF-8 files');
    assert.strictEqual(mgr.active, undefined);
    assert.ok(fs.readFileSync(abs('l.ts')).equals(bytes));
  });

  test('UTF-8 BOM is preserved', async () => {
    write('b.ts', '\ufeffone\nthree\n');
    const r = mgr.handle({ kind: 'edit', path: 'b.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
    await typeAll('two\n');
    assert.strictEqual(await r, 'applied: b.ts');
    assert.ok(fs.readFileSync(abs('b.ts')).equals(Buffer.from('\ufeffone\ntwo\nthree\n', 'utf8')));
  });

  test('unsaved edit to the real file during session → rejected changed, disk untouched', async () => {
    write('a.ts', 'one\nthree\n');
    const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
    await session();
    const doc = await vscode.workspace.openTextDocument(abs('a.ts'));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(0, 0), 'dirty ');
    await vscode.workspace.applyEdit(edit);
    assert.ok(doc.isDirty);
    try {
      await typeAll('two\n');
      assert.strictEqual(await r, 'rejected: a.ts changed while you were waiting; read it again and propose a new edit');
      assert.strictEqual(read('a.ts'), 'one\nthree\n');
    } finally {
      await vscode.window.showTextDocument(doc);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  test('no-op edit → applied immediately without a session', async () => {
    write('a.ts', 'one\n');
    const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one', newText: 'one' }] }, signal());
    assert.strictEqual(await within(r), 'applied: a.ts');
    assert.strictEqual(mgr.active, undefined);
    assert.strictEqual(read('a.ts'), 'one\n');
  });

  test('another extension owning `type` → error, no tab left behind', async () => {
    const originalError = vscode.window.showErrorMessage;
    let shown = '';
    (vscode.window as { showErrorMessage: unknown }).showErrorMessage =
      async (msg: string) => { shown = msg; return undefined; };
    const vim = vscode.commands.registerCommand('type', () => undefined);
    try {
      const r = mgr.handle({ kind: 'create', path: 'v.ts', content: 'hi\n' }, signal());
      const msg = 'another extension (such as Vim) is handling typing; disable it to use ClaudeType';
      assert.strictEqual(await within(r), `error: ${msg}`);
      assert.strictEqual(shown, `ClaudeType: ${msg}.`);
      assert.strictEqual(mgr.active, undefined);
      const left = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(
        t => t.input instanceof vscode.TabInputText && t.input.uri.fsPath.includes('.claudetype'));
      assert.strictEqual(left.length, 0);
    } finally {
      vim.dispose();
      (vscode.window as { showErrorMessage: unknown }).showErrorMessage = originalError;
    }
    // with the conflict gone, sessions work again
    const r2 = mgr.handle({ kind: 'create', path: 'v.ts', content: 'hi\n' }, signal());
    await typeAll('hi');
    assert.strictEqual(await r2, 'applied: v.ts');
  });

  test('deletion-only edit applies after confirming', async () => {
    const original = vscode.window.showInformationMessage;
    (vscode.window as { showInformationMessage: unknown }).showInformationMessage = async () => 'Apply';
    try {
      write('a.ts', 'keep\ngone\n');
      const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'gone\n', newText: '' }] }, signal());
      assert.strictEqual(await r, 'applied: a.ts');
      assert.strictEqual(read('a.ts'), 'keep\n');
    } finally {
      (vscode.window as { showInformationMessage: unknown }).showInformationMessage = original;
    }
  });
});
