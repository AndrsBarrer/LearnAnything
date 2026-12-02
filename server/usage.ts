/**
 * Usage accounting and plan-limit awareness.
 * - Every agent call is recorded per course (tokens + the SDK's estimated API-equivalent cost).
 * - Rate-limit events from the Claude Code login report how much of the subscription's
 *   5-hour / weekly allowance is used, and when it resets.
 * - A job context (AsyncLocalStorage) tells agent calls which course and job they belong to.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import type { JobCtx } from './jobs.js';
import { allowedMode } from './plans.js';

export type Mode = 'lean' | 'balanced' | 'full';
export interface JobScope { slug?: string; kind: string; waitOnLimit?: boolean; ctx?: JobCtx }
export const scope = new AsyncLocalStorage<JobScope>();

// ---------- settings ----------
const SETTINGS = path.join(DATA_DIR, 'settings.json');
export function getSettings(): { mode: Mode } {
  try { const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); if (['lean', 'balanced', 'full'].includes(s.mode)) return s; } catch {}
  return { mode: 'balanced' };
}
export function saveSettings(s: { mode: Mode }) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2));
}
/** The mode for the current job: the course's own mode if it has one, else the global setting (within what the plan includes). */
export function currentMode(): Mode {
  const slug = scope.getStore()?.slug;
  if (slug) {
    try { const m = JSON.parse(fs.readFileSync(path.join(DATA_DIR, slug, 'course.json'), 'utf8')).mode; if (m) return allowedMode(m); } catch {}
  }
  return allowedMode(getSettings().mode);
}

// ---------- per-call usage ----------
export interface UsageEntry { at: string; kind: string; role: string; model: string; costUsd: number; input: number; output: number; cacheRead: number; cacheWrite: number; turns: number }
export function recordUsage(e: Omit<UsageEntry, 'at' | 'kind'>) {
  const s = scope.getStore();
  const entry: UsageEntry = { at: new Date().toISOString(), kind: s?.kind ?? 'other', ...e };
  const file = s?.slug && fs.existsSync(path.join(DATA_DIR, s.slug, 'course.json'))
    ? path.join(DATA_DIR, s.slug, 'usage.jsonl') : path.join(DATA_DIR, '.cache', 'usage-global.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFile(file, JSON.stringify(entry) + '\n', () => {});
}
export function readUsage(slug: string): UsageEntry[] {
  try { return fs.readFileSync(path.join(DATA_DIR, slug, 'usage.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
}
export function summarize(entries: UsageEntry[]) {
  const by = (key: (e: UsageEntry) => string) => {
    const m: Record<string, { calls: number; costUsd: number; tokens: number }> = {};
    for (const e of entries) {
      const k = key(e); m[k] ??= { calls: 0, costUsd: 0, tokens: 0 };
      m[k].calls++; m[k].costUsd += e.costUsd; m[k].tokens += e.input + e.output + e.cacheRead + e.cacheWrite;
    }
    return Object.entries(m).sort((a, b) => b[1].costUsd - a[1].costUsd).map(([name, v]) => ({ name, ...v }));
  };
  return {
    total: { calls: entries.length, costUsd: entries.reduce((a, e) => a + e.costUsd, 0), tokens: entries.reduce((a, e) => a + e.input + e.output + e.cacheRead + e.cacheWrite, 0) },
    byKind: by(e => e.kind), byRole: by(e => e.role), byModel: by(e => e.model),
  };
}

// ---------- subscription limits ----------
export interface LimitInfo { status: string; resetsAt?: number; rateLimitType?: string; utilization?: number; seenAt: string }
const limits: Record<string, LimitInfo> = {};
export function noteRateLimit(info: any) {
  if (!info) return;
  const type = info.rateLimitType ?? 'unknown';
  limits[type] = { status: info.status, resetsAt: info.resetsAt, rateLimitType: type, utilization: info.utilization, seenAt: new Date().toISOString() };
}
export const getLimits = () => Object.values(limits);
