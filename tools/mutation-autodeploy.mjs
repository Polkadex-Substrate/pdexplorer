// Mutation harness for tools/autodeploy.sh, the server-side continuous deploy.
//
// The two guards that decide WHAT reaches production: a commit is deployed only
// when its own push-to-main CI run succeeded, and only when it descends from the
// deployed commit. Each mutant below removes one guard; a survivor means the
// suite would not notice production deploying a red or force-pushed commit.
//
//   node tools/mutation-autodeploy.mjs

import { readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { suiteMustPass } from './lib/suite-runner.mjs';

const F = 'tools/autodeploy.sh';
const MUTANTS = [
    [F, 'v="$(ci_verdict "$tip")"', 'v=success',
        'the CI-success check is dropped (deploys whatever is on main)'],
    [F, 'if ! is_ancestor "$deployed" "$tip"; then', 'if false; then',
        'the descendant check is dropped (a force-push deploys)'],
    [F, 'and r.get("head_sha") == sha and r.get("event") == "push" and r.get("head_branch") == "main"',
        'and True',
        'any green run counts, not the push-to-main run for that SHA'],
    [F, 'if [ "$before" != "$after" ]; then', 'if false; then',
        'a migration no longer blocks the automatic rollback'],
    [F, 'PDX_DEPLOY_LOCK_HELD=1 DEPLOY_SHA="$sha"', 'PDX_DEPLOY_LOCK_HELD=1',
        'deploy.sh is not told which SHA (it would pull main)'],
];

let survived = 0, skipped = 0;
for (const [file, from, to, label] of MUTANTS) {
    const src = readFileSync(file, 'utf8');
    if (!src.includes(from)) { console.log(`SKIP     ${label}`); skipped++; continue; }
    copyFileSync(file, `${file}.bak`);
    writeFileSync(file, src.replace(from, to));
    let caught = false;
    try { suiteMustPass(file); } catch { caught = true; }
    copyFileSync(`${file}.bak`, file);
    rmSync(`${file}.bak`, { force: true });
    if (caught) console.log(`KILLED   ${label}`);
    else { console.log(`SURVIVED ${label}   <-- NOT COVERED`); survived++; }
}
console.log(`\n${MUTANTS.length} mutants: ${MUTANTS.length - survived - skipped} killed, ${survived} survived, ${skipped} skipped`);
process.exit(survived || skipped ? 1 : 0);
