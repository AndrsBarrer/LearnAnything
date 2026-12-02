import path from 'node:path';
import fs from 'node:fs';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = process.env.LEARN_DATA_DIR ? path.resolve(process.env.LEARN_DATA_DIR) : path.join(ROOT, 'data');
export const PROMPTS_DIR = path.join(ROOT, 'prompts');
export const STYLE_GUIDE_PATH = path.join(ROOT, 'docs', 'style-guide.md');
export const AGENT_CWD = path.join(DATA_DIR, '.agent-scratch');
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.LEARN_PORT || 5317);

export const FALLBACK_MODEL = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5', HAIKU = 'claude-haiku-5-5';

/**
 * Model per agent role and mode.
 * - full:     strongest models where quality matters most (Max plans).
 * - balanced: Opus only for writing lessons.
 * - lean:     no Opus; Haiku for small jobs (Pro plans).
 * Override any role with config.local.json: {"models": {"lesson": "..."}}.
 */
const MODELS: Record<'lean' | 'balanced' | 'full', Record<string, string>> = {
  full: { clarifier: SONNET, dimensions: HAIKU, planner: OPUS, validator: SONNET, confirmer: SONNET, finder: SONNET, reconciler: OPUS, lesson: OPUS,
    diagram: SONNET, 'diagram-review': SONNET, highlight: SONNET, quiz: SONNET, grader: SONNET, remediation: SONNET, smoke: HAIKU },
  balanced: { clarifier: HAIKU, dimensions: HAIKU, planner: SONNET, validator: SONNET, confirmer: SONNET, finder: HAIKU, reconciler: SONNET, lesson: OPUS,
    diagram: SONNET, 'diagram-review': SONNET, highlight: SONNET, quiz: SONNET, grader: SONNET, remediation: SONNET, smoke: HAIKU },
  lean: { clarifier: HAIKU, dimensions: HAIKU, planner: SONNET, validator: SONNET, confirmer: SONNET, finder: HAIKU, reconciler: SONNET, lesson: SONNET,
    diagram: SONNET, 'diagram-review': HAIKU, highlight: SONNET, quiz: SONNET, grader: HAIKU, remediation: SONNET, smoke: HAIKU },
};

let local: { models?: Record<string, string>; validatorConcurrency?: number; verifyUpfront?: boolean; plan?: string; library?: boolean } = {};
try {
  local = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.local.json'), 'utf8'));
} catch {}

export function modelFor(role: string, mode: 'lean' | 'balanced' | 'full' = 'full'): string {
  return local.models?.[role] ?? MODELS[mode][role] ?? SONNET;
}
/** How much runs at once, per mode (lean avoids bursting into rate limits). */
export const CONCURRENCY = {
  lean: { validators: 2, diagrams: 1 },
  balanced: { validators: 3, diagrams: 2 },
  full: { validators: local.validatorConcurrency ?? 4, diagrams: 3 },
};
/**
 * Every mode checks each step when the learner reaches it (and the next few in the background).
 * Learners open about a third of a course's lessons, so checking the whole path up front mostly
 * pays for steps nobody reads. Set {"verifyUpfront": true} in config.local.json to check the
 * whole path up front in Balanced and Full mode instead (the reconciler also fixes the structure).
 */
export const VERIFY_UPFRONT = local.verifyUpfront === true;
/** Pricing plan whose limits are enforced: "personal" (default, no limits), "pro" or "unlimited". */
export const PLAN_ID = local.plan ?? process.env.LEARN_PLAN ?? 'personal';
/** Shared course library: reuse finished courses for matching requests. On unless set to false. */
export const LIBRARY_ENABLED = local.library !== false;
export const VALIDATOR_CONCURRENCY = local.validatorConcurrency ?? 4;
export const NODES_PER_VALIDATOR = 3;
