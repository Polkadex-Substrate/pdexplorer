// The UX check (scripts/ux-check.mjs) stops clear breaks of docs/UX-RULES.md in new lines. It is shared
// with the other Polkadex apps, so its own tests run as they are. Below them: the settings fit this app.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import '../scripts/uxCheck.test.mjs';
import { checkText } from '../scripts/ux-check.mjs';
import settings from '../scripts/ux-check.config.mjs';

const reads = (path) => settings.files.test(path) && !settings.skip.test(path);
const rules = (path, text) => checkText(path, text, settings).map((hit) => hit.rule);

test('it reads the pages, the styles and the browser code, not the server, the tests or the runtime data', () => {
    for (const path of ['index.html', 'script.js', 'styles.css', 'lib/ui-parts.js']) assert.ok(reads(path), path);
    for (const path of ['server.js', 'db.js', 'test/ux-check.test.js', 'lib/data/metadata.js', 'docs/UX-RULES.md']) assert.ok(!reads(path), path);
});

test('a colour and the brand gradient are written once, as tokens', () => {
    assert.deepEqual(rules('styles.css', ':root { --brand: linear-gradient(90deg, #E6007A, #6745D2); }'), []);
    assert.deepEqual(rules('styles.css', '.a { background: linear-gradient(90deg, #E6007A, #6745D2); }'), ['colour', 'gradient']);
    assert.deepEqual(rules('lib/ui-parts.js', "const a = '<i style=\"color: #E6007A\"></i>';"), ['colour']);
    assert.deepEqual(rules('lib/brand-page.js', "const a = '<i style=\"color: #E6007A\"></i>';"), []);
});

test('CI has the history it needs to compare a pull request with its base', () => {
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const job = ci.slice(ci.indexOf('\n  test:'), ci.indexOf('\n  plan:'));
    assert.match(job, /fetch-depth: 0/);
    assert.match(job, /run: npm run check:ux/);
});
