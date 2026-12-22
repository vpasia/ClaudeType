# VSIX Packaging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm install` then `npm run package` produces an installable `claudetype-<version>.vsix` on any OS, and the README explains how to build and install it.

**Architecture:** An npm script cleans `out/`, compiles with `tsc`, and runs a pinned `@vscode/vsce` with flags that suppress its interactive prompts. A `.vscodeignore` limits the package to runtime files. No new source code.

**Tech Stack:** npm scripts, `@vscode/vsce`, TypeScript compiler (already present).

**Spec:** `docs/superpowers/specs/2026-12-21-vsix-packaging-design.md`

## Global Constraints

- Cross-platform: no bash- or PowerShell-only syntax in scripts (no `rm -rf`, no `&&` inside quoted shell strings beyond npm's own chaining, no env-var prefixes). Use `node -e` for file operations.
- No interactive prompts: `vsce package --allow-missing-repository --skip-license`.
- Package contents: `package.json`, `README.md`, `out/src/**`, production deps (`@modelcontextprotocol/sdk`, `diff`, `zod` and their deps) only. vsce also adds its own `extension.vsixmanifest` / `[Content_Types].xml`.
- Output: `claudetype-<version>.vsix` in the repo root (currently `claudetype-0.0.1.vsix`), ignored by git.
- No tests run during packaging; no auto-install; no bundler.
- Commits: per the user's global rules, never commit on your own. At each commit step, ask the user whether to commit, have them supply the message, show it, and commit only after they approve that exact message.

## Review Focus

1. **Stale files in `out/`**: `tsc` never deletes outputs of removed/renamed sources, so a user who pulls an update would package dead `.js` files. Expect: the package reflects current sources only. (Task 1 cleans `out/` first; Step 4 checks it.)
2. **Dev dependencies leaking into the `.vsix`** (`typescript`, `vitest`, `@vscode/test-electron`, `@vscode/vsce` itself): would bloat the file by tens of MB. Expect: absent. (Task 1 Step 3 check.)
3. **Relative links in README**: with no `repository` field, vsce fails on relative links/images in README it can't rewrite. Expect: the new README section uses only absolute URLs or none. (Task 2 Step 3 re-packages.)
4. **Repo path containing spaces** (e.g. `C:\Users\...\RiceBowl Programs\ClaudeType`): expect packaging to succeed. (Verified by running in this repo.)
5. **Running `npm run package` twice**: expect the existing `.vsix` to be overwritten without a prompt, exit code 0. (Task 1 Step 5.)

---

### Task 1: `npm run package` produces a clean `.vsix`

**Files:**
- Modify: `package.json` (`scripts`, `devDependencies`)
- Create: `.vscodeignore`
- Modify: `.gitignore`

**Interfaces:**
- Produces: `npm run package` → `claudetype-0.0.1.vsix` in repo root (Task 2 documents this command and file name).

- [ ] **Step 1: Confirm the command does not exist yet**

Run: `npm run package`
Expected: fails with `Missing script: "package"`.

- [ ] **Step 2: Add packaging**

- `npm install --save-dev @vscode/vsce` (pins the current version with `^`).
- Add to `scripts`:
  - `"clean": "node -e \"require('fs').rmSync('out',{recursive:true,force:true})\""`
  - `"package": "npm run clean && npm run compile && vsce package --allow-missing-repository --skip-license"`
- Create `.vscodeignore` excluding: `src/**`, `test/**`, `out/test/**`, `docs/**`, `.superpowers/**`, `.vscode-test/**`, `.vscode-test.mjs`, `vitest.config.mts`, `tsconfig.json`, `CLAUDE.md`, `.gitignore`, `**/*.map`, `*.vsix`.
- Append `*.vsix` to `.gitignore`.

- [ ] **Step 3: Check the package contents**

Run: `npm run compile && npx vsce ls --allow-missing-repository`
Expected: top-level entries are only `package.json`, `README.md`, `out/src/**/*.js`, and `node_modules/**` for production deps. No `src/`, `test/`, `out/test/`, `docs/`, `.superpowers/`, `CLAUDE.md`, `tsconfig.json`. No `node_modules/typescript`, `node_modules/vitest`, `node_modules/@vscode/vsce`, `node_modules/@vscode/test-electron`. `node_modules/@modelcontextprotocol/sdk`, `node_modules/diff`, `node_modules/zod` present. Adjust `.vscodeignore` until this holds.

- [ ] **Step 4: Package, including the stale-output case**

Run: `node -e "require('fs').writeFileSync('out/src/stale.js','')"` then `npm run package`
Expected: exit 0, no prompts, `claudetype-0.0.1.vsix` in repo root; `npx vsce ls --allow-missing-repository` (after the package run) does not list `out/src/stale.js`, and `out/src/stale.js` no longer exists.

- [ ] **Step 5: Re-run packaging**

Run: `npm run package` again.
Expected: exit 0, no prompt, `.vsix` overwritten (new modified time).

- [ ] **Step 6: Install into an isolated extensions folder**

Run (scratch dir, so the user's own VS Code is untouched):
`code --extensions-dir "<scratchpad>/ext" --install-extension claudetype-0.0.1.vsix` then `code --extensions-dir "<scratchpad>/ext" --list-extensions`
Expected: install succeeds; the list contains `claudetype.claudetype`. If `code` is not on PATH, report that and skip; do not install into the user's real profile.

- [ ] **Step 7: Existing checks still pass**

Run: `npm run test:unit` and `git status --short`
Expected: unit tests pass; status shows `package.json`, `package-lock.json`, `.vscodeignore`, `.gitignore` (plus the spec and plan docs); no `.vsix`.

- [ ] **Step 8: Commit (only with the user's approval)**

Ask the user whether to commit `package.json`, `package-lock.json`, `.vscodeignore`, `.gitignore`, the spec and this plan. If yes, ask for the message, show it, and commit only after explicit approval.

---

### Task 2: README "Build and install" section

**Files:**
- Modify: `README.md` (new `## Build and install` section between the intro paragraph and `## Setup`)

**Interfaces:**
- Consumes: `npm run package` and output name `claudetype-<version>.vsix` from Task 1.

- [ ] **Step 1: Write the section**

Content, in order:
1. Prerequisites: Git, Node.js with npm, VS Code 1.101 or later.
2. Build: `git clone <repo URL>` / `cd ClaudeType` / `npm install` / `npm run package` → produces `claudetype-0.0.1.vsix` (name follows the version in `package.json`).
3. Install, either:
   - `code --install-extension claudetype-0.0.1.vsix`; on macOS, if `code` is not found, run **Shell Command: Install 'code' command in PATH** from VS Code's Command Palette first;
   - or Extensions view → `…` menu → **Install from VSIX…** → pick the file.
4. Run **Developer: Reload Window**, then continue with Setup below.
5. Updating: `git pull`, `npm install`, `npm run package`, install the new `.vsix` the same way.

Use a placeholder like `<repo URL>` for the clone URL (no remote is configured). No relative links or images (Review Focus 3).

- [ ] **Step 2: Check the commands match `package.json`**

Run: `npm run` (lists scripts)
Expected: `package` is listed; the README names no script that isn't.

- [ ] **Step 3: Re-package with the new README**

Run: `npm run package`
Expected: exit 0, no warnings about README links.

- [ ] **Step 4: Commit (only with the user's approval)**

Ask the user whether to commit `README.md`. If yes, ask for the message, show it, and commit only after explicit approval.
