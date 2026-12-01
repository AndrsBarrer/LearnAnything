import { runAgent } from './agent.js';
import { makeDiagram } from './diagrams.js';
import type { JobCtx } from './jobs.js';
import { courseContext } from './planner.js';
import { coursePath, newId, store, writeText } from './store.js';
import { sourcesBlock } from './lessons.js';
import type { Thread, ThreadMessage, Note } from './types.js';

export const ACTIONS = ['explain', 'elaborate', 'simplify', 'example', 'draw', 'quiz', 'ask'] as const;
export type Action = typeof ACTIONS[number];
const SAVE_AS_NOTE = new Set<Action>(['explain', 'elaborate', 'simplify', 'example', 'draw', 'ask']);
const LABEL: Record<Action, string> = {
  explain: 'Explain', elaborate: 'Elaborate', simplify: 'Simplify', example: 'Give an example',
  draw: 'Draw this', quiz: 'Quiz me on this', ask: 'Question',
};

function threadPrompt(slug: string, t: Thread, action: Action, question?: string) {
  const meta = store.meta(slug)!;
  const node = store.tree(slug)!.nodes.find(n => n.id === t.nodeId)!;
  const parent = t.parentId ? store.thread(slug, t.parentId) : null;
  const history = t.messages.map(m => `${m.role === 'user' ? 'Learner' : 'Tutor'}: ${m.content}`).join('\n\n');
  return [
    `Course context:\n${courseContext(meta)}`,
    `Current node: ${node.title}: ${node.summary}`,
    `Node sources:\n${sourcesBlock(node)}`,
    parent ? `This selection comes from an earlier tutor answer about: "${parent.selection.slice(0, 300)}"` : '',
    `Selection came from: ${t.origin}`,
    `Surrounding context:\n"""${t.context.slice(0, 2500)}"""`,
    `Selected text:\n"""${t.selection.slice(0, 1500)}"""`,
    history ? `Conversation so far:\n${history}` : '',
    `Action: ${action}${question ? `\nLearner's question: ${question}` : ''}`,
  ].filter(Boolean).join('\n\n');
}

export async function runThreadTurn(slug: string, threadId: string, action: Action, question: string | undefined, ctx: JobCtx) {
  const t = store.thread(slug, threadId)!;
  const userMsg: ThreadMessage = { role: 'user', action, content: question || LABEL[action], at: new Date().toISOString() };
  const prompt = threadPrompt(slug, t, action, question);
  t.messages.push(userMsg);
  store.saveThread(slug, t);

  let reply: ThreadMessage;
  try { reply = await produceReply(); }
  catch (e) {
    // Roll back the unanswered question so a retry doesn't duplicate it.
    const cur = store.thread(slug, threadId)!;
    if (cur.messages.at(-1)?.role === 'user') { cur.messages.pop(); store.saveThread(slug, cur); }
    throw e;
  }
  async function produceReply(): Promise<ThreadMessage> {
  let reply: ThreadMessage;
  if (action === 'draw') {
    ctx.emit({ t: 'progress', phase: 'drawing' });
    const key = newId('sel');
    const out = await makeDiagram({
      kind: 'svg',
      idea: `Visualise this for a learner: ${t.selection.slice(0, 300)}`,
      content: `Draw the single most important idea in the selected text${question ? ` (learner asked: ${question})` : ''}. Selected text: "${t.selection.slice(0, 800)}". Context: ${t.context.slice(0, 1200)}`,
      caption: '',
    }, t.context, { id: `${slug}-${key}`, signal: ctx.signal, onStatus: s => ctx.emit({ t: 'progress', phase: 'visual-status', status: s }) });
    const file = `${t.nodeId}-${key}.svg`;
    writeText(coursePath(slug, 'diagrams', file), out.svg);
    // A one-line caption, so the diagram is never shown without its point.
    const cap = await runAgent({ role: 'highlight', prompt: `${prompt}\n\nA diagram was drawn for this selection. Write ONE sentence (max 25 words) stating the idea it shows. No preamble.`, signal: ctx.signal }).catch(() => null);
    reply = { role: 'assistant', content: cap?.text.trim() || 'Diagram of the selected idea.', diagram: file, at: new Date().toISOString() };
  } else if (action === 'quiz') {
    const { generateSelectionQuiz } = await import('./quiz.js');
    const quiz = await generateSelectionQuiz(slug, t, ctx);
    reply = { role: 'assistant', content: `Here's a quick ${quiz.questions.length}-question quiz on this selection.`, quizId: quiz.id, at: new Date().toISOString() };
  } else {
    const r = await runAgent({ role: 'highlight', prompt, onText: d => ctx.emit({ t: 'text', d }), signal: ctx.signal });
    reply = { role: 'assistant', content: r.text.trim(), at: new Date().toISOString() };
  }
  return reply;
  }

  const fresh = store.thread(slug, threadId)!;
  fresh.messages.push(reply);
  store.saveThread(slug, fresh);

  if (SAVE_AS_NOTE.has(action)) {
    const notes = store.notes(slug, t.nodeId);
    const note: Note = {
      id: newId('note'), threadId, action: LABEL[action], selection: t.selection.slice(0, 500), at: reply.at,
      content: reply.diagram ? `![${reply.content}](/api/courses/${slug}/diagrams/${reply.diagram})\n\n${reply.content}` : (question ? `**Q: ${question}**\n\n${reply.content}` : reply.content),
    };
    store.saveNotes(slug, t.nodeId, [note, ...notes]);
    ctx.emit({ t: 'progress', phase: 'note-saved', noteId: note.id });
  }
  return { message: reply };
}

export function createThread(slug: string, input: { nodeId: string; action: Action; selection: string; context: string; origin: string; parentId?: string }): Thread {
  const t: Thread = {
    id: newId('th'), nodeId: input.nodeId, parentId: input.parentId, action: input.action,
    selection: input.selection, context: input.context, origin: input.origin, messages: [], createdAt: new Date().toISOString(),
  };
  store.saveThread(slug, t);
  return t;
}
