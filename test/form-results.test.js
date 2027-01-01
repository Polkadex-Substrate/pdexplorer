// The result line of the 15 forms that sign through lib/reviewed-call-submit.js: one table for the real view modules
// (test/helpers/form-results-world.js). A failure, a no in the wallet and "it can still go through" must not look the same.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { Window } from 'happy-dom';
import * as signWait from '../lib/sign-wait.js';
register('./helpers/form-results-hooks.mjs', import.meta.url);
const { FORMS, MOMENTS, QUEUED, EXECUTED, OPEN_ENDS, PLAIN_ENDS, LINKS, WORDS, mountForm } = await import('./helpers/form-results-world.js');

const PAGE = readFileSync(new URL('../index.html', import.meta.url), 'utf8').split('<body')[1].split('</body>')[0].replace(/^[^>]*>/, '');
const windows = [];
after(async () => { for (const win of windows) await win.happyDOM.close(); });
function page(form) {
    const win = new Window({ url: 'https://example.org/', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } });
    windows.push(win);
    if (form.page) win.document.body.innerHTML = PAGE;
    return win;
}
const mount = (form, chain) => mountForm(form, page(form), chain);
const ICON = { ok: 'bx-check', note: 'bx-info-circle', error: 'bx-error-circle' };
const linksOf = (el) => [...el.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]);
// What the line shows: its look by icon and data-state together, its words, its links.
function look(el, want, what) {
    assert.equal(el.getAttribute('data-state'), want, `${what}: data-state`);
    const icons = [...el.querySelectorAll('i')];
    assert.equal(icons.length, want ? 1 : 0, `${what}: icons`);
    if (want) {
        assert.equal(el.firstChild, icons[0], `${what}: the icon comes first`);
        assert.deepEqual([...icons[0].classList].sort(), ['bx', ICON[want], 'ui-hint-icon'].sort(), `${what}: icon`);
        assert.equal(icons[0].getAttribute('aria-hidden'), 'true');
    }
    assert.equal(el.getAttribute('role'), 'status', `${what}: role`);
    assert.ok(el.classList.contains('ui-caption'), `${what}: class`);
}
const settle = () => new Promise((r) => setTimeout(r, 0));

