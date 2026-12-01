import type { Response } from 'express';
import { newId } from './store.js';
import { scope } from './usage.js';

export type JobEvent =
  | { t: 'text'; d: string; stream?: string }          // streamed model text
  | { t: 'log'; msg: string; level?: 'info' | 'warn' | 'error' }
  | { t: 'tool'; name: string; detail: string; stream?: string }
  | { t: 'progress'; [k: string]: unknown }
  | { t: 'done'; result?: unknown }
  | { t: 'error'; message: string };

export interface JobCtx {
  id: string;
  emit(e: JobEvent): void;
  log(msg: string, level?: 'info' | 'warn' | 'error'): void;
  signal: AbortSignal;
}

interface Job {
  id: string;
  key: string;
  kind: string;
  status: 'running' | 'done' | 'error';
  events: JobEvent[];
  listeners: Set<(e: JobEvent) => void>;
  abort: AbortController;
  startedAt: number;
}

const jobs = new Map<string, Job>();
const byKey = new Map<string, string>();

/** Start a job, or return the running one with the same key (e.g. same lesson). */
export function startJob(kind: string, key: string, fn: (ctx: JobCtx) => Promise<unknown>, opts: { slug?: string; waitOnLimit?: boolean } = {}): string {
  const existing = byKey.get(key);
  if (existing && jobs.get(existing)?.status === 'running') return existing;

  const job: Job = { id: newId('job'), key, kind, status: 'running', events: [], listeners: new Set(),
    abort: new AbortController(), startedAt: Date.now() };
  jobs.set(job.id, job);
  byKey.set(key, job.id);
  const emit = (e: JobEvent) => { job.events.push(e); job.listeners.forEach(l => l(e)); };
  const ctx: JobCtx = { id: job.id, emit, log: (msg, level = 'info') => emit({ t: 'log', msg, level }), signal: job.abort.signal };

  // Agent calls inside know their course (for usage + mode) and whether to wait out usage limits.
  scope.run({ slug: opts.slug, kind, waitOnLimit: opts.waitOnLimit, ctx }, () => fn(ctx)).then(
    result => { job.status = 'done'; emit({ t: 'done', result }); },
    err => { job.status = 'error'; console.error(`[job ${kind}]`, err); emit({ t: 'error', message: friendlyError(err) }); },
  ).finally(() => setTimeout(() => { jobs.delete(job.id); if (byKey.get(key) === job.id) byKey.delete(key); }, 30 * 60_000));
  return job.id;
}

export function runningJob(key: string) {
  const id = byKey.get(key);
  return id && jobs.get(id)?.status === 'running' ? id : null;
}

export function cancelJob(id: string) { jobs.get(id)?.abort.abort(); }

/** Abort every running job that belongs to a course (job keys end with or contain the slug). */
export function cancelCourseJobs(slug: string) {
  for (const j of jobs.values()) if (j.status === 'running' && (j.key.endsWith(`-${slug}`) || j.key.includes(`-${slug}-`))) j.abort.abort();
}

function friendlyError(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  if (/rate.?limit|429|usage limit/i.test(m)) return m.includes('resets at') ? `${m} Try again after that.` : `Claude usage limit reached. Try again later. (${m})`;
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed/.test(m)) return `Network problem reaching Claude or a source. Check your connection and retry. (${m})`;
  if (/not logged in|please run \/login|invalid api key|\b401\b/i.test(m)) return `Claude Code login problem: run \`claude\` in a terminal and log in, then retry. (${m})`;
  return m;
}

/** Server-sent events: replay past events, then stream new ones. */
export function streamJob(id: string, res: Response) {
  const job = jobs.get(id);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  if (!job) { res.write(`data: ${JSON.stringify({ t: 'error', message: 'Job not found (server restarted?). Retry.' })}\n\n`); return res.end(); }
  const send = (e: JobEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  // coalesce replayed text to keep the replay small
  let buf: Record<string, string> = {};
  const flush = () => { for (const [s, d] of Object.entries(buf)) send({ t: 'text', d, stream: s || undefined }); buf = {}; };
  for (const e of job.events) {
    if (e.t === 'text') { buf[e.stream ?? ''] = (buf[e.stream ?? ''] ?? '') + e.d; continue; }
    flush(); send(e);
  }
  flush();
  if (job.status !== 'running') return res.end();
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  const l = (e: JobEvent) => { send(e); if (e.t === 'done' || e.t === 'error') { clearInterval(ping); res.end(); } };
  job.listeners.add(l);
  res.on('close', () => { clearInterval(ping); job.listeners.delete(l); });
}
