/**
 * Agents run in a separate small "agent host" process. Spawning the Claude Code binary
 * from this (large) server process can block its event loop for 10–30 s, which froze the UI.
 * In the host, spawning is cheap, and even if it isn't, the web server stays responsive.
 */
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { AgentOptions, AgentResult } from './agent.js';

type Pending = { o: AgentOptions; resolve: (r: AgentResult) => void; reject: (e: Error) => void };
let host: ChildProcess | null = null;
const pending = new Map<number, Pending>();
let seq = 0;

class HostError extends Error {
  constructor(m: string, public retriable = true, name?: string, public resetsAt?: number) { super(m); if (name) this.name = name; }
}

function getHost(): ChildProcess {
  if (host && host.connected) return host;
  const h = fork(path.join(import.meta.dirname, 'agent-host.ts'), [], { execArgv: process.execArgv, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  h.on('message', (m: any) => {
    const p = pending.get(m.id);
    if (!p) return;
    if (m.type === 'text') p.o.onText?.(m.d);
    else if (m.type === 'tool') p.o.onTool?.(m.name, m.input);
    else if (m.type === 'toolResult') p.o.onToolResult?.(m.summary, m.isError);
    else if (m.type === 'ratelimit') p.o.onRateLimit?.(m.info);
    else if (m.type === 'done') { pending.delete(m.id); p.resolve(m.result); }
    else if (m.type === 'error') { pending.delete(m.id); p.reject(new HostError(m.message, m.retriable, m.name, m.resetsAt)); }
  });
  h.on('exit', code => {
    if (host === h) host = null;
    for (const [id, p] of pending) { pending.delete(id); p.reject(new HostError(`Agent host exited (${code}); retrying.`)); }
  });
  host = h;
  return h;
}

export function runInHost(o: AgentOptions): Promise<AgentResult> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const h = getHost();
    pending.set(id, { o, resolve, reject });
    const { onText, onTool, onToolResult, onRateLimit, signal, ...plain } = o;
    h.send({ type: 'run', id, opts: plain });
    signal?.addEventListener('abort', () => { h.send({ type: 'abort', id }); }, { once: true });
  });
}

export function stopAgentHost() { host?.kill(); host = null; }
process.on('exit', stopAgentHost);