for (const form of FORMS) describe(form.name, () => {
    test('every moment and every end has its own look, in any order, with the words of today', async () => {
        const x = await mount(form, form.verify ? { [form.verify]: () => new Promise(() => {}) } : {});
        const ends = [...OPEN_ENDS.map(([n, r]) => [n, 'note', r, LINKS]), ...PLAIN_ENDS.map(([n, want, r]) => [n, want, r, []])];
        const run = async (n, want, r, links) => {
            const t = await x.press();
            t.show(MOMENTS[0][2]); look(x.line(), null, `${n}: a new try`);
            t.show(r.end);   // an end by a status comes like this only, with no error behind it
            look(x.line(), want, n + ', shown');
            assert.deepEqual(linksOf(x.line()), links, `${n}, shown: links`);
            await t.done(r);
            look(x.line(), want, n);
            assert.equal(x.line().textContent.startsWith(r.error), true, `${n}: words`);
            assert.deepEqual(linksOf(x.line()), links, `${n}: links`);
            if (!links.length) assert.equal(x.line().textContent, r.error);
        };
        for (const list of [ends, [...ends].reverse()]) for (const e of list) await run(...e);
        const t = await x.press();
        for (const [n, want, m] of [...MOMENTS, ...[...MOMENTS].reverse()]) {
            t.show(m);
            look(x.line(), want, n);
            assert.ok(x.line().textContent.startsWith(WORDS(m)), `${n}: words`);
        }
        t.show(EXECUTED);
        look(x.line(), 'ok', 'finalized and executed');
        assert.equal(x.line().textContent, WORDS(EXECUTED));
    });

    test('a motion that was opened is a note, and a link of the form stays beside the icon', async () => {
        const x = await mount(form), t = await x.press();
        t.show(QUEUED);
        await settle();
        look(x.line(), 'note', 'motion opened');
        if (['bounty', 'collective proposal', 'staking maintenance', 'treasury maintenance'].includes(form.name)) {
            assert.match(linksOf(x.line())[0][0], /^\/council\/motion\/0x/);
            assert.match(x.line().textContent, /View (Council )?motion$/);
        }
    });

    test('an end without a tracker, and an error before the submission, are errors; no button press keeps an old look', async () => {
        const x = await mount(form);
        let t = await x.press();
        await t.done(OPEN_ENDS[0][1]);
        look(x.line(), 'note', 'not confirmed');
        t = await x.press();
        look(x.line(), null, 'a new try before its first word');
        assert.deepEqual(linksOf(x.line()), []);
        await t.done({ error: 'Something else.' });
        look(x.line(), 'error', 'an error without a model');
        assert.equal(x.line().textContent, 'Something else.');
        x.refuse = 'Unlock your wallet.';
        x.q(form.press).disabled = false; x.q(form.press).click();
        await x.until(() => x.line().textContent === x.refuse);
        look(x.line(), 'error', 'an error before the submission');
    });

    if (form.verify) test('what the form says after it read the chain keeps the icon and its links', async () => {
        for (const [answer, want, words] of [[null, 'ok', form.good], [async () => { throw new Error('No answer'); }, form.keeps ? 'ok' : 'note', form.bad]]) {
            const x = await mount(form, answer ? { [form.verify]: answer } : {}), t = await x.press();
            t.show(EXECUTED);
            await x.until(() => words.test(x.line().textContent));
            look(x.line(), want, String(words));
            assert.deepEqual(linksOf(x.line()).map(([href]) => href), form.links && !(form.name === 'bounty' && answer) && !(form.name === 'public proposal' && answer) ? form.links : []);
        }
    });

    test('a late answer of an older try draws nothing', async () => {
        const x = await mount(form), first = await x.press();
        first.show(MOMENTS[0][2]);
        if (form.edit) x.q(form.edit).dispatchEvent(new x.win.Event('change', { bubbles: true }));   // this one refuses a second press while the first runs
        const second = await x.press();
        second.show(MOMENTS[1][2]);
        const words = x.line().textContent;
        first.show(PLAIN_ENDS[0][2].end);
        await first.done(OPEN_ENDS[0][1]);
        look(x.line(), null, 'the newer try');
        assert.equal(x.line().textContent, words);
    });
});

for (const [name, prepare] of [['identity editor', 'prepareJudgement'], ['identity links', 'prepareLinks']]) {
    test(`${name}: a check of the chain that took too long is a note, nothing was sent`, async () => {
        const form = FORMS.find((f) => f.name === name), x = await mount(form, { [prepare]: async () => { throw Object.assign(new Error('late'), { timedOut: true }); } });
        x.q(form.press).disabled = false; x.q(form.press).click();
        await x.until(() => x.line().textContent === signWait.CHECK_LATE_TEXT);
        look(x.line(), 'note', 'the time limit');
    });
}

