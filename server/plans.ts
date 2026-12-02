/**
 * Pricing plans and their limits.
 *
 * The limits sit on what costs money, from the profitability model in the README (Pricing):
 * - Building a new course (planning, fact-checks, lessons) is the expensive part, so plans
 *   limit new courses per month. Lessons, quizzes and review inside a course are never
 *   limited: hitting a wall halfway through a course loses the learner.
 * - Courses taken from the shared library cost almost nothing, so they never count.
 * - Asking about a selection has a fair-use daily limit that only heavy users reach.
 *
 * The local app runs on "personal" (no limits). Set {"plan": "pro"} in config.local.json, or
 * LEARN_PLAN=pro, to run with a paid plan's limits.
 */
import path from 'node:path';
import { DATA_DIR, PLAN_ID } from './config.js';
import { readJson, writeJson } from './store.js';

export type Mode = 'lean' | 'balanced' | 'full';

export interface Plan {
  id: string;
  label: string;
  priceUsd: number;                       // per month
  newCoursesPerMonth: number | null;      // custom courses; library courses are free. null = no limit
  asksPerDay: number | null;              // highlight → Explain / Ask / Draw … turns. null = no limit
  modes: Mode[];                          // modes this plan can use, cheapest first
}

export const PLANS: Record<string, Plan> = {
  personal: { id: 'personal', label: 'Personal', priceUsd: 0, newCoursesPerMonth: null, asksPerDay: null, modes: ['lean', 'balanced', 'full'] },
  // $20, not $15: at $15 the median gross margin is ~50% even with step-by-step checking; at $20 it's ~60%.
  pro: { id: 'pro', label: 'Pro', priceUsd: 20, newCoursesPerMonth: 3, asksPerDay: 200, modes: ['lean', 'balanced'] },
  // Fair use, not truly unlimited. Full mode stays off until most requests are served from the
  // library: without it, Full at $39 has a ~27% median margin and its heaviest users cost >$100/month.
  unlimited: { id: 'unlimited', label: 'Unlimited', priceUsd: 39, newCoursesPerMonth: 15, asksPerDay: 500, modes: ['lean', 'balanced'] },
};

export function currentPlan(): Plan {
  const p = PLANS[PLAN_ID];
  if (!p) { console.warn(`[plans] Unknown plan "${PLAN_ID}"; using "personal".`); return PLANS.personal; }
  return p;
}

// ---------- metering ----------
// A small counter file, so deleting a course doesn't give a course back.
const METER = path.join(DATA_DIR, '.meter.json');
interface Meter { month: string; newCourses: number; day: string; asks: number }

function meter(): Meter {
  const now = new Date().toISOString();
  const m = readJson<Meter>(METER, { month: '', newCourses: 0, day: '', asks: 0 });
  if (m.month !== now.slice(0, 7)) Object.assign(m, { month: now.slice(0, 7), newCourses: 0 });
  if (m.day !== now.slice(0, 10)) Object.assign(m, { day: now.slice(0, 10), asks: 0 });
  return m;
}

export class PlanLimitError extends Error {
  status = 402;
  constructor(message: string) { super(message); }
}

export function usage() {
  const p = currentPlan(), m = meter();
  return {
    plan: p,
    newCourses: { used: m.newCourses, limit: p.newCoursesPerMonth },
    asks: { used: m.asks, limit: p.asksPerDay },
  };
}

/** Throws if this plan can't build another custom course this month. */
export function assertCanCreateCourse() {
  const p = currentPlan(), m = meter();
  if (p.newCoursesPerMonth != null && m.newCourses >= p.newCoursesPerMonth) {
    throw new PlanLimitError(`You've built ${m.newCourses} of ${p.newCoursesPerMonth} new courses this month on ${p.label}. ` +
      `Ready-made courses from the library don't count, and every course you already have stays fully open.`);
  }
}
export function recordCourseCreated() { const m = meter(); m.newCourses++; writeJson(METER, m); }

/** Throws if today's fair-use limit for asking about selections is reached. */
export function assertCanAsk() {
  const p = currentPlan(), m = meter();
  if (p.asksPerDay != null && m.asks >= p.asksPerDay) {
    throw new PlanLimitError(`You've reached today's fair-use limit of ${p.asksPerDay} questions on ${p.label}. It resets at midnight UTC.`);
  }
}
export function recordAsk() { const m = meter(); m.asks++; writeJson(METER, m); }

/** The mode to use: the one asked for if the plan includes it, else the plan's strongest. */
export function allowedMode(mode: Mode): Mode {
  const p = currentPlan();
  return p.modes.includes(mode) ? mode : p.modes[p.modes.length - 1];
}
export function assertMode(mode: Mode) {
  const p = currentPlan();
  if (!p.modes.includes(mode)) throw new PlanLimitError(`${mode[0].toUpperCase() + mode.slice(1)} mode isn't included in ${p.label}.`);
}
