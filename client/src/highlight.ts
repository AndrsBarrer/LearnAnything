import { api, followJob } from './api';
import { h, md, errorBox, spinner, toast, streamRender, thinking } from './util';
import { renderDiagram, figure } from './figures';
import { icon } from './icons';
import type { Thread, ThreadMessage } from '../../server/types';

const ACTIONS: [string, string][] = [
  ['explain', 'Explain'], ['elaborate', 'Elaborate'], ['simplify', 'Simplify'], ['example', 'Give an example'],
  ['draw', 'Draw this'], ['quiz', 'Quiz me on this'], ['ask', 'Ask a question'],
];
const ACTION_ICON: Record<string, string> = { explain: 'sparkle', elaborate: 'layers', simplify: 'feather', example: 'bulb', draw: 'pen', quiz: 'quiz', ask: 'question' };

type ThreadView = Thread & { jobId?: string | null };

interface Opts { slug: string; nodeId: string; layout: HTMLElement; scroll: HTMLElement; onNotesChanged: () => void }

/** Text of the block around the selection: the block itself plus neighbours and nearest heading. */
function surroundingContext(node: Node): string {
  const el = (node.nodeType === 1 ? node : node.parentElement) as Element;
  const block = el.closest('p, li, figcaption, blockquote, pre, td, .msg, .feedback, .qtext, .note, h1, h2, h3') ?? el;
  const parts: string[] = [];
  const prev = block.previousElementSibling, next = block.nextElementSibling;
  if (prev) parts.push(prev.textContent ?? '');
  parts.push(block.textContent ?? '');
  if (next) parts.push(next.textContent ?? '');
  // nearest preceding heading
  let heading = '';
  for (let cur: Element | null = block; cur && !heading; cur = cur.previousElementSibling ?? cur.parentElement) {
    if (/^H[1-3]$/.test(cur.tagName)) heading = cur.textContent ?? '';
    if (cur.matches?.('[data-origin]')) break;
  }
  return (heading ? `[Section: ${heading}]\n` : '') + parts.join('\n').slice(0, 3000);
}

