import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { validateAcceptance } from './lib/parity-acceptance.mjs';
const root = new URL('../', import.meta.url);
try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--release' || args[1].startsWith('-'))) {
        throw new Error('Usage: node tools/check-parity-acceptance.mjs [--release evidence.json]');
    }
    const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
    const evidence = args.length ? JSON.parse(readFileSync(args[1], 'utf8')) : undefined;
    const errors = validateAcceptance({ root, matrix: read('docs/mainnet-parity.json'), manifest: read('docs/parity-acceptance.json'),
        ...(args.length ? { evidence, commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() } : {}) });
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(args.length ? 'Release evidence complete for this commit; verify referenced reports before release.' :
        'Parity acceptance contract valid. This is not release approval; browser/manual results and unresolved scope remain explicit.');
} catch (error) {
    console.error(error.message); process.exitCode = 1;
}