describe('the pair in lib/sign-wait.js', () => {
    const line = () => { const p = page({}).document.createElement('p'); p.setAttribute('role', 'status'); return p; };
    test('links are internal paths only and words are never markup', () => {
        const el = line(), end = { ...OPEN_ENDS[0][1].end, links: [...['javascript:alert(1)', '//evil.example/x', 'https://evil.example', '/\\evil.example', '/tx/1 2', 'tx/1', undefined].map((href) => ({ href, label: 'Bad' })), null, { href: '/tx/1/0x2', label: '<b>Look</b>' }] };
        signWait.showTxResult(el, end, '<img src=x onerror=1> words');
        assert.deepEqual(linksOf(el), [['/tx/1/0x2', '<b>Look</b>']]);
        assert.equal(el.querySelector('img,b'), null);
        signWait.addTxResult(el, ' <u>more</u> ', { href: '//evil.example', label: 'Bad' }, { href: '/democracy/proposal/3#discussion', label: 'Discussion' });
        assert.deepEqual(linksOf(el).map(([href]) => href), ['/tx/1/0x2', '/democracy/proposal/3#discussion']);
        assert.equal(el.querySelector('u'), null);
        look2(el);
    });
    const look2 = (el) => { assert.equal(el.getAttribute('data-state'), 'note'); assert.equal(el.querySelectorAll('i').length, 1); };
    test('an open end that has no address or no hash shows only the link it has', () => {
        const el = line(), { end } = OPEN_ENDS[0][1];
        signWait.showTxResult(el, { ...end, links: end.links.slice(1) }, 'Not confirmed.');
        assert.deepEqual(linksOf(el), [LINKS[1]]);
        signWait.showTxResult(el, { ...end, links: undefined }, 'Not confirmed.');
        assert.deepEqual(linksOf(el), []);
    });
    test('the links that say where to look open a new tab and say so; a link that the form adds itself stays as it is', () => {
        const el = line(), look = (a) => ['target', 'rel', 'aria-label'].map((k) => a.getAttribute(k));
        for (const [name, { end }] of OPEN_ENDS) {
            signWait.showTxResult(el, end, 'Not confirmed.'); signWait.addTxResult(el, { href: '/block/5', label: 'Block' });
            const all = [...el.querySelectorAll('a')], own = all.pop();
            assert.ok(all.length > 0, name);
            for (const a of all) assert.deepEqual(look(a), ['_blank', 'noopener', `${a.textContent} (opens in a new tab)`], name);
            assert.deepEqual(look(own), [null, null, null], name);
            assert.equal(end.links.some((l) => 'tab' in l), false, 'the model is not changed');
        }
    });
    test('the links stand in one row under the words, whatever is added later; the words stay one sentence', () => {
        const el = line();
        signWait.showTxResult(el, OPEN_ENDS[0][1].end, 'Not confirmed. Look first.');
        signWait.addTxResult(el, ' Checked again.', { href: '/block/5', label: 'Block' });
        const row = el.lastChild;
        assert.equal(el.querySelectorAll('.tx-card-links').length, 1);
        assert.equal(row.className, 'tx-card-links');
        assert.equal(row.querySelectorAll('a').length, 3);
        assert.equal([...el.childNodes].slice(1, -1).map((n) => n.textContent).join(''), 'Not confirmed. Look first. Checked again.');
        signWait.showTxResult(el, 'ok', 'Done.');
        assert.equal(el.querySelector('.tx-card-links'), null);
    });
    test('still waiting and processed keep the links to look it up; a look nobody knows and no end at all are errors', () => {
        const el = line();
        for (const stage of ['waiting', 'processed']) {
            signWait.showTxResult(el, { stage, tone: 'neutral', stageText: 'x', links: OPEN_ENDS[0][1].end.links });
            assert.deepEqual([el.getAttribute('data-state'), linksOf(el)], ['note', LINKS], stage);
        }
        for (const end of ['bogus', null, undefined]) {
            signWait.showTxResult(el, end);
            assert.deepEqual([el.getAttribute('data-state'), el.textContent, /undefined/.test(el.innerHTML)], ['error', '', false], String(end));
        }
    });
    test('an error text with an end that is still on its way is a note, not a failure', () => {
        const el = line();
        signWait.showTxResult(el, MOMENTS[1][2], 'Request timed out. Check its status before trying again.');
        look2(el);
    });
});

test('on a phone the links of a result line are 44 px high, with a visible focus', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    const el = page({}).document.createElement('p');
    signWait.showTxResult?.(el, OPEN_ENDS[0][1].end, 'x');
    assert.equal(el.querySelector('a')?.className, 'tx-card-link');
    assert.match(css, /@media \(max-width: 640px\) \{[^@]*\.tx-card-link[^{]*\{[^}]*min-height: 44px/);
    assert.match(css, /\.tx-card-link:focus-visible[^{]*\{[^}]*outline: 2px solid var\(--/);
});
