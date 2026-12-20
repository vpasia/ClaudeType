# ClaudeType — Design

Date: 2026-12-20
Status: Draft, awaiting approval

## Intent

ClaudeType is a VS Code extension that makes a developer retype, by hand, every
line of code an AI agent wants to write. Instead of the agent editing files
directly, its proposed code shows up as faded "ghost" text that the developer
types over, typing-tutor style. Only when the developer has typed it all does the
change land in the real file.

**Why:** a lighthearted tool to keep developers on their toes — every line the
agent produces passes through the developer's own hands, so they actually read
and own it. It is a personal discipline/goof tool, not a compliance product.

## Goals

- An agent working in VS Code cannot change code without the developer retyping
  the new or changed lines.
- The typing experience feels like coding: real editor tab, syntax highlighting,
  the developer's own theme.
- Works with Claude Code first; Copilot agent mode and Cline work through the
  same mechanism with setup notes.
- The agent's view of the code always matches what is actually in the files.

## Non-goals

- Audit logs, records of who typed what, or proof for reviewers.
- Tamper resistance. If the developer turns the tool off or re-enables the
  agent's own edit tools, that's their choice.
- Speed scores, WPM, streaks, leaderboards, or other gamification (possible
  later, not now).
- Catching edits from agents that bypass the tool (the "watch and revert"
  approach — possible later add-on).
- Our own chat assistant inside VS Code.

## Anti-goals (failure even if it technically works)

- Retyping busywork that teaches nothing — e.g. retyping a whole 500-line file
  for a one-line fix, or retyping indentation. People would uninstall it.
- The agent getting confused or out of sync with the files (building on code
  that isn't there yet, or retrying edits it thinks failed).
- Paste as an escape hatch that makes the whole thing pointless.

## Approaches considered

1. **Propose-code tool (chosen).** The extension runs a local MCP server exposing
   a `propose_edit` tool. The agent's built-in file-editing tools are disabled
   in the agent's own settings, so proposing is its only way to change code.
   Each proposal becomes a typing session. Clean handoff — we know exactly what
   the agent wanted. Cost: one-time setup per agent; if the agent's edit tools
   stay enabled, it can bypass the game.
2. **Watch and undo.** Watch the workspace, detect bulk non-typed changes, revert
   them and turn them into typing sessions. Works with any agent with no setup,
   but distinguishing agent edits from paste/formatter/git checkout is
   guesswork, and the agent sees its edits vanish and gets confused. Rejected.
3. **Own chat assistant (`@claudetype`).** Full control, but only works inside
   our own chat, not with Claude Code or Copilot's agent, and needs a Copilot
   subscription for model access. Rejected.

## Decided design

### Connecting to the agent

- The extension, when activated, starts a local MCP server (in the extension
  host process) that agents connect to.
- The server exposes a tool, roughly `propose_edit`, through which the agent
  submits code changes: creating a new file or modifying an existing one.
- **The call blocks.** `propose_edit` does not return until the developer
  finishes typing the proposal (result: applied) or cancels it (result:
  rejected by developer). The agent then continues knowing the true state of the
  file.
- One proposal is typed at a time.
- Setup per agent: register the MCP server with the agent and disable the
  agent's built-in edit/write tools (Claude Code: deny its Edit/Write tools in
  settings; Copilot: untick its edit tools). Claude Code is the primary target;
  Copilot and Cline get setup notes.

### The typing session

- Opens in a normal VS Code editor tab, so syntax highlighting and theme apply.
  The ghost text is rendered over/within it.
- The agent's new or changed lines appear as faded ghost text. Each correctly
  typed character turns solid.
- A wrong character appears in red at the cursor, typing-tutor style. Further
  keys after a mistake also appear in red, even if they would have been right.
  The developer must Backspace away every red character before typing can
  continue. Backspace only removes red characters; it can't un-type correctly
  typed ones.
- **Paste is blocked** in the session.
- **Leading whitespace/indentation is filled in automatically**; the developer
  types everything else (names, symbols, logic).
- Simple progress is visible, e.g. "142 / 380 characters".

### Edits to existing files

- The session shows the surrounding existing code as normal, already-solid
  context. Only new or changed lines are ghost text to be typed.
- Deleted lines need no typing; they're removed once the developer confirms
  (e.g. on completing the session).
- On completion, the change is applied to the real file and the tool call
  returns "applied".
- New files work the same way, with every line being ghost text.

### Cancelling

- The developer can cancel a session at any time. Nothing is applied to the
  real file, and the agent receives "rejected by developer" so it can try
  something else.

## Calls made during review (not discussed with the developer — correct if wrong)

- **Overlapping proposals are queued.** If the agent sends a second proposal
  while one is open, it waits its turn rather than being rejected.
- **Any text inserted in one go counts as paste and is blocked.** That includes
  auto-closing brackets, IntelliSense/autocomplete, snippets and inline AI
  suggestions. These are turned off inside a typing session.
- **Claude Code's Bash tool is a known bypass.** With Edit/Write denied, the
  agent can still change files through shell commands. Per the non-goals, the
  setup notes warn about this. An optional Claude Code hook that blocks file
  writes from shell commands may be offered, but it's not required.
- **One server per VS Code window/workspace,** so a proposal opens in the window
  that owns the file.
- **File delete and rename are out of the first version.** They may come later
  as an extra tool.

## Left to the builder

- Exact shape of the `propose_edit` tool's input (whole new file content vs. a
  search/replace or diff format), chosen to be easy for agents to produce and
  reliable to apply. Possibly separate tools for create vs. edit.
- How the MCP server is exposed (localhost HTTP/SSE vs. other transports VS Code
  and Claude Code support) and how the agent is pointed at it.
- **Tool-call timeouts:** verify how long Claude Code (and Copilot) will wait on
  a blocking MCP tool call, and how to extend it (e.g. a config setting or MCP
  progress notifications). Document any required setting in the setup notes.
- How the ghost text and typing session are implemented on top of a text editor
  (decorations, a virtual document, etc.), and how paste is intercepted.
- What happens if the real file changes while a session is open (e.g. the
  developer edits it elsewhere) — detect and handle sensibly.
- Language, tooling and test setup for the extension (standard TypeScript VS
  Code extension is the expected default).
