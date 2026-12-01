/**
 * Smoke test: confirms the Agent SDK runs with your Claude Code login and streams.
 * It deliberately sets a fake ANTHROPIC_API_KEY in this process to prove the app
 * strips it: if the key leaked through, auth would fail.
 */
import { runAgent } from '../server/agent.js';

process.env.ANTHROPIC_API_KEY = 'sk-ant-fake-key-should-never-be-used';
let deltas = 0;
const t0 = Date.now();
const r = await runAgent({
  role: 'smoke',
  prompt: 'Say hello and name one thing that is fun to learn.',
  onText: d => { deltas++; process.stdout.write(d); },
});
console.log('\n---');
console.log('apiKeySource:', r.apiKeySource, '(none = Claude Code login, not an API key)');
console.log('model:', r.model, '| stream deltas:', deltas, '| ms:', Date.now() - t0);
const ok = r.apiKeySource !== 'ANTHROPIC_API_KEY' && deltas > 0 && r.text.length > 0;
console.log(ok ? 'SMOKE TEST PASSED' : 'SMOKE TEST FAILED');
process.exit(ok ? 0 : 1);
