# ClaudeType Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A VS Code extension whose local MCP server gives coding agents `propose_new_file` / `propose_edit` tools; each proposal becomes a typing-tutor session the developer must retype by hand before the change is written to disk.

**Architecture:** Pure logic (applying edits, building the typing model, port derivation, writing agent config) lives in `src/core` and `src/setup` with no `vscode` import, unit-tested with vitest. `src/mcp/server.ts` is a stateless Streamable-HTTP MCP server (no `vscode` import) that hands each proposal to a `ProposalHandler` and blocks until it resolves. `src/session` holds the VS Code side: a `SessionManager` (queue, validation, apply to disk) and a `TypingController` (temp file, decorations, intercepted keystrokes), tested in a real VS Code instance with `@vscode/test-cli`.

**Typing-session mechanism (decided):** the session tab is a temp file whose content is the *full* display text from the start (context lines, deleted lines, and new lines). Nothing is ever inserted by typing: the extension overrides VS Code's `type` command while a session is open, compares each keystroke to the next expected character, and only advances a typed-offset in the model. Untyped characters are drawn faded via decorations; typed ones render normally. Any change to the session document from any source (paste, autocomplete, snippets, drag-drop) is immediately reverted to the model's display text. This gives paste-blocking and autocomplete-blocking for free and keeps syntax highlighting. Mistyped characters are not inserted into the document either: the model keeps them in an `errors` buffer, and they are drawn in red as decoration-injected text (`before` decoration at the cursor), so the document never changes and the "revert any change" guard stays simple.

**Tech Stack:** TypeScript, VS Code extension API (engine `^1.101.0`), `@modelcontextprotocol/sdk` + `zod`, `diff`, vitest (unit), `@vscode/test-cli` + `@vscode/test-electron` + mocha (integration).

**Spec:** `docs/superpowers/specs/2026-12-20-claudetype-design.md`

## Global Constraints

