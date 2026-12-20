# ClaudeType

ClaudeType is a VS Code extension that makes you retype code that an AI agent proposes, like a typing tutor. It runs a local MCP server (`http://127.0.0.1:<port>/mcp`) with two tools, `propose_new_file` and `propose_edit`. Each call blocks until you finish typing the proposal, then returns the result to the agent. The agent proposes and you write the code.

## Setup

### Claude Code

1. Open the workspace in VS Code and run **ClaudeType: Set up Claude Code for this workspace**. It merges `.mcp.json` (adds the `claudetype` HTTP server) and `.claude/settings.local.json` (denies `Edit`, `Write`, `MultiEdit`, `NotebookEdit` so the agent has to go through ClaudeType). Existing entries are kept. If either file is not valid JSON, nothing is written.
2. Restart Claude Code in this folder.
3. Extend the tool-call timeout, because typing takes a while. Per the [Claude Code MCP docs](https://code.claude.com/docs/en/mcp) (not confirmed by a live run):
   - `MCP_TOOL_TIMEOUT` (milliseconds) sets the overall limit across servers; unset, the documented limit is about 28 hours. A per-server `"timeout"` (at least 1000 ms) in `.mcp.json` overrides it.
   - HTTP servers also have an idle limit: a call with no response or progress fails after **five minutes**. Typing sessions can easily exceed that, so set `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0` (no idle limit) before starting Claude Code.
   - `MCP_TIMEOUT` is different: it only covers server startup/first response.

### GitHub Copilot (agent mode)

The ClaudeType server appears automatically as an MCP server. In the chat tools picker, untick Copilot's built-in edit tools so it proposes through ClaudeType.

### Cline

Add the server URL manually as a Streamable HTTP MCP server, and disable Cline's file-edit tools.

## How a session works

- The proposed code is shown as faded text. Type it character by character.
- Enter types a newline. Backspace is available only to fix mistakes.
- A wrong character appears in red; you must backspace it before continuing.
- Use the Reject button (or **ClaudeType: Reject Proposal**) to reject. Closing the editor tab also rejects.
- When you finish, the result goes back to the agent.

## Known gaps

- Agents can still change files through shell commands.
- Other extensions that override `type` (for example VSCodeVim) can conflict while a session is open.
- No delete or rename.
- A change that only adds or removes a trailing newline (or creates an empty file) shows the "apply the deletion" prompt.

## Manual check

The server is stateful, so send `initialize` first and reuse the returned `mcp-session-id` header on later requests; a bare `tools/list` returns 400.
