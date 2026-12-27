// What the judges of `pairsketch mcp` share: the real command, spoken to by the official client in
// both forms of the protocol or by hand, and a `serve` beside it.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { socketPathOf } from '../../../src/server/socket.mjs';
import { PACKAGE_ROOT } from './builders.mjs';
import { startServe } from './cli-harness.mjs';
import { until } from './server-harness.mjs';

const CLI = path.join(PACKAGE_ROOT, 'src', 'cli', 'pairsketch.mjs');
/** How a client opens, by the form of the protocol. */
export const FORMS = { initialize: { mode: 'legacy' }, '2026-07-28': { mode: { pin: '2026-07-28' } } };

/** Runs `fn(call, client)` with the command started by the official client. */
export async function withClient(dir, form, fn) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', '--dir', dir], stderr: 'pipe' });
  let log = '';
  transport.stderr.on('data', (chunk) => { log += chunk; });
  const client = new Client({ name: 'judge', version: '1.0.0' }, { versionNegotiation: FORMS[form] });
  await client.connect(transport);
  try {
    return await fn((name, input = {}) => client.callTool({ name, arguments: input }), client, () => log);
  } finally {
    await client.close();
  }
}

export const refusal = (result) => {
  assert.equal(result.isError, true, JSON.stringify(result).slice(0, 300));
  assert.deepEqual(result.content.map(({ type }) => type), ['text']);
  const [{ text }] = result.content;
  assert.ok(!/\n|\bat .+:\d+:\d+|node:|\.mjs/.test(text), `one sentence, without a stack: ${text}`);
  return text;
};

/** The command started by hand, with an environment of its own. */
export function startMcp(dir, env = {}) {
  const child = spawn(process.execPath, [CLI, 'mcp', '--dir', dir], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { out.stdout += chunk; });
  child.stderr.on('data', (chunk) => { out.stderr += chunk; });
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  const send = (message) => child.stdin.write(typeof message === 'string' ? `${message}\n` : `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const answers = () => out.stdout.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
  const open = () => {
    send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } });
    send({ method: 'notifications/initialized' });
  };
  const call = async (id, name, input) => {
    send({ id, method: 'tools/call', params: { name, arguments: input } });
    return (await until(() => answers().find((answer) => answer.id === id), { label: `the answer ${id}`, ms: 8000 })).result;
  };
  return { child, out, exited, send, answers, open, call };
}

/** `serve` on a directory, and what a tab needs to connect to it. */
export async function withServe(dir, fn, args = []) {
  const served = await startServe(['--dir', dir, '--port', '0', ...args]);
  const url = new URL(served.firstLine.slice(served.firstLine.indexOf(' at http') + 4));
  const token = url.hash.slice('#token='.length);
  const socketPath = await socketPathOf(await realpath(dir));
  let more = '';
  for (const stream of [served.child.stdout, served.child.stderr]) stream.on('data', (chunk) => { more += chunk; });
  const env = { port: Number(url.port), clients: [] };
  try {
    return await fn({ served, token, env, socketPath, lines: () => more.split('\n').filter((line) => line !== '') });
  } finally {
    for (const client of env.clients) client.terminate();
    await served.stop();
  }
}
export const isSocket = (socketPath) => lstat(socketPath).then((entry) => entry.isSocket(), () => false);
