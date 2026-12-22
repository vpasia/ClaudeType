# ClaudeType

ClaudeType is a VS Code extension that makes you retype code that an AI agent proposes, like a typing tutor. It runs a local MCP server (`http://127.0.0.1:<port>/mcp`) with two tools, `propose_new_file` and `propose_edit`. Each call blocks until you finish typing the proposal, then returns the result to the agent. The agent proposes and you write the code.

## Build and install

You need Git, Node.js 22 or later (with npm) and VS Code 1.101 or later. The same commands work on Windows, macOS and Linux.

1. Clone the repository and build the extension package:

   ```sh
   git clone <repo URL>
   cd ClaudeType
   npm install
   npm run package
   ```

   This creates `claudetype-0.0.1.vsix` in the repository folder (the number follows the `version` in `package.json`). vsce may print a warning suggesting the extension be bundled; it is safe to ignore.

2. Install the `.vsix` in VS Code, either way:
   - From a terminal: `code --install-extension claudetype-0.0.1.vsix`. On macOS, if `code` is not found, open the Command Palette in VS Code and run **Shell Command: Install 'code' command in PATH** first.
   - From VS Code: open the Extensions view, click the `…` menu at the top, choose **Install from VSIX…** and pick the file.

3. Run **Developer: Reload Window**, then follow [Setup](#setup) below.

To update, run `git pull`, `npm install` and `npm run package` again, then install the new `.vsix` the same way.

## Setup

### Claude Code

1. Open the workspace in VS Code and run **ClaudeType: Set up Claude Code for this workspace**. It merges `.mcp.json` (adds the `claudetype` HTTP server) and `.claude/settings.local.json` (denies `Edit`, `Write`, `MultiEdit`, `NotebookEdit` so the agent has to go through ClaudeType). Existing entries are kept. If either file is not valid JSON, nothing is written.
2. Restart Claude Code in this folder. Claude Code will ask you to approve the project `.mcp.json` server (`claudetype`) and, on first use, the `mcp__claudetype__*` tools.
3. Extend the tool-call timeout, because typing takes a while. Per the [Claude Code MCP docs](https://code.claude.com/docs/en/mcp) (not confirmed by a live run):
   - `MCP_TOOL_TIMEOUT` (milliseconds) sets the overall limit across servers; unset, the documented limit is about 28 hours. A per-server `"timeout"` (at least 1000 ms) in `.mcp.json` overrides it.
   - HTTP servers also have an idle limit: a call with no response or progress fails after **five minutes**. Typing sessions can easily exceed that, so set `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0` (no idle limit) before starting Claude Code.
   - While a call waits, the server sends a progress notification every 10 s, but only if the client supplied a progress token. That may keep Claude Code's idle timer alive; if calls still fail after five minutes, set the variable above.
   - `MCP_TIMEOUT` is different: it only covers server startup/first response.

### GitHub Copilot (agent mode)

The ClaudeType server appears automatically as an MCP server. In the chat tools picker, untick Copilot's built-in edit tools so it proposes through ClaudeType.

### Cline

Add the server URL manually as a Streamable HTTP MCP server, and disable Cline's file-edit tools.

## How a session works

- The proposed code is shown as faded text. Type it character by character.
- Enter types a newline. Backspace is available only to fix mistakes.
- Indentation, tabs, trailing spaces and non-ASCII characters (emoji, accents, em dashes) are filled in for you; you type only the printable ASCII.
- Tab skips the rest of the current line: it is filled in and you move on to the next line. Skipped lines are applied like typed ones.
- After finishing with Tab, a held Tab is ignored for about a second so it can't leak into your files or the next proposal.
- Paste, cut and Delete are blocked.
- If nothing needs typing (for example a change that only adds a trailing newline), you are asked to apply or reject it. An edit that changes nothing returns `applied` without opening a session.
- A wrong character appears in red; you must backspace it before continuing.
- Use the Reject button (or **ClaudeType: Reject Proposal**) to reject. Closing the editor tab also rejects.
- When you finish, the result goes back to the agent.

## Known gaps

- Agents can still change files through shell commands.
- Other extensions that override `type` (for example VSCodeVim) block sessions: the proposal returns an error until you disable them.
- Dead keys and IME composition cannot be used in a session.
- Only UTF-8 files can be edited; other encodings return an error.
- No delete or rename.

## Manual check

The server is stateful, so send `initialize` first and reuse the returned `mcp-session-id` header on later requests; a bare `tools/list` returns 400. Streamable HTTP also requires `Accept: application/json, text/event-stream`. Replace `<port>` with the server's port (bash):

```sh
URL=http://127.0.0.1:<port>/mcp
H=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream')

# 1. initialize, capturing the session id from the response headers
SID=$(curl -s -D - -o /dev/null "${H[@]}" "$URL" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}' \
  | tr -d '\r' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}')

# 2. finish the handshake
curl -s "${H[@]}" -H "mcp-session-id: $SID" "$URL" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'

# 3. list the tools
curl -s "${H[@]}" -H "mcp-session-id: $SID" "$URL" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

## Design & Development
Built with assistance from Claude Code, with the concept, design, user experience, and overall workflow independently designed.