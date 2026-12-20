import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const DENIED_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

type Json = Record<string, any>;

async function readJsonObject(file: string): Promise<Json> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') { return {}; }
    throw e;
  }
  if (text.trim() === '') { return {}; }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${path.basename(file)} is not valid JSON; not modified`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${path.basename(file)} is not valid JSON; not modified`);
  }
  return parsed as Json;
}

async function writeJson(file: string, value: Json): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

/** Points Claude Code at the ClaudeType server and denies its built-in edit tools. */
export async function writeClaudeCodeConfig(workspaceRoot: string, url: string): Promise<void> {
  const mcpFile = path.join(workspaceRoot, '.mcp.json');
  const settingsFile = path.join(workspaceRoot, '.claude', 'settings.local.json');

  // Parse both before writing either.
  const mcp = await readJsonObject(mcpFile);
  const settings = await readJsonObject(settingsFile);

  mcp.mcpServers = { ...(mcp.mcpServers ?? {}), claudetype: { type: 'http', url } };

  const permissions: Json = { ...(settings.permissions ?? {}) };
  const deny: string[] = Array.isArray(permissions.deny) ? permissions.deny : [];
  permissions.deny = [...new Set([...deny, ...DENIED_TOOLS])];
  settings.permissions = permissions;

  await writeJson(mcpFile, mcp);
  await writeJson(settingsFile, settings);
}
