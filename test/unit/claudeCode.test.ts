import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeClaudeCodeConfig } from '../../src/setup/claudeCode';

const URL = 'http://127.0.0.1:47123/mcp';
let dir: string;

beforeEach(async () => { dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'claudetype-')); });
afterEach(async () => { await fs.promises.rm(dir, { recursive: true, force: true }); });

const readJson = (p: string) => JSON.parse(fs.readFileSync(path.join(dir, p), 'utf8'));
const writeRaw = (p: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
  fs.writeFileSync(path.join(dir, p), s);
};
const writeJson = (p: string, v: unknown) => writeRaw(p, JSON.stringify(v));
const exists = (p: string) => fs.existsSync(path.join(dir, p));

test('creates both files from scratch', async () => {
  await writeClaudeCodeConfig(dir, URL);
  expect(readJson('.mcp.json')).toEqual({ mcpServers: { claudetype: { type: 'http', url: URL } } });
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

test('invalid settings JSON leaves .mcp.json unwritten', async () => {
  writeRaw('.claude/settings.local.json', '{oops');
  await expect(writeClaudeCodeConfig(dir, URL)).rejects.toThrow('settings.local.json is not valid JSON; not modified');
  expect(exists('.mcp.json')).toBe(false);
});
