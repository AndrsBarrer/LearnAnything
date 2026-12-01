import { h, stagger } from './util';
import { icon } from './icons';
import type { LearnerProfile, ProfileDim } from '../../server/types';

/** Two-handle 0–4 slider: "now" (ink) and "goal" (clay), goal never below now. */
function rangeRow(d: ProfileDim, onChange: () => void) {
  const now = h('input', { type: 'range', min: 0, max: 4, step: 1, value: d.now, class: 'r-now', 'aria-label': `${d.label}: where you are now` }) as HTMLInputElement;
  const goal = h('input', { type: 'range', min: 0, max: 4, step: 1, value: d.goal, class: 'r-goal', 'aria-label': `${d.label}: where you want to get` }) as HTMLInputElement;
  const fill = h('div', { class: 'fill' });
  const ticks = h('div', { class: 'ticks' }, ...[0, 1, 2, 3, 4].map(() => h('i')));
  const nowText = h('span', { class: 'val' });
  const goalText = h('span', { class: 'val' });
  const note = h('textarea', { rows: 1, class: 'unsure-note', placeholder: 'Your background, in your own words (optional)' }) as HTMLTextAreaElement;
  note.value = d.note ?? '';
  const unsureBtn = h('button', { type: 'button', class: 'unsure-btn', 'aria-pressed': String(!!d.unsure), title: 'The tutor will check early instead of assuming' }, 'Not sure');

  const row = h('div', { class: 'dim' },
    h('div', { class: 'dim-head' },
      h('span', { class: 'dim-label', title: d.description ?? '' }, d.label),
      h('span', { class: 'spacer' }), unsureBtn),
    h('div', { class: 'range2' }, h('div', { class: 'track' }, fill, ticks), now, goal),
    h('div', { class: 'dim-line' }, nowText, h('span', { class: 'arrow' }, '→'), goalText),
    note);

  const sync = () => {
    d.now = +now.value; d.goal = +goal.value;
    fill.style.left = `${(d.now / 4) * 100}%`; fill.style.width = `${((d.goal - d.now) / 4) * 100}%`;
    [...ticks.children].forEach((t, i) => t.classList.toggle('in', i >= d.now && i <= d.goal));
    nowText.textContent = d.levels[d.now] ?? ''; nowText.title = nowText.textContent;
    goalText.textContent = d.goal === d.now ? 'no change' : d.levels[d.goal] ?? '';
    goalText.className = d.goal === d.now ? 'same' : 'goal'; goalText.title = goalText.textContent ?? '';
    row.classList.toggle('unsure', !!d.unsure);
    unsureBtn.setAttribute('aria-pressed', String(!!d.unsure));
    onChange();
  };
  now.addEventListener('input', () => { if (+now.value > +goal.value) goal.value = now.value; sync(); });
  goal.addEventListener('input', () => { if (+goal.value < +now.value) goal.value = now.value; sync(); });
  // Whichever thumb is nearer the pointer should win when they overlap.
  row.querySelector('.range2')!.addEventListener('pointerdown', (e: Event) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const v = Math.round((((e as PointerEvent).clientX - r.left) / r.width) * 4);
    const preferGoal = Math.abs(v - +goal.value) < Math.abs(v - +now.value) || (+goal.value === +now.value && v >= +now.value);
    now.style.zIndex = preferGoal ? '2' : '3'; goal.style.zIndex = preferGoal ? '3' : '2';
  }, true);
  unsureBtn.addEventListener('click', () => { d.unsure = !d.unsure; sync(); if (d.unsure) note.focus(); });
  note.addEventListener('input', () => { d.note = note.value.slice(0, 300); onChange(); });
  sync();
  return row;
}

