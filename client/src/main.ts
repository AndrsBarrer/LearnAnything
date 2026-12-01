import './styles.css';
import { api, followJob } from './api';
import { h } from './util';
import { renderHome } from './views/home';
import { brandMark } from './icons';

document.querySelector('.brand')?.prepend(brandMark(22));
import('./usage').then(u => u.mountTopbarUsage(document.getElementById('usage-host')!));

export const app = document.getElementById('app')!;
export function setCrumbs(...items: [string, string?][]) {
  const c = document.getElementById('crumbs')!;
  c.replaceChildren(...items.flatMap(([label, href], i) => [
    i ? h('span', { class: 'sep' }, '/') : null,
    href ? h('a', { href }, label) : h('span', {}, label),
  ].filter(Boolean) as Node[]));
}

type Cleanup = (() => void) | void;
let cleanup: Cleanup;

async function route() {
  if (typeof cleanup === 'function') cleanup();
  cleanup = undefined;
  app.replaceChildren();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'c' && parts[1]) {
    const slug = parts[1];
    if (parts[2] === 'n' && parts[3]) {
      const { renderLesson } = await import('./views/lesson');
      cleanup = await renderLesson(slug, parts[3], parts[4] === 'quiz');
    } else if (parts[2] === 'review') {
      const { renderReview } = await import('./views/review');
      cleanup = await renderReview(slug);
    } else {
      const { renderCourse } = await import('./views/course');
      cleanup = await renderCourse(slug);
    }
  } else {
    cleanup = await renderHome();
  }
}
window.addEventListener('hashchange', route);
route();

// Connection indicator: warns if ANTHROPIC_API_KEY is set (it is ignored anyway).
api('/health').then(hl => {
  const el = document.getElementById('conn')!;
  if (hl.apiKeyEnvSet) { el.textContent = '⚠ ANTHROPIC_API_KEY is set (ignored)'; el.classList.add('bad'); }
  else el.textContent = 'Claude Code login';
}).catch(() => {
  const el = document.getElementById('conn')!;
  el.textContent = 'Server unreachable'; el.classList.add('bad');
});

/** Stream a tiny test reply to confirm the SDK + login work (used by the home page). */
export async function connectionCheck(out: HTMLElement) {
  out.textContent = '';
  const { jobId } = await api('/smoke', { body: {} });
  const r = await followJob(jobId, e => { if (e.t === 'text') out.textContent += e.d; });
  out.append(h('div', { class: 'stat' }, `auth: ${r.apiKeySource === 'none' ? 'Claude Code login' : r.apiKeySource} · model: ${r.model}`));
}
