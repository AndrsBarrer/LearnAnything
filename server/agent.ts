import fs from 'node:fs';
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { AGENT_CWD, modelFor, FALLBACK_MODEL } from './config.js';
import { currentMode, noteRateLimit, recordUsage, scope } from './usage.js';
import { loadPrompt } from './prompts.js';
import { mark } from './diag.js';
import { runInHost } from './agent-client.js';

export interface AgentEvents {
  onText?: (delta: string) => void;
  onTool?: (name: string, input: unknown) => void;
  onToolResult?: (summary: string, isError: boolean) => void;
}

export interface AgentOptions extends AgentEvents {
  role: string;              // prompt file name in ./prompts and model key
  prompt: string;            // the user message
  systemExtra?: string;      // appended to the role prompt
  tools?: string[];          // e.g. ['WebSearch','WebFetch']; [] = no tools
  maxTurns?: number;
  jsonSchema?: Record<string, unknown>; // structured output
  signal?: AbortSignal;
  model?: string;            // resolved by runAgent (mode-aware); the host uses it as given
  onRateLimit?: (info: unknown) => void;
}

export interface AgentResult {
  text: string;
  structured?: unknown;
  costUsd: number;
  apiKeySource?: string;
  model?: string;
  turns: number;
  toolCalls: { name: string; input: unknown }[];
  modelUsage?: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number; costUSD: number }>;
  rateLimit?: { status: string; resetsAt?: number; rateLimitType?: string; utilization?: number };
}

/** The subscription's usage limit was hit. */
export class LimitError extends Error {
  retriable = false;
  name = 'LimitError';
  constructor(message: string, public resetsAt?: number, public limitType?: string) { super(message); }
}

/** Environment for the Claude Code subprocess: never pass an API key, so it uses the CLI login. */
function agentEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'learn-local/0.1';
  return env;
}

export class AgentError extends Error {
  constructor(message: string, public retriable = true) { super(message); }
}

/** Run one agent in this process. Used by the agent host (and by scripts). */
export async function runOnceLocal(o: AgentOptions): Promise<AgentResult> {
  fs.mkdirSync(AGENT_CWD, { recursive: true });
  const tools = o.tools ?? [];
  const abort = new AbortController();
  o.signal?.addEventListener('abort', () => abort.abort());

  mark(`agent ${o.role} start`);
  const q = query({
    prompt: o.prompt,
    options: {
      model: o.model ?? modelFor(o.role),
      systemPrompt: loadPrompt(o.role) + (o.systemExtra ? `\n\n${o.systemExtra}` : ''),
      tools,
      allowedTools: tools,          // `tools` limits what exists; this auto-approves exactly those
      settingSources: [],            // isolate from ~/.claude settings and CLAUDE.md
      cwd: AGENT_CWD,
      env: agentEnv(),
      includePartialMessages: true,
      maxTurns: o.maxTurns ?? (tools.length ? 40 : 3),
      abortController: abort,
      ...(o.jsonSchema ? { outputFormat: { type: 'json_schema', schema: o.jsonSchema } } : {}),
    },
  });

  const out: AgentResult = { text: '', costUsd: 0, turns: 0, toolCalls: [] };
  let streamed = '';
  for await (const msg of q as AsyncIterable<SDKMessage>) {
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          out.apiKeySource = msg.apiKeySource;
          out.model = msg.model;
          if (msg.apiKeySource === 'ANTHROPIC_API_KEY') {
            abort.abort();
            throw new AgentError('Agent tried to use ANTHROPIC_API_KEY; refusing.', false);
          }
        }
        break;
      case 'stream_event': {
        if (msg.parent_tool_use_id) break;
        const ev: any = msg.event;
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          streamed += ev.delta.text;
          o.onText?.(ev.delta.text);
        } else if (ev.type === 'message_start' && streamed && !streamed.endsWith('\n')) {
          // new assistant message after a tool call: separate visually
          streamed += '\n';
          o.onText?.('\n');
        }
        break;
      }
      case 'assistant':
        for (const block of msg.message.content as any[]) {
          if (block.type === 'tool_use') {
            out.toolCalls.push({ name: block.name, input: block.input });
            o.onTool?.(block.name, block.input);
          }
        }
        break;
      case 'user': {
        const content = (msg as any).message?.content;
        if (Array.isArray(content)) {
          for (const b of content) {
            if (b.type === 'tool_result') {
              const t = typeof b.content === 'string' ? b.content
                : Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? '').join(' ') : '';
              o.onToolResult?.(t.slice(0, 200), !!b.is_error);
            }
          }
        }
        break;
      }
      case 'rate_limit_event': {
        const info = (msg as any).rate_limit_info;
        out.rateLimit = info;
        o.onRateLimit?.(info);
        if (info?.status === 'rejected') {
          abort.abort();
          throw new LimitError(`Claude usage limit reached${info.resetsAt ? `; resets at ${new Date(info.resetsAt * 1000).toLocaleTimeString()}` : ''}.`, info.resetsAt, info.rateLimitType);
        }
        break;
      }
      case 'result':
        out.costUsd = msg.total_cost_usd;
        out.turns = msg.num_turns;
        out.modelUsage = (msg as any).modelUsage;
        if (msg.subtype !== 'success' || (msg as any).is_error) {
          const text = `${(msg as any).result ?? ''} ${((msg as any).errors ?? []).join(' ')}`;
          if (/usage limit|limit reached|rate.?limit|429/i.test(text)) {
            const epoch = Number(text.match(/\|(\d{10})/)?.[1]) || out.rateLimit?.resetsAt;
            throw new LimitError(`Claude usage limit reached${epoch ? `; resets at ${new Date(epoch * 1000).toLocaleTimeString()}` : ''}.`, epoch);
          }
        }
        if (msg.subtype === 'success') {
          out.text = msg.result;
          out.structured = msg.structured_output;
        } else {
          throw new AgentError(`Agent ${o.role} ended with ${msg.subtype}: ${(msg as any).errors?.join('; ') ?? ''}`);
        }
        break;
    }
  }
  mark(`agent ${o.role} done`);
  return out;
}

