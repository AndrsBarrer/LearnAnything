/** Child process that runs Claude agents for the server (see agent-client.ts). */
import { runOnceLocal, AgentError } from './agent.js';

const aborts = new Map<number, AbortController>();
process.on('message', async (m: any) => {
  if (m.type === 'abort') { aborts.get(m.id)?.abort(); return; }
  if (m.type !== 'run') return;
  const ac = new AbortController();
  aborts.set(m.id, ac);
  const send = (msg: object) => process.send?.({ id: m.id, ...msg });
  try {
    const result = await runOnceLocal({
      ...m.opts, signal: ac.signal,
      onText: (d: string) => send({ type: 'text', d }),
      onTool: (name: string, input: unknown) => send({ type: 'tool', name, input }),
      onToolResult: (summary: string, isError: boolean) => send({ type: 'toolResult', summary, isError }),
      onRateLimit: (info: unknown) => send({ type: 'ratelimit', info }),
    });
    send({ type: 'done', result });
  } catch (e) {
    send({ type: 'error', message: (e as Error).message, name: (e as Error).name, resetsAt: (e as any).resetsAt,
      retriable: (e as any).retriable !== false && (!(e instanceof AgentError) || (e as AgentError).retriable) });
  } finally { aborts.delete(m.id); }
});
process.on('disconnect', () => process.exit(0));
