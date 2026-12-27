// Runs electron/selftest.js in the real app with made-up notes and a separate profile, both in a temporary folder.
//   npm run test:app                    the app from this folder
//   npm run test:app -- --app <exe>     an installed app
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeSamples } from './sample-vault.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TIMEOUT_MS = 90000;
const at = process.argv.indexOf('--app');
const [exe, args] = at < 0 ? [createRequire(import.meta.url)('electron'), [ROOT]] : [path.resolve(process.argv[at + 1]), []];
if (process.platform === 'linux' && process.env.CI) args.push('--no-sandbox');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'notepelago-test-'));

function launch(name, env) {
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(exe, args, {
      env: { ...process.env, NOTEPELAGO_SELFTEST: '1', NOTEPELAGO_VAULT: '', NOTEPELAGO_USERDATA: path.join(temp, `${name}-profile`), NOTEPELAGO_OBSIDIAN: path.join(temp, 'none.json'), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => { output += '\nFAIL timed out'; child.kill(); }, TIMEOUT_MS);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

const vault = path.join(temp, 'Notes');
writeSamples(vault, 'en');
fs.writeFileSync(path.join(vault, '.notepelago-selftest'), '');
fs.writeFileSync(path.join(vault, 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>top.pwned = 1</script></svg>');
const unmarked = path.join(temp, 'Unmarked');
fs.mkdirSync(unmarked);
fs.writeFileSync(path.join(unmarked, 'mine.md'), 'mine\n');

const [folder, welcome, refused] = await Promise.all([
  launch('folder', { NOTEPELAGO_VAULT: vault }),
  launch('welcome', {}),
  launch('refused', { NOTEPELAGO_VAULT: unmarked }),
]);
const untouched = refused.code !== 0 && /refused/.test(refused.output) && fs.readdirSync(unmarked).join() === 'mine.md';
console.log(`${folder.output.trim()}\n\n${welcome.output.trim()}\n\n${untouched ? 'ok  ' : 'FAIL'} a folder without the marker is left alone${untouched ? '' : `\n${refused.output}`}`);
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
process.exitCode = folder.code || welcome.code || !untouched ? 1 : 0;
