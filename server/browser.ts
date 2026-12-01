import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';

/** Find a local Chromium/Chrome. Override with LEARN_CHROME=/path/to/chrome. */
function findChrome(): string | undefined {
  if (process.env.LEARN_CHROME) return process.env.LEARN_CHROME;
  const pw = path.join(os.homedir(), '.cache', 'ms-playwright');
  const candidates: string[] = [];
  if (fs.existsSync(pw)) {
    for (const d of fs.readdirSync(pw).sort().reverse()) {
      if (d.startsWith('chromium_headless_shell-')) candidates.push(path.join(pw, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
      if (d.startsWith('chromium-')) candidates.push(path.join(pw, d, 'chrome-linux64', 'chrome'), path.join(pw, d, 'chrome-linux', 'chrome'));
    }
  }
  candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  return candidates.find(c => fs.existsSync(c));
}

let browserP: Promise<Browser> | null = null;
export function getBrowser(): Promise<Browser> {
  if (!browserP) {
    const executablePath = findChrome();
    if (!executablePath) throw new Error('No Chrome/Chromium found for rendering diagrams. Set LEARN_CHROME.');
    browserP = chromium.launch({ executablePath, headless: true });
    browserP.catch(() => { browserP = null; });
  }
  return browserP;
}
export async function closeBrowser() { if (browserP) (await browserP).close(); browserP = null; }
