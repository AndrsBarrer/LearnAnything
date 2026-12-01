export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export type JobEvent =
  | { t: 'text'; d: string; stream?: string }
  | { t: 'log'; msg: string; level?: string }
  | { t: 'tool'; name: string; detail: string; stream?: string }
  | { t: 'progress'; [k: string]: any }
  | { t: 'done'; result?: any }
  | { t: 'error'; message: string };

/** Follow a server job's events. Resolves with the result, rejects on job error. */
export function followJob(jobId: string, on: (e: JobEvent) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${jobId}/events`);
    let finished = false;
    es.onmessage = m => {
      const e = JSON.parse(m.data) as JobEvent;
      on(e);
      if (e.t === 'done') { finished = true; es.close(); resolve(e.result); }
      if (e.t === 'error') { finished = true; es.close(); reject(new Error(e.message)); }
    };
    es.onerror = () => {
      if (finished) return;
      es.close();
      reject(new Error('Lost connection to the server. Is it still running?'));
    };
  });
}