/** Single 0–4 slider between two poles, for learning style. */
function styleRow(label: string, left: string, right: string, value: number, set: (v: number) => void) {
  const input = h('input', { type: 'range', min: 0, max: 4, step: 1, value, 'aria-label': label }) as HTMLInputElement;
  const fill = h('div', { class: 'fill' });
  const ticks = h('div', { class: 'ticks' }, ...[0, 1, 2, 3, 4].map(() => h('i')));
  const row = h('div', { class: 'dim style' },
    h('div', { class: 'dim-head' }, h('span', { class: 'dim-label' }, label)),
    h('div', { class: 'range1' }, h('div', { class: 'track' }, fill, ticks), input),
    h('div', { class: 'dim-vals' }, h('span', {}, left), h('span', { style: 'text-align:right' }, right)));
  const sync = () => {
    set(+input.value);
    fill.style.left = '0'; fill.style.width = `${(+input.value / 4) * 100}%`;
    [...ticks.children].forEach((t, i) => t.classList.toggle('in', i <= +input.value));
    row.querySelectorAll('.dim-vals span').forEach((s, i) => s.classList.toggle('strong', i === 0 ? +input.value <= 1 : +input.value >= 3));
  };
  input.addEventListener('input', sync);
  sync();
  return row;
}

export interface ProfilePanel {
  el: HTMLElement;
  profile(): LearnerProfile;
  loading(topic: string): void;
  setDims(dims: ProfileDim[]): void;
  error(msg: string, retry: () => void): void;
}

export function profilePanel(): ProfilePanel {
  let dims: ProfileDim[] = [];
  const style = { rigor: 2, handsOn: 2 };
  const dimsBox = h('div', { class: 'dims' });
  const head = h('div', { class: 'panel-title' });
  const styleBox = h('div', { class: 'dims' },
    styleRow('Explanations', 'Intuitive', 'Rigorous', style.rigor, v => (style.rigor = v)),
    styleRow('Practice', 'Concepts first', 'Hands-on', style.handsOn, v => (style.handsOn = v)));
  const el = h('div', { class: 'profile', hidden: true },
    h('div', { class: 'profile-col' }, head, dimsBox),
    h('div', { class: 'profile-col' }, h('div', { class: 'panel-title' }, h('span', { class: 'eyebrow' }, 'How you learn')), styleBox));

  return {
    el,
    profile: () => ({ dims: dims.map(d => ({ ...d })), style: { ...style } }),
    loading(topic) {
      el.hidden = false;
      head.replaceChildren(h('span', { class: 'eyebrow' }, 'Your level'), h('span', { class: 'tailoring' }, h('span', { class: 'spin' }), 'Tailoring…'));
      if (!dims.length) stagger(dimsBox), dimsBox.replaceChildren(...[0, 1, 2].map(() => h('div', { class: 'dim ghost' }, h('div', { class: 'skeleton', style: 'width:40%' }), h('div', { class: 'skeleton', style: 'height:6px;margin-top:18px' }), h('div', { class: 'skeleton', style: 'width:70%' }))));
      else dimsBox.classList.add('stale');
    },
    setDims(next) {
      // Keep what the learner already set for areas that survive a topic edit.
      const prev = new Map(dims.map(d => [d.label.toLowerCase(), d]));
      dims = next.map(d => { const p = prev.get(d.label.toLowerCase()); return p ? { ...d, now: p.now, goal: p.goal, unsure: p.unsure, note: p.note } : d; });
      el.hidden = false;
      dimsBox.classList.remove('stale');
      head.replaceChildren(h('span', { class: 'eyebrow' }, 'Your level'), h('span', { class: 'legend-mini' }, h('i', { class: 'dot-now' }), 'now', h('i', { class: 'dot-goal' }), 'goal'));
      dimsBox.replaceChildren(...dims.map(d => rangeRow(d, () => {})));
      dimsBox.classList.remove('stagger'); void dimsBox.offsetWidth; stagger(dimsBox);
    },
    error(msg, retry) {
      head.replaceChildren(h('span', { class: 'eyebrow' }, 'Your level'));
      if (!dims.length) dimsBox.replaceChildren(h('div', { class: 'stat', title: msg }, 'Couldn’t load sliders. ', h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); retry(); } }, 'Try again')));
      dimsBox.classList.remove('stale');
    },
  };
}
