import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import axe from 'axe-core';
import { compare } from './a11y.mjs';

const known = JSON.parse(readFileSync(new URL('./a11y-known.json', import.meta.url), 'utf8'));
// Every screen the fixture can open, read from the fixture itself, so a new one is checked too.
const fixture = readFileSync(new URL('./fixture.js', import.meta.url), 'utf8');
const screens = ['', ...new Set([...fixture.matchAll(/'(\?[a-z-]+)'/g)].map(([, name]) => name))];

test('no screen has a new accessibility problem', async ({ page }, info) => {
    // One engine at desktop width and one phone: axe reads the page, not the browser.
    test.skip(!['desktop-chromium', 'mobile-webkit-320'].includes(info.project.name), 'checked in two projects');
    test.setTimeout(240000);
    expect(screens.length).toBeGreaterThan(20);
    const { width } = page.viewportSize();
    const found = {};
    for (const screen of screens) {
        await page.goto(`/e2e/fixture.html${screen}`);
        await page.waitForTimeout(500);
        await page.addScriptTag({ content: axe.source });
        const { violations } = await page.evaluate(() => window.axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }
        }));
        found[`${screen || '?main'} ${width}`] = violations;
    }
    const { fail, lines, next } = compare(found, known);
    for (const line of lines) console.log(line);
    if (!known.recorded) console.log(`The pages for e2e/a11y-known.json:\n${JSON.stringify(next.pages)}`);
    expect(fail).toEqual([]);
});