- Tool calls block until the developer finishes (`applied: <relPath>`) or cancels (`rejected by developer`).
- One typing session at a time; further proposals queue.
- Paste and any multi-character insertion are blocked in a session.
- Leading whitespace is auto-filled; the developer types everything else. (Decided here: every `\t` anywhere is auto-filled too, since the Tab key isn't routed through `type`.)
- Mistakes appear in red at the cursor; once there is a mistake, every further key is also a red mistake; all red characters must be removed with Backspace before typing continues; Backspace never un-types correct characters.
- Existing unchanged lines are shown as solid context; only new/changed lines are typed; deleted lines need no typing.
- Progress visible as `ClaudeType <typed>/<total>` in the status bar.
- No logs, no tamper resistance, no gamification, no file delete/rename tools.
- MCP server binds `127.0.0.1` only, path `/mcp`.
- One server per VS Code window; port = setting `claudetype.port` if non-zero, else `portForWorkspace(firstWorkspaceFolderPath)`.

## Tool result strings (exact; used across tasks)

| Situation | Text returned to agent |
|---|---|
| Typed and written | `applied: <relPath>` |
| Developer cancelled or closed the tab | `rejected by developer` |
| Real file changed between session start and completion | `rejected: <relPath> changed while you were waiting; read it again and propose a new edit` |
| `propose_new_file` on existing file | `error: <relPath> already exists; use propose_edit` |
| `propose_edit` on missing file | `error: <relPath> does not exist; use propose_new_file` |
| `applyEdits` failure | `error: <relPath>: <applyEdits error>` |
| Path resolves outside workspace | `error: <path> is outside the workspace` |
| Target open in editor with unsaved changes | `error: <relPath> has unsaved changes in the editor; ask the developer to save it` |

`<relPath>` uses forward slashes, relative to the first workspace folder.

## Review Focus

1. **CRLF files** — a Windows file with `\r\n` endings: one Enter types a line break, matching ignores EOL differences in `old_text`, and the file is written back with `\r\n`. (Tests in Task 1 and Task 5.)
2. **Real file edited during a session** — developer edits/saves the real file while retyping: completion must not clobber it; agent gets the `rejected: … changed …` text. (Task 5.)
3. **Session tab closed instead of cancelled** — treated exactly like cancel; agent gets `rejected by developer`, next queued proposal opens. (Task 4 and Task 5.)
4. **Agent stops waiting** — MCP request aborted (client timeout or user interrupts the agent): the open session closes with an info message, queued proposals from that request are dropped. (Task 3 and Task 5.)
5. **Overlapping proposals** — second `propose_*` call while one session is open: queued, opens after the first resolves, each call gets its own result. (Task 5.)

---

## File Structure

```
package.json                 extension manifest, scripts, contributes
tsconfig.json
vitest.config.ts             include test/unit/**
.vscode-test.mjs             integration config (fixture workspace)
src/extension.ts             activate/deactivate wiring; returns test API
src/core/eol.ts              normalizeEol, detectEol, withEol
src/core/proposal.ts         Proposal types, applyEdits
src/core/typingModel.ts      buildDisplay, TypingModel
src/core/port.ts             portForWorkspace
src/mcp/server.ts            startMcpServer, ProposalHandler
src/session/typingController.ts   editor UI for one session
src/session/sessionManager.ts     queue, validation, apply to disk (implements ProposalHandler)
src/setup/claudeCode.ts      writeClaudeCodeConfig
test/unit/*.test.ts
test/integration/*.test.ts
test/fixtures/workspace/     fixture folder opened by integration tests
README.md
```

---

### Task 1: Scaffold + EOL helpers + applyEdits

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` (`node_modules/`, `out/`, `.vscode-test/`), `src/core/eol.ts`, `src/core/proposal.ts`
- Test: `test/unit/eol.test.ts`, `test/unit/proposal.test.ts`

**Interfaces:**
- Produces:
  - `normalizeEol(text: string): string` — `\r\n` → `\n`
  - `detectEol(text: string): '\r\n' | '\n'` — `'\r\n'` if text contains any `\r\n`, else `'\n'`
  - `withEol(lfText: string, eol: '\r\n' | '\n'): string`
  - `interface TextEdit { oldText: string; newText: string }`
  - `type Proposal = { kind: 'create'; path: string; content: string } | { kind: 'edit'; path: string; edits: TextEdit[] }`
  - `applyEdits(original: string, edits: TextEdit[]): { ok: true; text: string } | { ok: false; error: string }` — inputs and output are LF-normalized; edits applied in order, each against the result of the previous.

- [ ] **Step 1: Scaffold.** `package.json`: `name: "claudetype"`, `displayName: "ClaudeType"`, `main: "./out/src/extension.js"`, `engines.vscode: "^1.101.0"`, `activationEvents: ["onStartupFinished"]`, scripts `compile: tsc -p .`, `test:unit: vitest run`, `test:integration: vscode-test`, `test: npm run test:unit && npm run compile && npm run test:integration`. Deps: `@modelcontextprotocol/sdk`, `zod`, `diff`. DevDeps: `typescript`, `@types/node`, `@types/vscode@~1.101.0`, `vitest`, `@vscode/test-cli`, `@vscode/test-electron`, `@types/mocha`, plus `@types/diff` only if the installed `diff` lacks bundled types. `tsconfig.json`: `module: node16`, `target: ES2022`, `strict`, `rootDir: "."`, `outDir: "out"`, include `src`, `test/integration`. `vitest.config.ts` includes only `test/unit/**/*.test.ts`. Run `npm install`.

- [ ] **Step 2: Write failing tests**

```ts
// test/unit/eol.test.ts
expect(normalizeEol('a\r\nb\r\n')).toBe('a\nb\n');
expect(detectEol('a\r\nb')).toBe('\r\n');
expect(detectEol('a\nb')).toBe('\n');
expect(withEol('a\nb\n', '\r\n')).toBe('a\r\nb\r\n');

// test/unit/proposal.test.ts
test('applies sequential edits', () =>
  expect(applyEdits('a\nb\nc\n', [{ oldText: 'b', newText: 'B' }, { oldText: 'B\nc', newText: 'X' }]))
    .toEqual({ ok: true, text: 'a\nX\n' }));
test('not found', () =>
  expect(applyEdits('a\n', [{ oldText: 'z', newText: 'y' }])).toEqual({ ok: false, error: 'old_text not found (edit 1)' }));
test('ambiguous', () =>
  expect(applyEdits('x\nx\n', [{ oldText: 'x', newText: 'y' }]))
    .toEqual({ ok: false, error: 'old_text matches 2 places (edit 1); include more surrounding text' }));
test('empty oldText', () =>
  expect(applyEdits('a', [{ oldText: '', newText: 'y' }])).toEqual({ ok: false, error: 'old_text must not be empty (edit 1)' }));
test('error index is 1-based per edit', () =>
  expect(applyEdits('a\n', [{ oldText: 'a', newText: 'b' }, { oldText: 'a', newText: 'c' }]))
    .toEqual({ ok: false, error: 'old_text not found (edit 2)' }));
test('CRLF in oldText/newText is normalized', () =>
  expect(applyEdits('a\nb\n', [{ oldText: 'a\r\nb', newText: 'c\r\nd' }])).toEqual({ ok: true, text: 'c\nd\n' }));
```

- [ ] **Step 3: Run** `npx vitest run` — expected FAIL (modules missing).
- [ ] **Step 4: Implement** `src/core/eol.ts` and `src/core/proposal.ts` per Interfaces. `applyEdits` normalizes `original`, `oldText`, `newText` with `normalizeEol`; counts occurrences with `indexOf` loop (non-overlapping); replaces the single occurrence literally (no regex, no `$` substitution).
- [ ] **Step 5: Run** `npx vitest run` — expected PASS. `npx tsc -p .` — no errors.
- [ ] **Step 6: Commit** `feat: scaffold extension and add edit application`

---

### Task 2: Typing model

**Files:**
- Create: `src/core/typingModel.ts`
- Test: `test/unit/typingModel.test.ts`

**Interfaces:**
- Consumes: none (inputs already LF-normalized by caller).
- Produces:
  - `type LineKind = 'context' | 'added' | 'deleted'`
  - `interface DisplayLine { kind: LineKind; text: string }` (text excludes newline)
  - `buildDisplay(original: string, proposed: string): DisplayLine[]` — line diff via `diffLines` from `diff`; a trailing newline does not produce an extra empty line; for a new file pass `original = ''`.
  - `interface OffsetRange { start: number; end: number }` (half-open, offsets into `displayText`)
  - `class TypingModel`:
    - `constructor(lines: DisplayLine[])`
    - `readonly displayText: string` — all lines joined with `\n` (no trailing newline)
    - `readonly total: number` — count of typable characters
    - `get typed(): number`
    - `get isComplete(): boolean` — `typed === total`
    - `get cursor(): number` — display offset of next typable char; `displayText.length` when complete
    - `type(ch: string): 'ok' | 'wrong'` — `'\n'` is how Enter is sent. If `errors` is non-empty, `ch` is appended to `errors` and the result is `'wrong'`, even if it matches. Otherwise a match advances by one (`'ok'`) and a mismatch starts `errors` (`'wrong'`).
    - `backspace(): boolean` — removes the last character of `errors`; returns `false` (and does nothing) when `errors` is empty
    - `get errors(): string` — mistyped characters pending deletion, in typed order
    - `ghostRanges(): OffsetRange[]`, `deletedRanges(): OffsetRange[]` — for decorations; ghost = untyped typable chars plus auto-filled chars not yet passed

**Typable characters (decided):** for each `added` line, every character after its leading whitespace except `\t`, plus the line's `\n` separator if it is not the last line of `displayText`. Characters of `context` and `deleted` lines and their separators are never typable. After any `'ok'`, the cursor skips forward past non-typable characters.

- [ ] **Step 1: Write failing tests**

```ts
test('context and added lines', () => {
  const lines = buildDisplay('a\nc\n', 'a\nb\nc\n');
  expect(lines).toEqual([{ kind: 'context', text: 'a' }, { kind: 'added', text: 'b' }, { kind: 'context', text: 'c' }]);
});
test('changed line = deleted + added', () => {
  expect(buildDisplay('x = 1\n', 'x = 2\n')).toEqual([{ kind: 'deleted', text: 'x = 1' }, { kind: 'added', text: 'x = 2' }]);
});
test('leading whitespace auto-filled, newline typed', () => {
  const m = new TypingModel([{ kind: 'added', text: '  ab' }, { kind: 'context', text: 'z' }]);
  expect(m.total).toBe(3);                 // a, b, \n
  expect(m.cursor).toBe(2);                // skipped two spaces
  expect(m.type('b')).toBe('wrong');
  expect(m.typed).toBe(0);
  expect(m.errors).toBe('b');
  expect(m.type('a')).toBe('wrong');       // correct key still wrong while errors pending
  expect(m.errors).toBe('ba');
  expect(m.backspace()).toBe(true);
  expect(m.backspace()).toBe(true);
  expect(m.backspace()).toBe(false);       // nothing left; cannot un-type
  expect(m.errors).toBe('');
  expect(m.type('a')).toBe('ok');
  expect(m.type('b')).toBe('ok');
  expect(m.type('\n')).toBe('ok');
  expect(m.isComplete).toBe(true);
  expect(m.cursor).toBe(m.displayText.length);
});
test('whitespace-only added line needs only Enter', () => {
  const m = new TypingModel([{ kind: 'added', text: '    ' }, { kind: 'added', text: 'x' }]);
  expect(m.total).toBe(2);                 // \n, x
});
test('last line has no typable newline', () => {
  expect(new TypingModel([{ kind: 'added', text: 'ab' }]).total).toBe(2);
});
test('tabs auto-filled', () => {
  expect(new TypingModel([{ kind: 'added', text: 'a\tb' }]).total).toBe(2);
});
test('deletion-only proposal has nothing to type', () => {
  const m = new TypingModel(buildDisplay('a\nb\n', 'a\n'));
  expect(m.total).toBe(0);
  expect(m.isComplete).toBe(true);
  expect(m.deletedRanges()).toEqual([{ start: 2, end: 3 }]);
});
test('backspace never removes correctly typed chars', () => {
  const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
  m.type('a');
  expect(m.backspace()).toBe(false);
  expect(m.typed).toBe(1);
});
test('wrong Enter is a red error too', () => {
  const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
  expect(m.type('\n')).toBe('wrong');
  expect(m.errors).toBe('\n');
});
test('ghost ranges shrink as you type', () => {
  const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
  expect(m.ghostRanges()).toEqual([{ start: 0, end: 2 }]);
  m.type('a');
  expect(m.ghostRanges()).toEqual([{ start: 1, end: 2 }]);
});
```

- [ ] **Step 2: Run** `npx vitest run test/unit/typingModel.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/core/typingModel.ts`. Precompute an ordered array of typable display offsets in the constructor; `typed` indexes into it. `ghostRanges` merges adjacent offsets from `typable[typed..]` plus auto-filled offsets after the cursor within added lines into ranges.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: add typing model`

---

### Task 3: MCP server

**Files:**
- Create: `src/mcp/server.ts`, `src/core/port.ts`
- Test: `test/unit/server.test.ts`, `test/unit/port.test.ts`

**Interfaces:**
- Consumes: `Proposal`, `TextEdit` (Task 1).
- Produces:
  - `interface ProposalHandler { handle(proposal: Proposal, signal: AbortSignal): Promise<string> }` — returns the tool result text.
  - `startMcpServer(opts: { port: number; handler: ProposalHandler }): Promise<{ port: number; url: string; close(): Promise<void> }>` — `port: 0` picks a free port; `url` is `http://127.0.0.1:<port>/mcp`. Rejects with the `EADDRINUSE` error if the port is taken.
  - `portForWorkspace(folderPath: string): number` — `47000 + (fnv1a32(folderPath.toLowerCase().replace(/\\/g, '/')) % 1000)`.

**Tools (exact names, zod input schemas):**
- `propose_new_file` `{ path: string, content: string }` — description: "Create a new file. The developer must retype it by hand in ClaudeType before it is written. Blocks until they finish or reject. Paths are relative to the workspace root."
- `propose_edit` `{ path: string, edits: Array<{ old_text: string, new_text: string }> (min 1) }` — description: "Edit an existing file by exact text replacement; each old_text must match exactly once. The developer must retype the changed lines by hand before the edit is written. Blocks until they finish or reject." Map `old_text`/`new_text` → `oldText`/`newText`.

Server is stateless Streamable HTTP (SDK `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined`, a new `McpServer` per POST, as in the SDK's stateless example), on Node `http`, listening on `127.0.0.1`. Tool callback passes `extra.signal` to `handler.handle`. While waiting, if the request carries `_meta.progressToken`, send a `notifications/progress` every 10 s (incrementing `progress`) so clients that reset timeouts on progress keep waiting. Return `{ content: [{ type: 'text', text: result }] }`.

- [ ] **Step 1: Write failing tests** (use the SDK's `Client` + `StreamableHTTPClientTransport` against `startMcpServer({ port: 0, handler: fake })`):

```ts
test('port is stable and in range', () => {
  expect(portForWorkspace('C:\\Proj')).toBe(portForWorkspace('c:/proj'));
  const p = portForWorkspace('/home/a/x'); expect(p).toBeGreaterThanOrEqual(47000); expect(p).toBeLessThan(48000);
});
test('lists both tools', async () => {
  expect((await client.listTools()).tools.map(t => t.name).sort()).toEqual(['propose_edit', 'propose_new_file']);
});
test('blocks until handler resolves and maps arguments', async () => {
  let release!: (s: string) => void;
  const fake = { handle: vi.fn(() => new Promise<string>(r => (release = r))) };
  // start server with fake, connect client
  const call = client.callTool({ name: 'propose_edit', arguments: { path: 'a.ts', edits: [{ old_text: 'x', new_text: 'y' }] } });
  await vi.waitFor(() => expect(fake.handle).toHaveBeenCalled());
  expect(fake.handle.mock.calls[0][0]).toEqual({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'x', newText: 'y' }] });
  release('applied: a.ts');
  expect((await call).content).toEqual([{ type: 'text', text: 'applied: a.ts' }]);
});
test('client abort fires the handler signal', async () => {
  // handler records signal; call with AbortController via request options; abort; expect signal.aborted === true
});
test('binds loopback only', async () => {
  expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
});
```

- [ ] **Step 2: Run** `npx vitest run test/unit/server.test.ts test/unit/port.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/core/port.ts` and `src/mcp/server.ts` per Interfaces.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: add MCP server with blocking propose tools`

---

### Task 4: Typing controller (editor UI)

**Files:**
- Create: `src/session/typingController.ts`, `.vscode-test.mjs`, `test/fixtures/workspace/.gitkeep`
- Modify: `package.json` (contributes: commands, keybindings)
- Test: `test/integration/typingController.test.ts`

**Interfaces:**
- Consumes: `TypingModel`, `OffsetRange` (Task 2).
- Produces:
  - `type ControllerOutcome = 'completed' | 'cancelled' | 'closed'`
  - `class TypingController implements vscode.Disposable`:
    - `static open(model: TypingModel, realPath: string): Promise<TypingController>`
    - `readonly done: Promise<ControllerOutcome>`
    - `readonly document: vscode.TextDocument`
    - `handleType(text: string): void`
    - `cancel(): void` — resolves `done` with `'cancelled'`
    - `handleBackspace(): void` — `model.backspace()` and redraw
  - `registerSessionCommands(getActive: () => TypingController | undefined): vscode.Disposable[]` — registers `claudetype.typeNewline`, `claudetype.backspace`, `claudetype.blocked`, `claudetype.cancelSession`.

**Decided behavior:**
- Temp file: `path.join(os.tmpdir(), 'claudetype', randomUUID(), '<name>.claudetype<ext>')` (e.g. `foo.claudetype.ts`, so language mode follows the extension), written with `model.displayText`, opened with `preview: false`. Deleted (with its folder) when the session ends; the tab is closed.
- While open, the controller registers the `type` command: if the active editor's document is this session's document, call `handleType(args.text)` per character; otherwise forward to `default:type`. Disposed when the session ends.
- Keybindings in `package.json`, all with `when: "claudetype.typing"`: `enter` → `claudetype.typeNewline`; `backspace` → `claudetype.backspace`; `tab`, `delete`, `ctrl+backspace`/`alt+backspace`, `ctrl+v`/`cmd+v`, `ctrl+x`/`cmd+x`, `shift+insert` → `claudetype.blocked` (no-op). Context key `claudetype.typing` is true iff the active editor shows the session document.
- `onDidChangeTextDocument` on the session document: replace the full range with `model.displayText` and save (guard flag suppresses the echo event).
- Decorations: ghost `opacity: '0.35'`; deleted `textDecoration: 'line-through'`, `opacity: '0.6'`, color `new ThemeColor('errorForeground')`; pending `model.errors` → a `before` decoration on a zero-width range at `model.cursor` with `contentText` = errors (each `\n` shown as `↵`), color `new ThemeColor('errorForeground')`, background `new ThemeColor('inputValidation.errorBackground')`. While errors are pending the status bar reads `$(keyboard) ClaudeType <typed>/<total> — backspace <n>`. (Caret placement relative to the injected red text is cosmetic; put it after the red text if VS Code allows, otherwise leave it.) Selection is set to `model.cursor` and revealed (`InCenterIfOutsideViewport`) after each keystroke.
- Status bar: `$(keyboard) ClaudeType <typed>/<total>` and a `$(close) Reject` item bound to `claudetype.cancelSession`.
- When `model.isComplete` after a keystroke, resolve `'completed'`. If `model.total === 0` on open (deletion only), show an info message `ClaudeType: apply the deletion in <name>?` with buttons `Apply` / `Reject` → `'completed'` / `'cancelled'`.
- Closing the session tab (via `window.tabGroups.onDidChangeTabs`) resolves `'closed'`.

- [ ] **Step 1: Configure integration tests.** `.vscode-test.mjs`: files `out/test/integration/**/*.test.js`, `workspaceFolder: 'test/fixtures/workspace'`, mocha `timeout: 20000`.
- [ ] **Step 2: Write failing tests**

```ts
test('mistakes must be backspaced; correct chars advance; Enter via typeNewline', async () => {
  const model = new TypingModel([{ kind: 'added', text: 'ab' }, { kind: 'added', text: 'c' }]);
  const c = await TypingController.open(model, fixturePath('x.ts'));
  await vscode.commands.executeCommand('type', { text: 'z' }); assert.strictEqual(model.errors, 'z');
  await vscode.commands.executeCommand('type', { text: 'a' }); assert.strictEqual(model.typed, 0);
  await vscode.commands.executeCommand('claudetype.backspace');
  await vscode.commands.executeCommand('claudetype.backspace');
  assert.strictEqual(model.errors, '');
  assert.strictEqual(c.document.getText(), model.displayText);   // red text never enters the document
  await vscode.commands.executeCommand('type', { text: 'ab' }); assert.strictEqual(model.typed, 2);
  await vscode.commands.executeCommand('claudetype.typeNewline');
  await vscode.commands.executeCommand('type', { text: 'c' });
  assert.strictEqual(await c.done, 'completed');
});
test('external edits are reverted', async () => {
  // open session; apply WorkspaceEdit inserting 'PASTED' into c.document; await a tick
  // assert c.document.getText() === model.displayText; c.cancel()
});
test('cancel resolves cancelled and closes the tab', async () => {
  // c.cancel(); assert await c.done === 'cancelled'; no tab with c.document.uri remains
});
test('closing the tab resolves closed', async () => {
  // close the tab via tabGroups.close; assert await c.done === 'closed'
});
test('type outside a session reaches the normal editor', async () => {
  // with no session open, open an untitled doc, executeCommand('type', {text:'q'}); assert doc text === 'q'
});
```

- [ ] **Step 3: Run** `npm run compile && npm run test:integration` — FAIL.
- [ ] **Step 4: Implement** `src/session/typingController.ts` and the `package.json` contributions per the decided behavior.
- [ ] **Step 5: Run** — PASS.
- [ ] **Step 6: Commit** `feat: add typing session editor`

---

### Task 5: Session manager + extension wiring

**Files:**
- Create: `src/session/sessionManager.ts`, `src/extension.ts`
- Modify: `package.json` (`contributes.configuration`: `claudetype.port`, number, default `0`, description "Port for the ClaudeType MCP server. 0 derives a stable port from the workspace path.")
- Test: `test/integration/sessionManager.test.ts`

**Interfaces:**
- Consumes: `Proposal`, `applyEdits`, `normalizeEol`, `detectEol`, `withEol` (Task 1); `buildDisplay`, `TypingModel` (Task 2); `ProposalHandler`, `startMcpServer`, `portForWorkspace` (Task 3); `TypingController`, `registerSessionCommands` (Task 4).
- Produces:
  - `class SessionManager implements ProposalHandler, vscode.Disposable` — `constructor(workspaceRoot: vscode.Uri)`, `handle(proposal, signal)`, `readonly active: TypingController | undefined`, `readonly queueLength: number`.
  - `activate(context): Promise<{ sessionManager: SessionManager; serverUrl: string } | undefined>` — returns the API for tests; `undefined` when no workspace folder is open.

**Decided behavior (`handle`):**
1. Enqueue `{ proposal, signal, resolve }`; proposals run strictly one at a time in arrival order. If `signal` aborts while queued, remove it and resolve `rejected by developer` (the agent has gone; the text is never read).
2. On dequeue: resolve path against the workspace root (absolute paths accepted if inside it); validate in this order, returning the matching error string from the table without opening a session: outside workspace → unsaved changes in an open dirty document → create on existing / edit on missing → `applyEdits` failure.
3. Snapshot the real file's raw text (`''` for create). Build `TypingModel(buildDisplay(normalizeEol(snapshot), proposedLF))` and open a `TypingController`.
4. If `signal` aborts during the session: `cancel()` the controller, show `ClaudeType: the agent stopped waiting; session closed.`, and move to the next item.
5. On `'cancelled'` or `'closed'` → `rejected by developer`.
6. On `'completed'`: re-read the real file; if its raw text ≠ snapshot (or, for create, it now exists) → the `rejected: … changed …` text. Otherwise write `withEol(proposedLF, detectEol(snapshot))` via `vscode.workspace.fs.writeFile` (create parent folders for new files) and return `applied: <relPath>`.

**`activate`:** pick the first workspace folder (return `undefined` if none); port = `claudetype.port` or `portForWorkspace(folder.uri.fsPath)`; `startMcpServer`; on `EADDRINUSE` show an error naming the port and the setting. Register session commands and dispose everything on deactivate.

- [ ] **Step 1: Write failing tests** (call `api.sessionManager.handle` directly; drive typing with the `type` and `claudetype.typeNewline` commands; fixture files created fresh per test):

```ts
test('edit applied after typing', async () => {
  write('a.ts', 'one\nthree\n');
  const r = mgr.handle({ kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one\n', newText: 'one\ntwo\n' }] }, signal());
  await typeAll('two\n');
  assert.strictEqual(await r, 'applied: a.ts');
  assert.strictEqual(read('a.ts'), 'one\ntwo\nthree\n');
});
test('CRLF file stays CRLF', async () => {
  write('c.ts', 'one\r\nthree\r\n');
  // propose inserting 'two' with LF old_text; type it; expect file === 'one\r\ntwo\r\nthree\r\n'
});
test('new file created in a new folder', async () => {
  // propose_new_file 'sub/n.ts' content 'hi\n'; type 'hi'; expect 'applied: sub/n.ts' and file content 'hi\n'
});
test('cancel → rejected by developer, file untouched', async () => {});
test('closing the tab → rejected by developer', async () => {});
test('real file changed during session → rejected changed', async () => {
  // start edit session; write('a.ts', 'other\n'); finish typing;
  // expect 'rejected: a.ts changed while you were waiting; read it again and propose a new edit' and file === 'other\n'
});
test('second proposal queues until first resolves', async () => {
  // r1 = handle(p1); r2 = handle(p2); assert mgr.queueLength === 1; type p1; await r1;
  // assert mgr.active is p2's session; type p2; await r2 resolves 'applied: …'
});
test('abort during session closes it and starts the next', async () => {});
test('validation errors return immediately', async () => {
  // create on existing, edit on missing, '../x.ts', ambiguous old_text, dirty open document — each exact string from the table
});
test('deletion-only edit applies after confirming', async () => {
  // stub window.showInformationMessage to return 'Apply'; expect 'applied: …' and the line removed
});
```

- [ ] **Step 2: Run** `npm run compile && npm run test:integration` — FAIL.
- [ ] **Step 3: Implement** `src/session/sessionManager.ts` and `src/extension.ts` per decided behavior.
- [ ] **Step 4: Run** `npm test` — all unit and integration tests PASS.
- [ ] **Step 5: Manual check.** Press F5 (Extension Development Host) on a scratch folder; `curl -s -X POST http://127.0.0.1:<port>/mcp -H "content-type: application/json" -H "accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` lists both tools.
- [ ] **Step 6: Commit** `feat: wire session manager and MCP server into the extension`

---

### Task 6: Agent setup (Claude Code command, Copilot provider) + README

**Files:**
- Create: `src/setup/claudeCode.ts`, `README.md`
- Modify: `src/extension.ts`, `package.json` (`contributes.commands`: `claudetype.setupClaudeCode` "ClaudeType: Set up Claude Code for this workspace"; `contributes.mcpServerDefinitionProviders`: `[{ "id": "claudetype", "label": "ClaudeType" }]`)
- Test: `test/unit/claudeCode.test.ts`

**Interfaces:**
- Consumes: `serverUrl` from `startMcpServer` (Task 3), activation (Task 5).
- Produces: `writeClaudeCodeConfig(workspaceRoot: string, url: string): Promise<void>` — merges `<root>/.mcp.json` so `mcpServers.claudetype = { type: 'http', url }`; merges `<root>/.claude/settings.local.json` so `permissions.deny` contains `Edit`, `Write`, `MultiEdit`, `NotebookEdit` (deduplicated). Preserves every other key. Creates missing files/folders. If an existing file isn't valid JSON, throws `Error('<file> is not valid JSON; not modified')` and writes neither file.

- [ ] **Step 1: Write failing tests** (temp dirs via `fs.mkdtemp`):

```ts
test('creates both files from scratch', async () => {
  await writeClaudeCodeConfig(dir, 'http://127.0.0.1:47123/mcp');
  expect(readJson('.mcp.json')).toEqual({ mcpServers: { claudetype: { type: 'http', url: 'http://127.0.0.1:47123/mcp' } } });
  expect(readJson('.claude/settings.local.json')).toEqual({ permissions: { deny: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] } });
});
test('merges without losing existing entries', async () => {
  writeJson('.mcp.json', { mcpServers: { other: { command: 'x' } } });
  writeJson('.claude/settings.local.json', { permissions: { allow: ['Bash(ls)'], deny: ['Write'] }, model: 'opus' });
  await writeClaudeCodeConfig(dir, URL);
  expect(readJson('.mcp.json').mcpServers.other).toEqual({ command: 'x' });
  expect(readJson('.claude/settings.local.json')).toEqual({
    permissions: { allow: ['Bash(ls)'], deny: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'] }, model: 'opus' });
});
test('invalid JSON is left alone', async () => {
  writeRaw('.mcp.json', '{oops');
  await expect(writeClaudeCodeConfig(dir, URL)).rejects.toThrow('.mcp.json is not valid JSON; not modified');
  expect(exists('.claude/settings.local.json')).toBe(false);
});
```

- [ ] **Step 2: Run** `npx vitest run test/unit/claudeCode.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/setup/claudeCode.ts` (parse both files before writing either). In `src/extension.ts`: register `claudetype.setupClaudeCode` → `writeClaudeCodeConfig(root, serverUrl)`, then info message `ClaudeType: Claude Code configured. Restart Claude Code in this folder to pick it up.`; register `vscode.lm.registerMcpServerDefinitionProvider('claudetype', { provideMcpServerDefinitions: () => [new vscode.McpHttpServerDefinition('ClaudeType', vscode.Uri.parse(serverUrl))] })`.
- [ ] **Step 4: Verify the tool-call timeout.** Look up in the Claude Code docs (code.claude.com) how long it waits on an MCP tool call and which setting or env var extends it (expected: `MCP_TOOL_TIMEOUT`). Confirm by running a real proposal from Claude Code and waiting past 2 minutes before finishing. Record the finding in the README.
- [ ] **Step 5: Write `README.md`**: what it does (one paragraph); setup for Claude Code (run the command; restart; set the timeout from Step 4); setup for Copilot agent mode (server appears automatically; untick its built-in edit tools in the tools picker); Cline (add the server URL manually; disable its file-edit tools); how a session works (faded text, Enter for newlines, red mistakes that must be backspaced, Reject button, closing the tab rejects); known gaps: agents can still change files through shell commands, conflicts with other extensions that override `type` (e.g. VSCodeVim) while a session is open, no delete/rename.
- [ ] **Step 6: Run** `npm test` — PASS.
- [ ] **Step 7: Commit** `feat: add agent setup command, Copilot MCP provider and README`
