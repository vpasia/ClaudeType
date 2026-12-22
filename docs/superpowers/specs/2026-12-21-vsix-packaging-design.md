# VSIX packaging script — design

## Intent

People install ClaudeType by cloning the repo and building it themselves. They need one command that produces an installable `.vsix` on Windows, macOS and Linux, and README instructions for building and installing it into VS Code.

## Goals

- `npm install` then `npm run package` produces `claudetype-<version>.vsix` in the repo root, on any OS, from a fresh clone, with no interactive prompts.
- The `.vsix` contains only what the extension needs at runtime: `package.json`, `README.md`, `out/src/**`, and production dependencies (`@modelcontextprotocol/sdk`, `diff`, `zod`).
- README section on building and installing the `.vsix`.

## Non-goals

- Publishing to the VS Code Marketplace or Open VSX; prebuilt release artifacts; CI.
- Auto-installing into VS Code from the script.
- Running tests as part of packaging (integration tests download VS Code; packaging only compiles).
- Bundling/minifying (esbuild etc.).

## Anti-goals

- Anything OS-specific in the build (bash- or PowerShell-only steps, `rm -rf`, etc.).
- A prompt that stalls the command, such as vsce's missing-repository or missing-license questions.

## Approaches

- **npm script + `@vscode/vsce` dev dependency** (chosen). Least code; npm scripts run the same in cmd, PowerShell and sh. Output is vsce's own.
- Node script (`scripts/package.mjs`) behind `npm run package`: friendlier output, could print the exact install command or run `code --install-extension`. Rejected as more to maintain; auto-install depends on `code` being on PATH (often not on macOS).
- `npx @vscode/vsce` without a pinned dependency: rejected, vsce version would vary per user.

## Design

- Add `@vscode/vsce` to `devDependencies`.
- Add script `"package": "npm run compile && vsce package --allow-missing-repository --skip-license"`.
- Add `.vscodeignore` excluding sources, tests, docs and tooling: `src/`, `test/`, `out/test/`, `docs/`, `.superpowers/`, `.vscode-test/`, `.vscode-test.mjs`, `vitest.config.mts`, `tsconfig.json`, `CLAUDE.md`, `.gitignore`, source maps.
- Add `*.vsix` to `.gitignore`.
- README: a "Build and install" section before "Setup": prerequisites (Git, Node.js with npm; VS Code ≥ 1.101), `git clone`, `npm install`, `npm run package`, then install either with `code --install-extension claudetype-0.0.1.vsix` or via the Extensions view → `…` → **Install from VSIX…**; reload the window. Note that the `code` command may need enabling on macOS (**Shell Command: Install 'code' command in PATH**), and that updating means pulling, re-running `npm run package` and installing the new `.vsix`.

## Calls made (not discussed)

- Skip the license prompt with a flag rather than choose a license.
- Compile only; no tests in the package step.
- Ignore built `.vsix` files in git.

## Left to the builder

- Exact `.vscodeignore` patterns; verify the contents with `npx vsce ls` and confirm the installed extension activates.
- The vsce version to pin.