export function initHighlight(o: Opts) {
  const pop = h('div', { class: 'hl-pop', role: 'toolbar', 'aria-label': 'Ask about selection' });
  pop.style.display = 'none';
  document.body.append(pop);

  // Side panel
  const panel = h('aside', { class: 'panel', 'aria-label': 'Explanations' });
  const tabs = h('div', { class: 'panel-tabs' });
  const body = h('div', { class: 'panel-body' });
  const followInput = h('input', { type: 'text', placeholder: 'Ask a follow-up…' }) as HTMLInputElement;
  const followBtn = h('button', { class: 'send-btn', title: 'Send', 'aria-label': 'Send' }, icon('send', 15));
  panel.append(
    h('div', { class: 'panel-head' }, h('span', { class: 'title' }, 'Explanations'),
      h('button', { class: 'icon-btn', onclick: () => closePanel(), title: 'Close' }, icon('x', 16))),
    tabs, body,
    h('form', { class: 'panel-foot', onsubmit: (e: Event) => { e.preventDefault(); followUp(); } }, h('div', { class: 'composer-mini' }, followInput, followBtn)));
  o.layout.append(panel);

  let threads: ThreadView[] = [];
  let current: ThreadView | null = null;
  let busy = false;
  let pending: { text: string; context: string; origin: string; parentId?: string } | null = null;

  const openPanel = () => o.layout.classList.add('panel-open');
  const closePanel = () => o.layout.classList.remove('panel-open');

  // ---------- Popover ----------
  function showPopover(rect: DOMRect) {
    pop.replaceChildren(...ACTIONS.flatMap(([a, label]) => [a === 'draw' || a === 'ask' ? h('span', { class: 'div' }) : null, h('button', {
      onmousedown: (e: Event) => e.preventDefault(), // keep the selection
      onclick: () => (a === 'ask' ? showAsk() : start(a)),
    }, icon(ACTION_ICON[a], 15), label)]).filter(Boolean) as Node[]);
    pop.style.display = 'flex';
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let top = rect.top + window.scrollY - ph - 8;
    if (top < window.scrollY + 56) top = rect.bottom + window.scrollY + 8;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, rect.left + rect.width / 2 - pw / 2 + window.scrollX));
    pop.style.top = `${top}px`; pop.style.left = `${left}px`;
  }
  function hidePopover() { pop.style.display = 'none'; }
  function showAsk() {
    const input = h('input', { type: 'text', placeholder: 'Your question about this…' }) as HTMLInputElement;
    pop.replaceChildren(h('form', { class: 'hl-ask', onsubmit: (e: Event) => { e.preventDefault(); if (input.value.trim()) start('ask', input.value.trim()); } },
      input, h('button', { type: 'submit' }, icon('send', 15))));
    input.focus();
  }

  function onSelectionEnd(e: Event) {
    if (pop.contains(e.target as Node)) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel?.toString().trim() ?? '';
      if (!sel || sel.isCollapsed || text.length < 2) { if (!pop.contains(document.activeElement)) hidePopover(); return; }
      const anchor = sel.anchorNode;
      const originEl = (anchor?.nodeType === 1 ? anchor as Element : anchor?.parentElement)?.closest('[data-origin]');
      if (!originEl || !o.layout.contains(originEl)) { hidePopover(); return; }
      const threadEl = (anchor?.parentElement)?.closest('[data-thread-id]') as HTMLElement | null;
      pending = {
        text: text.slice(0, 4000),
        context: surroundingContext(anchor!),
        origin: originEl.getAttribute('data-origin')!,
        parentId: threadEl?.dataset.threadId,
      };
      showPopover(sel.getRangeAt(0).getBoundingClientRect());
    }, 10);
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hidePopover(); };
  const onDown = (e: MouseEvent) => { if (!pop.contains(e.target as Node)) hidePopover(); };
  document.addEventListener('mouseup', onSelectionEnd);
  document.addEventListener('keyup', onSelectionEnd);
  document.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onDown);

  // ---------- Threads ----------
  async function loadThreads() {
    threads = (await api<ThreadView[]>(`/courses/${o.slug}/nodes/${o.nodeId}/threads`).catch(() => [])).filter(t => t.messages.length || t.jobId);
    renderTabs();
  }
  function renderTabs() {
    tabs.replaceChildren(...threads.slice(0, 30).map(t => h('button', {
      class: t.id === current?.id ? 'on' : '', title: t.selection,
      onclick: () => { current = t; renderThread(); renderTabs(); },
    }, `${t.parentId ? '↳ ' : ''}${t.selection.slice(0, 40)}`)));
  }

  function messageEl(t: ThreadView, m: ThreadMessage): HTMLElement {
    if (m.role === 'user') return h('div', { class: 'msg user' }, m.content);
    const box = h('div', { class: 'msg', 'data-origin': 'thread', 'data-thread-id': t.id });
    if (m.diagram) {
      const slot = h('div', {}, spinner('Loading diagram…'));
      box.append(slot);
      renderDiagram(`/api/courses/${o.slug}/diagrams/${m.diagram}`).then(d => slot.replaceChildren(figure(m.content, d))).catch(e => slot.replaceChildren(errorBox(e.message)));
    } else if (m.quizId) {
      box.append(h('div', { html: md(m.content) }));
      const qbox = h('div', { class: 'inline-quiz' }, spinner('Loading quiz…'));
      box.append(qbox);
      import('./views/quiz').then(q => q.renderInlineQuiz(qbox, o.slug, m.quizId!));
    } else box.innerHTML = md(m.content);
    return box;
  }

  function renderThread() {
    if (!current) {
      body.replaceChildren(h('div', { class: 'panel-empty' },
        h('div', { class: 'glyph' }, icon('sparkle', 24)),
        h('h4', {}, 'Select any text to ask about it')));
      return;
    }
    const t = current;
    const parent = t.parentId ? threads.find(x => x.id === t.parentId) : null;
    body.replaceChildren(
      parent ? h('div', { class: 'thread-parent' }, h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); current = parent; renderThread(); renderTabs(); } }, icon('arrowLeft', 13), `Back to “${parent.selection.slice(0, 48)}${parent.selection.length > 48 ? '…' : ''}”`)) : '',
      h('div', { class: 'thread-sel' }, `“${t.selection.slice(0, 400)}${t.selection.length > 400 ? '…' : ''}”`),
      ...t.messages.map(m => messageEl(t, m)));
    body.scrollTop = body.scrollHeight;
  }

  async function streamInto(t: ThreadView, jobId: string, waitingLabel: string) {
    busy = true; followBtn.toggleAttribute('disabled', true);
    const live = h('div', { class: 'msg appear', 'data-origin': 'thread', 'data-thread-id': t.id }, h('div', { class: 'loading' }, thinking(), h('span', {}, waitingLabel)));
    if (current?.id === t.id) { body.append(live); body.scrollTop = body.scrollHeight; }
    let text = '';
    try {
      const result = await followJob(jobId, e => {
        if (e.t === 'text') { text += e.d; streamRender(live, md(text)); if (current?.id === t.id) body.scrollTop = body.scrollHeight; }
        if (e.t === 'progress' && e.phase === 'visual-status') live.replaceChildren(spinner(`Diagram: ${e.status}…`));
        if (e.t === 'progress' && e.phase === 'note-saved') o.onNotesChanged();
      });
      t.messages.push(result.message);
    } catch (err) {
      live.replaceChildren(errorBox((err as Error).message, () => retry(t)));
      busy = false; followBtn.removeAttribute('disabled');
      return;
    }
    busy = false; followBtn.removeAttribute('disabled');
    const fresh = await api<ThreadView[]>(`/courses/${o.slug}/nodes/${o.nodeId}/threads`).catch(() => null);
    if (fresh) { threads = fresh.filter(t => t.messages.length || t.jobId); const ft = fresh.find(x => x.id === t.id); if (ft && current?.id === t.id) current = ft; }
    renderTabs();
    if (current?.id === t.id) renderThread();
  }

  async function retry(t: ThreadView) {
    const last = [...t.messages].reverse().find(m => m.role === 'user');
    const { jobId } = await api(`/courses/${o.slug}/threads/${t.id}/messages`, { body: { action: last?.action ?? 'explain', content: last?.action === 'ask' ? last.content : '' } });
    renderThread(); streamInto(t, jobId, 'Retrying…');
  }

  async function start(action: string, question?: string) {
    if (!pending) return;
    hidePopover();
    const p = pending;
    window.getSelection()?.removeAllRanges();
    openPanel();
    body.replaceChildren(spinner('Starting…'));
    try {
      const { thread, jobId } = await api<{ thread: ThreadView; jobId: string }>(`/courses/${o.slug}/threads`, {
        body: { nodeId: o.nodeId, action, selection: p.text, context: p.context, origin: p.origin, parentId: p.parentId, question },
      });
      thread.messages.push({ role: 'user', action, content: question ?? ACTIONS.find(a => a[0] === action)![1], at: new Date().toISOString() });
      threads.unshift(thread); current = thread;
      renderTabs(); renderThread();
      thread.messages.pop(); // the server returns it with the final result
      const label = action === 'draw' ? 'Drawing a diagram (draw → render → check)…' : action === 'quiz' ? 'Writing 3 questions…' : 'Thinking…';
      await streamInto(thread, jobId, label);
    } catch (err) { body.replaceChildren(errorBox((err as Error).message)); }
  }

  async function followUp() {
    const q = followInput.value.trim();
    if (!q || !current || busy) return;
    followInput.value = '';
    const t = current;
    t.messages.push({ role: 'user', action: 'ask', content: q, at: new Date().toISOString() });
    renderThread();
    try {
      const { jobId } = await api(`/courses/${o.slug}/threads/${t.id}/messages`, { body: { content: q, action: 'ask' } });
      t.messages.pop();
      await streamInto(t, jobId, 'Thinking…');
    } catch (err) { toast((err as Error).message, 'error'); }
  }

  loadThreads().then(() => {
    // Resume any answer that was still streaming when the page was left.
    const running = threads.find(t => t.jobId);
    if (running) { current = running; openPanel(); renderThread(); renderTabs(); streamInto(running, running.jobId!, 'Still working…'); }
    else renderThread();
  });

  return {
    open() { if (!current && threads.length) { current = threads[0]; renderTabs(); renderThread(); } openPanel(); },
    destroy() {
      document.removeEventListener('mouseup', onSelectionEnd);
      document.removeEventListener('keyup', onSelectionEnd);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      pop.remove();
    },
  };
}
