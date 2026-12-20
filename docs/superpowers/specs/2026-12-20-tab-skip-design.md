# ClaudeType — Tab to Skip a Line (Design)

Date: 2026-12-20
Status: Draft, awaiting approval
Builds on: `docs/superpowers/specs/2026-12-20-claudetype-design.md`

## Intent

Developers get bored retyping long proposals. Pressing **Tab** during a typing
session fills in the rest of the line the cursor is on and moves the cursor to the
next line to type. They can skip the dull lines and keep typing the rest.

## Goals

- Tab completes the current line instantly, including its line break, and the cursor
  lands on the first character to type on the next line.
- Skipping the last line completes the session exactly as typing it would (the change
  is applied and the agent gets `applied: <relPath>`).
- Holding or repeatedly tapping Tab works smoothly.

## Non-goals (decided by the developer)

- **No trace.** Skipped lines look exactly like typed lines, progress jumps ahead, and
  the agent isn't told anything was skipped.
- **No limits.** Skipping is free: no unlock threshold, no per-session quota.
- No skip-whole-proposal button (holding Tab covers it).

## Behavior

- "The current line" is the new/changed line containing the cursor. The cursor always
  sits on a still-to-type character, so this is always well defined.
- Tab marks every remaining typable character of that line as typed, including the
  line's line break if it has a typable one (i.e. it isn't the last line of the
  display). The cursor then moves to the next typable character, which may be on a
  later added line past context/deleted lines.
- **Pending red mistakes:** Tab clears them and skips the line anyway (my call:
  skipping means giving up on that line, so making the developer backspace first
  would defeat the point).
- Tab after the session is complete, or in a session with nothing to type
  (deletion-only / nothing-to-type sessions), does nothing.
- Tab outside a typing session keeps its normal behavior (the existing
  `editorTextFocus && claudetype.typing` keybinding clause already ensures this).

## Approaches considered

1. **Skip-line step in the typing model, Tab bound to it (chosen).** Add
   `skipLine()` to `TypingModel`; rebind Tab from `claudetype.blocked` to a new
   `claudetype.skipLine` command that calls it on the active controller, redraws, and
   finishes the session if complete. One state change per press, so holding Tab
   stays fast.
2. **Fake keystrokes.** Tab feeds the expected characters through the normal typing
   path. No model change, but mistakes must be cleared first and it redraws per
   character, which lags when Tab is held on long lines. Rejected.
3. **A toolbar "Skip line" button.** Not what was asked for, and slower than a key
   that can be tapped repeatedly. Rejected.

## Design

- `src/core/typingModel.ts`: `TypingModel.skipLine(): boolean` — returns `false` and
  does nothing if the model is complete; otherwise clears `errors`, advances `typed`
  past every typable offset on the cursor's display line (through its typable line
  break, if any), and returns `true`. Unit-tested (mid-line skip, skip from line
  start, skip with pending errors, skip of the last line completes, skip over
  following context/deleted lines lands on the next added line, no-op when complete).
- `src/session/typingController.ts`: `handleSkipLine()` mirroring `handleType`'s
  guards (ignored once finished or complete); after `skipLine()`, redraw and call the
  same completion path typing uses. `registerSessionCommands` registers
  `claudetype.skipLine`.
- `package.json`: the `tab` keybinding's command becomes `claudetype.skipLine` (same
  `when` clause); add the command contribution titled
  `ClaudeType: Skip Line`.
- `README.md`: replace "Paste, cut, Delete and Tab are blocked" with Tab skipping the
  current line, and say skipped lines are applied like typed ones.
- Integration test: a session where Tab skips the first line, the rest is typed, and
  `done` resolves `'completed'`; and one where pressing Tab on every line completes
  the session.

## Left to the builder

- Exact internal representation (e.g. computing line boundaries from the existing
  typable-offset array or storing a line index per typable offset).