const unavailable = new Set<string>();
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(new AgentError('aborted', false)); }, { once: true });
});

/**
 * Run an agent: picks the model for the current mode, falls back to Sonnet if a model isn't
 * available on this plan, retries once on failure, records usage, and (for background jobs)
 * pauses until the plan's usage limit resets instead of failing.
 */
export async function runAgent(o: AgentOptions, attempts = 2): Promise<AgentResult> {
  let last: unknown;
  let model = o.model ?? modelFor(o.role, currentMode());
  if (unavailable.has(model)) model = FALLBACK_MODEL;
  let pauses = 0;
  for (let i = 0; i < attempts; i++) {
    if (o.signal?.aborted) throw new AgentError('aborted', false);
    try {
      const r = await (process.env.LEARN_INPROCESS_AGENTS ? runOnceLocal({ ...o, model }) : runInHost({ ...o, model, onRateLimit: noteRateLimit }));
      if (r.rateLimit) noteRateLimit(r.rateLimit);
      for (const [m, u] of Object.entries(r.modelUsage ?? { [model]: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: r.costUsd } })) {
        recordUsage({ role: o.role, model: m, costUsd: u.costUSD ?? 0, input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheRead: u.cacheReadInputTokens ?? 0, cacheWrite: u.cacheCreationInputTokens ?? 0, turns: r.turns });
      }
      return r;
    } catch (e) {
      last = e;
      const msg = (e as Error).message ?? '';
      // Plan doesn't include this model (e.g. Opus on some plans): switch to Sonnet and retry.
      if (/selected model|not available|access to it|model.*not.*(found|supported)/i.test(msg) && model !== FALLBACK_MODEL) {
        console.warn(`[agent ${o.role}] model ${model} unavailable; falling back to ${FALLBACK_MODEL}`);
        unavailable.add(model); model = FALLBACK_MODEL; i--; continue;
      }
      // Usage limit: background jobs wait for the reset and carry on; interactive calls report it.
      if ((e as any).name === 'LimitError' || e instanceof LimitError || /usage limit reached/i.test(msg)) {
        const sc = scope.getStore();
        const resetsAt = (e as LimitError).resetsAt;
        if (sc?.waitOnLimit && pauses < 12) {
          pauses++;
          const until = resetsAt ? resetsAt * 1000 + 30_000 : Date.now() + 10 * 60_000;
          sc.ctx?.emit({ t: 'progress', phase: 'paused', until: new Date(until).toISOString(), reason: msg });
          sc.ctx?.log(`Usage limit reached. Pausing until ${new Date(until).toLocaleTimeString()}, then continuing automatically.`, 'warn');
          await sleep(Math.max(5_000, until - Date.now()), o.signal);
          sc.ctx?.emit({ t: 'progress', phase: 'resumed' });
          i--; continue;
        }
        throw e;
      }
      if ((e as { retriable?: boolean }).retriable === false) throw e;
      if (i < attempts - 1) {
        console.warn(`[agent ${o.role}] attempt ${i + 1} failed: ${msg.slice(0, 200)}; retrying`);
        o.onToolResult?.(`Agent call failed (${msg}); retrying…`, true);
        await new Promise(r => setTimeout(r, 2000 * (i + 1)));
      }
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Extract JSON from a model reply that may include fences or prose. */
export function parseJson<T = any>(text: string): T {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1] : text;
  const start = candidate.search(/[\[{]/);
  if (start < 0) throw new Error('No JSON found in agent reply');
  const opener = candidate[start];
  const closer = opener === '{' ? '}' : ']';
  const end = candidate.lastIndexOf(closer);
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Prefer SDK structured output, fall back to parsing text. */
export function resultJson<T = any>(r: AgentResult): T {
  if (r.structured && typeof r.structured === 'object') return r.structured as T;
  return parseJson<T>(r.text);
}
