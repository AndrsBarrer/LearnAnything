import { api } from './api';
import { h, toast } from './util';
import { icon } from './icons';

export type Mode = 'lean' | 'balanced' | 'full';
export const MODE_INFO: Record<Mode, { label: string; tip: string }> = {
  lean: { label: 'Lean', tip: 'Same full path. No Opus, quick checks only for each step as you reach it, and 1 diagram per lesson.' },
  balanced: { label: 'Balanced', tip: 'Same full path. Opus only for writing lessons, up to 3 diagrams, each step fact-checked (thoroughly if needed) as you reach it.' },
  full: { label: 'Full', tip: 'Same full path. Strongest models everywhere, 2–5 visually reviewed diagrams, each step fact-checked thoroughly as you reach it.' },
};

/** Segmented Lean / Balanced / Full control. */
export function modeSwitch(current: Mode, onChange: (m: Mode) => Promise<void> | void, small = false) {
  const wrap = h('div', { class: `seg${small ? ' seg-small' : ''}`, role: 'radiogroup', 'aria-label': 'Usage mode' });
  const render = (m: Mode) => wrap.replaceChildren(...(Object.keys(MODE_INFO) as Mode[]).map(k => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(k === m), class: k === m ? 'on' : '', title: MODE_INFO[k].tip,
    onclick: async () => { if (k === m) return; render(k); try { await onChange(k); } catch (e) { render(m); toast((e as Error).message, 'error'); } },
  }, MODE_INFO[k].label)));
  render(current);
  return wrap;
}

/** Top-bar: global default mode + live plan-limit meter. */
export async function mountTopbarUsage(host: HTMLElement) {
  const meter = h('span', { class: 'limit-meter', hidden: true });
  const settings = await api<{ mode: Mode }>('/settings').catch(() => ({ mode: 'balanced' as Mode }));
  const sw = modeSwitch(settings.mode, async m => { await api('/settings', { method: 'PUT', body: { mode: m } }); toast(`${MODE_INFO[m].label} mode for new courses`); }, true);
  host.replaceChildren(meter, sw);
  const refresh = async () => {
    const limits = await api<{ status: string; resetsAt?: number; rateLimitType?: string; utilization?: number }[]>('/limits').catch(() => []);
    const five = limits.find(l => l.rateLimitType === 'five_hour') ?? limits[0];
    if (!five) { meter.hidden = true; return; }
    meter.hidden = false;
    const pct = five.utilization == null ? null : Math.round((five.utilization <= 1 ? five.utilization * 100 : five.utilization));
    const reset = five.resetsAt ? new Date(five.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    const label = five.rateLimitType === 'five_hour' ? '5-hour limit' : five.rateLimitType === 'seven_day' ? 'Weekly limit' : 'Plan limit';
    meter.className = `limit-meter ${five.status === 'rejected' ? 'bad' : five.status === 'allowed_warning' || (pct ?? 0) >= 80 ? 'warn' : ''}`;
    meter.title = `${label}${pct != null ? `: ${pct}% used` : ''}${reset ? ` · resets ${reset}` : ''}`;
    meter.replaceChildren(
      h('span', { class: 'lm-label' }, five.status === 'rejected' ? `Limit reached · resets ${reset}` : label),
      pct != null && five.status !== 'rejected' ? h('span', { class: 'lm-bar' }, h('i', { style: `width:${pct}%` })) : '',
      pct != null && five.status !== 'rejected' ? h('span', { class: 'lm-pct' }, `${pct}%`)
        : five.status === 'allowed' ? h('span', { class: 'lm-ok' }, 'OK') : five.status === 'allowed_warning' ? h('span', { class: 'lm-pct' }, 'near limit') : '');
  };
  refresh();
  setInterval(refresh, 30_000);
}

const money = (n: number) => n < 0.01 ? '<$0.01' : `$${n.toFixed(n < 1 ? 2 : 1)}`;
const tok = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const KIND: Record<string, string> = { pipeline: 'Planning & fact-checking', lesson: 'Lessons & diagrams', check: 'Checking steps', thread: 'Explanations', quiz: 'Writing quizzes', grade: 'Grading', remediate: 'Re-explanations', review: 'Review quizzes' };

/** Course usage breakdown for the side panel. */
export async function usagePanel(slug: string, onModeChange: (m: Mode) => void) {
  const u = await api<any>(`/courses/${slug}/usage`);
  const max = Math.max(...u.byKind.map((k: any) => k.costUsd), 0.0001);
  return h('div', {},
    h('div', { class: 'eyebrow' }, 'Usage'),
    h('h2', {}, money(u.total.costUsd)),
    h('p', { class: 'summary' }, `${u.total.calls} Claude calls · ${tok(u.total.tokens)} tokens`),
    h('p', { class: 'stat' }, 'Estimated at API prices. Your plan isn’t billed this way, but it shows where usage goes. The top bar shows your actual plan limit.'),
    h('div', { class: 'section-title' }, 'This course’s mode'),
    modeSwitch(u.mode, async m => { await api(`/courses/${slug}/mode`, { method: 'PUT', body: { mode: m } }); onModeChange(m); toast(`${MODE_INFO[m].label} mode for this course`); }),
    h('p', { class: 'stat', style: 'margin-top:8px' }, MODE_INFO[u.mode as Mode].tip),
    h('div', { class: 'section-title' }, 'Where it went'),
    h('div', { class: 'usage-bars' }, ...u.byKind.map((k: any) => h('div', { class: 'ub' },
      h('div', { class: 'ub-top' }, h('span', {}, KIND[k.name] ?? k.name), h('span', {}, money(k.costUsd))),
      h('div', { class: 'ub-bar' }, h('i', { style: `width:${(100 * k.costUsd) / max}%` })),
      h('div', { class: 'stat' }, `${k.calls} calls · ${tok(k.tokens)} tokens`)))),
    h('div', { class: 'section-title' }, 'By model'),
    h('ul', { class: 'notes-list' }, ...u.byModel.map((m: any) => h('li', {}, `${m.name.replace('claude-', '')}: ${money(m.costUsd)} · ${m.calls} calls`))),
    u.total.calls ? '' : h('p', { class: 'stat' }, 'Nothing recorded yet. Usage is tracked from now on.'),
  );
}
