import fs from 'node:fs';
import path from 'node:path';
import { PROMPTS_DIR, STYLE_GUIDE_PATH } from './config.js';

/** Prompts are re-read on every call so you can tune them without restarting. */
export function loadPrompt(name: string): string {
  const raw = fs.readFileSync(path.join(PROMPTS_DIR, `${name}.md`), 'utf8');
  return raw.replace('{{STYLE_GUIDE}}', () => fs.readFileSync(STYLE_GUIDE_PATH, 'utf8'));
}
