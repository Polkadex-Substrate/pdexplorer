// Runs test files in parallel (one `node --test` per file, one worker per core)
// and stops at the FIRST failing file. Exit 1 on any failure, 0 if all pass.
// A killed mutant needs a single red test; there is no reason to wait for the
// other hundred files once it has appeared.
//   node tools/lib/first-fail.mjs test/a.test.js test/b.test.js ...
// On a failure it prints "FIRST FAIL: <file> (exit code N)" and the last
// TAIL_LINES lines of that file's output on stderr, so a red baseline in CI
// names the test instead of failing silently. A green run prints nothing.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

const TAIL_LINES = 120;
const TAIL_BYTES = 64 * 1024;   // per child, kept while it runs; the rest is dropped

const files = process.argv.slice(2);
const live = new Set();
let next = 0, failed = false, running = 0;

function done(code) {
  for (const c of live) c.kill('SIGKILL');
  process.exit(code);
}
function report(file, code, tail) {
  const lines = tail.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const shown = lines.slice(-TAIL_LINES);
  process.stderr.write(`FIRST FAIL: ${file} (exit code ${code})\n${shown.join('\n')}\n`);
}
function pump() {
  while (!failed && running < availableParallelism() && next < files.length) {
    const file = files[next++];
    const child = spawn('node', ['--experimental-sqlite', '--test', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (chunk) => { tail = (tail + chunk).slice(-TAIL_BYTES); };
    child.stdout.setEncoding('utf8').on('data', keep);
    child.stderr.setEncoding('utf8').on('data', keep);
    live.add(child); running++;
    child.on('close', (code, signal) => {
      live.delete(child); running--;
      if (code !== 0 && !failed) {
        failed = true;
        report(file, code ?? signal, tail);
        done(1);
      }
      else if (next >= files.length && running === 0) done(0);
      else pump();
    });
  }
}
if (!files.length) done(0);
pump();
