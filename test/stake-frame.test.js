// The frame of the Stake PDEX card: a head, one scrolling part and a foot that never scrolls, so the button that signs is
// always on screen. Happy DOM checks the markup and the cascade; the pixels are measured on the scenes in a real browser.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { parseRules } from './helpers/css-rules.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const HTML = read('../index.html'), CSS = read('../styles.css'), SCENES = read('../tools/preview-scenes.mjs');
const RULES = parseRules(CSS);
const decls = (sel, media = '') => Object.assign({}, ...RULES.filter(r => (r.media || '') === media && r.selectors.includes(sel)).map(r => r.decls));

function modal(t, { width = 1280, view = 'simple' } = {}) {
    const window = new Window({ width, height: 800, settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    t.after(() => window.happyDOM.close());
    const doc = window.document;
    doc.write(HTML);
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.append(style);
    doc.querySelector('#stake-modal').style.display = 'flex';
    const body = doc.querySelector('#stake-modal .stake-modal-body');
    body.classList.toggle('is-simple', view === 'simple'); body.classList.toggle('is-advanced', view === 'advanced');
    return { doc, body, q: (s) => body.querySelector(s), style: (e) => { assert.ok(e, 'the element is not in the card'); return window.getComputedStyle(e); } };
}

describe('markup: head, scroll, foot', () => {
    test('three parts, in the order a keyboard meets them', t => {
        const { body } = modal(t);
        assert.deepEqual(Array.from(body.children).map(e => e.className), ['stake-head', 'stake-scroll', 'stake-foot']);
    });
    test('the head has the title, the help link, the view switch and close, in that order', t => {
        const { body } = modal(t);
        const at = ['#stake-title', '#stake-title .help-inline-icon', '#stake-view-switch', '#close-stake-modal'].map(s => Array.from(body.querySelectorAll('.stake-head *')).indexOf(body.querySelector(s)));
        assert.ok(at.every(i => i >= 0), `missing from the head: ${at}`);
        assert.deepEqual(at.slice().sort((a, b) => a - b), at);
    });
    test('the foot has the messages, the fee and the button; everything else scrolls', t => {
        const { q } = modal(t);
        assert.ok(q('.stake-foot'), 'the card has no foot');
        assert.deepEqual(Array.from(q('.stake-foot').children).map(e => e.id), ['stake-open-note', 'stake-modal-error', 'stake-foot-summary', 'stake-review-link', 'stake-fee', 'stake-foot-action', 'submit-stake-tx-btn', 'stake-primary-reason']);
        for (const s of ['.stake-intro', '#stake-adv-notes', '#stake-tracked', '.stake-row', '#stake-simple', '#stake-rewards', '.stake-advanced', '#stake-sign', '#stake-optional']) assert.ok(q('.stake-scroll > ' + s), `${s} is not in the scrolling part`);
        assert.equal(q('#stake-fee').getAttribute('aria-live'), 'polite');
        assert.equal(q('#stake-fee').hidden, true);
        assert.equal(q('#stake-modal-error').getAttribute('role'), 'alert');
    });
});

describe('styles: only the middle scrolls', () => {
    test('the card is capped to the screen and never scrolls itself', () => {
        const d = decls('.stake-modal-body');
        assert.equal(d['max-height'], 'calc(100dvh - 24px)');
        assert.notEqual(d['overflow-y'], 'auto');
        assert.equal(d.display, 'flex');
        assert.equal(d['flex-direction'], 'column');
        for (const r of RULES) if (r.selectors.includes('.stake-modal-body')) assert.ok(!/96vh/.test(r.decls['max-height'] || ''), 'a phone rule takes the cap back');
    });
    test('the middle scrolls and keeps a focused field clear of the foot; the foot keeps its height', () => {
        const s = decls('.stake-scroll'), f = decls('.stake-foot');
        assert.equal(s['overflow-y'], 'auto');
        assert.equal(s['min-height'], '0');
        assert.ok(parseInt(s['scroll-padding-bottom'], 10) >= 16);
        assert.equal(f['flex-shrink'], '0');
        assert.equal(f['overflow-y'], undefined);
    });
    test('nothing in the foot is sticky: it is out of the scrolling part', () => {
        for (const r of RULES) if (r.selectors.some(x => /submit-stake-tx-btn|stake-foot/.test(x))) assert.notEqual(r.decls.position, 'sticky', r.selectors.join());
    });
    test('Advanced: two columns inside the scrolling part from 900 px, one ordered column below', t => {
        const wide = modal(t, { width: 1200, view: 'advanced' });
        assert.equal(wide.style(wide.q('.stake-scroll')).display, 'grid');
        for (const width of [320, 390, 844]) {
            const m = modal(t, { width, view: 'advanced' });
            const s = m.style(m.q('.stake-scroll'));
            assert.deepEqual([s.display, s.flexDirection], ['flex', 'column']);
            const order = (x) => Number(m.style(m.q(x)).order);
            assert.ok(order('.stake-row') < order('#stake-selection') && order('#stake-selection') < order('.stake-picker-all') && order('.stake-picker-all') < order('#stake-sign'));
        }
    });
    test('a short screen (a laptop at 200%, a phone on its side): the whole card scrolls, so a tall foot never cuts off the button', () => {
        const short = RULES.map(r => r.media).find(m => m && m.includes('(max-height: 480px)'));
        assert.ok(short, 'no rule for a short screen');
        const at = (sel) => decls(sel, short);
        assert.equal(at('.stake-modal-body')['overflow-y'], 'auto');
        assert.deepEqual([at('.stake-scroll').flex, at('.stake-scroll')['overflow-y']], ['none', 'visible']);
        assert.equal(at('.stake-modal-body.is-advanced')['grid-template-rows'], 'auto', 'the two columns of Advanced grow with their content too');
        const after = (sel) => CSS.lastIndexOf('@media (max-height: 480px)') > CSS.lastIndexOf(sel);
        assert.ok(after('.stake-modal-body.is-advanced { display: grid') && after('.stake-scroll { flex: 1 1 auto'), 'the short screen rule must come last to win');
    });
    test('a browser without subgrid gets the same two columns and gap in Advanced', () => {
        const rule = CSS.match(/\.stake-modal-body\.is-advanced \.stake-scroll \{ display: grid;[^}]*\}/)[0];
        assert.match(rule, /grid-template-columns: 360px minmax\(0, 1fr\);.*column-gap: 24px;.*grid-template-columns: subgrid;/);
    });
});

describe('styles: type and colour', () => {
    test('every button in the card is drawn in the page font', t => {
        for (const view of ['simple', 'advanced']) {
            const { body } = modal(t, { view });
            for (const c of ['.validate-primary', '.validate-text-btn', '.validate-secondary', '.stake-max-btn']) assert.equal(decls(c)['font-family'], 'inherit', c);
            for (const b of body.querySelectorAll('button')) {
                const own = Array.from(b.classList).filter(c => decls('.' + c)['font-family'] === 'inherit');
                assert.ok(own.length || b.querySelector('.bx') && !b.textContent.trim(), `${b.id || b.className} has text and no font-family: inherit`);
            }
        }
    });
    test('the amount is the largest figure, the past return is plain text, a declined signature is grey and a failure red', t => {
        const i = decls('.stake-amount-wrap input'), r = decls('.stake-return-value');
        assert.deepEqual([i['font-size'], i['font-weight']], ['1.25rem', '600']);
        assert.deepEqual([r['font-size'], r.color], ['1rem', 'var(--text-primary)']);
        const { q, style } = modal(t);
        const e = q('#stake-modal-error');
        e.style.display = 'block';
        const red = style(e).color;
        e.setAttribute('data-state', 'note');
        assert.notEqual(style(e).color, red);
        assert.equal(decls('.staking-error[data-state="note"]').color, 'var(--text-secondary)');
        assert.equal(decls('.staking-error').color, 'var(--error)');
    });
});

describe('scenes', () => {
    test('every Stake scene is drawn at 1280, 768, 375 and 320', async () => {
        const { stakeSceneWidths } = await import('../tools/preview-scenes.mjs');
        assert.equal(typeof stakeSceneWidths, 'function', 'the scene tool does not list the widths of the Stake scenes');
        const all = stakeSceneWidths();
        assert.ok(Object.keys(all).length >= 30);
        for (const [id, widths] of Object.entries(all)) assert.deepEqual(widths, [1280, 768, 375, 320], id);
    });
    test('the fee states, a decline and a failure each have a scene', () => {
        for (const id of ['stake-fee-waiting', 'stake-fee-unknown', 'stake-fee-short', 'stake-declined', 'stake-failed']) assert.ok(SCENES.includes(`id: '${id}'`), id);
    });
});

test('the fee line reads amounts for signing: AGENTS.md lists it as MONEY', () => {
    assert.match(read('../AGENTS.md').replace(/\s+/g, ' '), /Staking and validator actions:\*\*[^*]*`lib\/stake-fee\.js`/);
});
