import { getBrowser } from './browser.js';

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export interface UrlCheck { ok: boolean; status?: number; reason?: string; finalUrl?: string; title?: string }

/** Readable text of pages we've loaded, cached on disk so lessons can quote sources without re-fetching. */
const PAGE_DIR = path.join(DATA_DIR, '.cache', 'pages');
const pageFile = (url: string) => path.join(PAGE_DIR, crypto.createHash('sha1').update(url).digest('hex') + '.txt');
const pageMem = new Map<string, string>(); // available instantly; disk copy is written in the background
function savePageText(url: string, text: string) {
  if (text.length < 300) return;
  const t = text.slice(0, 60_000);
  pageMem.set(url, t);
  if (pageMem.size > 400) pageMem.delete(pageMem.keys().next().value!);
  fs.mkdirSync(PAGE_DIR, { recursive: true });
  fs.writeFile(pageFile(url), t, () => {});
}
export function cachedPageText(url: string): string | null {
  const m = pageMem.get(url);
  if (m) return m;
  try { return fs.readFileSync(pageFile(url), 'utf8'); } catch { return null; }
}
/** Crude but dependency-free HTML → readable text (prefers <main>/<article>). */
export function htmlToText(html: string): string {
  const main = html.match(/<(main|article)[\s>][\s\S]*?<\/\1>/i)?.[0] ?? html;
  return main
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|button|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|br)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&#\d+;/g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}
const cache = new Map<string, Promise<UrlCheck>>();
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

import { mark } from './diag.js';

async function viaFetch(url: string): Promise<UrlCheck> {
  mark(`fetch ${url.slice(0, 80)}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': UA, Accept: 'text/html,application/pdf,*/*' } });
    const isHtml = /html|xml|text\/plain/.test(r.headers.get('content-type') ?? 'text/html');
    if (!(r.ok && isHtml)) await r.body?.cancel().catch(() => {}); // don't download PDFs etc.
    const body = r.ok && isHtml ? (await r.text()).slice(0, 600_000) : '';
    const title = body.match(/<title[^>]*>([^<]{1,200})/i)?.[1]?.trim();
    if (body) { mark(`htmlToText ${body.length}b`); savePageText(url, htmlToText(body)); }
    return { ok: r.ok, status: r.status, finalUrl: r.url, title, reason: r.ok ? undefined : `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, reason: (e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message };
  } finally { clearTimeout(timer); }
}

/** Some reputable sites block non-browser clients; retry those in headless Chrome. */
async function viaBrowser(url: string): Promise<UrlCheck> {
  mark(`browser-check ${url.slice(0, 80)}`);
  const b = await getBrowser();
  const ctx = await b.newContext({ userAgent: UA });
  const page = await ctx.newPage();
  try {
    const resp = await page.goto(url, { timeout: 25000, waitUntil: 'domcontentloaded' });
    const status = resp?.status() ?? 0;
    const ok = status >= 200 && status < 400;
    if (ok) savePageText(url, await page.evaluate(() => ((document.querySelector('main, article') ?? document.body) as HTMLElement)?.innerText ?? '').catch(() => ''));
    return { ok, status, finalUrl: page.url(), title: ok ? await page.title() : undefined, reason: ok ? undefined : `HTTP ${status} (browser)` };
  } catch (e) {
    return { ok: false, reason: `browser: ${(e as Error).message.split('\n')[0]}` };
  } finally { await ctx.close(); }
}

export function checkUrl(url: string): Promise<UrlCheck> {
  if (!/^https?:\/\//i.test(url)) return Promise.resolve({ ok: false, reason: 'not an http(s) URL' });
  if (!cache.has(url)) {
    cache.set(url, (async () => {
      const f = await viaFetch(url);
      if (f.ok) return f;
      if (f.status && f.status >= 400 && f.status < 500 && ![401, 403, 429].includes(f.status)) return f; // 404/410: really gone
      const b = await viaBrowser(url).catch(e => ({ ok: false, reason: String(e) }) as UrlCheck);
      return b.ok ? b : { ...f, reason: `${f.reason}; ${b.reason}` };
    })());
    setTimeout(() => cache.delete(url), 60 * 60_000);
  }
  return cache.get(url)!;
}

/** Registrable-ish domain, used to judge source independence. */
export function siteOf(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    const parts = host.split('.');
    const twoLevel = /^(co|ac|edu|gov|org|com)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
    return parts.slice(twoLevel ? -3 : -2).join('.');
  } catch { return url; }
}

export async function pMap<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
