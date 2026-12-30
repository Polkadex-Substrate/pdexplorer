// The in-app confirm that replaces window.confirm for the unsent-text prompt:
// an alertdialog, focus trapped, Escape = cancel, answer as a promise.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createConfirmDialog } from '../lib/confirm-dialog.js';
import { El } from './helpers/mini-dom.js';

function fakeDoc() {
    const doc = new El('html');
    doc.body = new El('body'); doc.add(doc.body);
    doc.activeElement = null;
    doc.createElement = (tag) => {
        const e = new El(tag); e.ownerDoc = doc;
        e.appendChild = (c) => { c.ownerDoc = doc; return e.add(c); };
        e.remove = () => { if (e.parent) e.parent.children = e.parent.children.filter(c => c !== e); e.parent = null; };
        return e;
    };
    doc.body.appendChild = (c) => { c.ownerDoc = doc; return doc.body.add(c); };
    doc.contains = (o) => { for (let e = o; e; e = e.parent) if (e === doc) return true; return false; };
    return doc;
}
const open = (doc, msg = 'Close without sending?') => {
    const ask = createConfirmDialog(doc);
    const p = ask(msg);
    const dlg = doc.querySelector('[role="alertdialog"]');
    return { p, dlg, backdrop: dlg && dlg.parent };
};
const btn = (dlg, label) => dlg.querySelectorAll('button').find(b => b.attrs['data-confirm'] === label);

describe('the in-app confirm dialog', () => {
    test('a line that is known after the answer is written nowhere', async () => {
        const doc = fakeDoc();
        let known; const later = new Promise((r) => { known = r; });
        const { p, dlg } = open(doc, [{ text: 'Reading', later }]);
        const line = dlg.querySelectorAll('p')[0];
        assert.equal(line.textContent, 'Reading');
        btn(dlg, 'cancel').click();
        assert.equal(await p, false);
        known('Too late'); await later; await null;
        assert.equal(line.textContent, 'Reading');
    });
    test('is an accessible alertdialog carrying the message', () => {
        const doc = fakeDoc(); const { dlg } = open(doc, 'Hello there');
        assert.ok(dlg);
        assert.equal(dlg.getAttribute('aria-modal'), 'true');
        assert.ok(dlg.getAttribute('aria-labelledby') && dlg.getAttribute('aria-describedby'));
        const text = (e) => String(e.textContent || '') + e.children.map(text).join('');
        assert.ok(text(dlg).includes('Hello there'));
        assert.ok(!dlg.closest('.modal'), 'not a .modal: the global Esc handler must not treat it as one');
    });
    test('focus starts on the safe choice (keep editing), not on Discard', () => {
        const doc = fakeDoc(); const { dlg } = open(doc);
        assert.equal(doc.activeElement, btn(dlg, 'cancel'));
    });
    test('Discard answers true and removes the dialog; focus returns to the opener', async () => {
        const doc = fakeDoc(); const opener = doc.createElement('button'); doc.body.appendChild(opener); opener.focus();
        const { p, dlg } = open(doc);
        btn(dlg, 'confirm').click();
        assert.equal(await p, true);
        assert.equal(doc.querySelector('[role="alertdialog"]'), null);
        assert.equal(doc.activeElement, opener);
    });
    test('Keep editing answers false', async () => {
        const doc = fakeDoc(); const { p, dlg } = open(doc);
        btn(dlg, 'cancel').click();
        assert.equal(await p, false);
        assert.equal(doc.querySelector('[role="alertdialog"]'), null);
    });
    test('Escape cancels, and does not reach the page-level Escape handler', async () => {
        const doc = fakeDoc(); const { p, dlg } = open(doc);
        const ev = dlg.dispatch('keydown', { key: 'Escape' });
        assert.equal(await p, false);
        assert.equal(ev.defaultPrevented, true);
        assert.equal(ev.stopped, true);
    });
    test('Tab is trapped: forward from the last button wraps to the first, Shift+Tab from the first to the last', () => {
        const doc = fakeDoc(); const { dlg } = open(doc);
        const bs = dlg.querySelectorAll('button'); const first = bs[0]; const last = bs[bs.length - 1];
        last.focus(); let ev = dlg.dispatch('keydown', { key: 'Tab', shiftKey: false });
        assert.equal(ev.defaultPrevented, true); assert.equal(doc.activeElement, first);
        first.focus(); ev = dlg.dispatch('keydown', { key: 'Tab', shiftKey: true });
        assert.equal(ev.defaultPrevented, true); assert.equal(doc.activeElement, last);
    });
    test('a click on the backdrop cancels; a second ask while open shares the one dialog', async () => {
        const doc = fakeDoc(); const ask = createConfirmDialog(doc);
        const a = ask('x'); const b = ask('y');
        assert.equal(doc.querySelectorAll('[role="alertdialog"]').length, 1);
        doc.querySelector('[role="alertdialog"]').parent.click();
        assert.equal(await a, false); assert.equal(await b, false);
    });
});

describe('the confirm stacked over a .modal', () => {
    // A stand-in for script.js wireModalAccessibility: a page-level keydown
    // listener that traps Tab into the open .modal and closes it on Escape.
    function stacked() {
        const doc = fakeDoc();
        const modal = doc.createElement('div'); modal.setAttribute('class', 'modal');
        const field = doc.createElement('input'); modal.appendChild(field);
        doc.body.appendChild(modal);
        field.focus();
        const log = { modalCloses: 0, trapped: 0 };
        doc.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') { log.trapped++; e.preventDefault(); field.focus(); }
            else if (e.key === 'Escape') log.modalCloses++;
        });
        const ask = createConfirmDialog(doc);
        return { doc, modal, field, log, ask };
    }
    test('Tab inside the confirm never reaches the page-level trap and focus stays in the confirm', () => {
        const { doc, field, log, ask } = stacked();
        ask('x');
        const dlg = doc.querySelector('[role="alertdialog"]');
        const bs = dlg.querySelectorAll('button');
        for (const [from, shift, to] of [[bs[1], false, bs[0]], [bs[0], true, bs[1]], [bs[0], false, bs[0]]]) {
            from.focus();
            const ev = dlg.dispatch('keydown', { key: 'Tab', shiftKey: shift });
            assert.equal(ev.stopped, true);
        }
        assert.equal(log.trapped, 0, 'the modal trap must not see the confirm Tab');
        assert.notEqual(doc.activeElement, field);
        assert.ok(dlg.contains(doc.activeElement), 'focus is still inside the confirm');
    });
    test('Escape closes only the confirm; Discard then closes the dialog behind exactly once', async () => {
        const { doc, log, ask } = stacked();
        let discarded = 0;
        const close = async () => { if (await ask('unsent')) discarded++; };
        let p = close();
        let dlg = doc.querySelector('[role="alertdialog"]');
        dlg.dispatch('keydown', { key: 'Tab' });
        dlg.dispatch('keydown', { key: 'Escape' });
        await p;
        assert.equal(doc.querySelector('[role="alertdialog"]'), null);
        assert.equal(log.modalCloses, 0, 'Escape in the confirm does not also close the modal');
        assert.equal(discarded, 0);
        p = close();
        dlg = doc.querySelector('[role="alertdialog"]');
        dlg.dispatch('keydown', { key: 'Tab' });
        dlg.querySelectorAll('button').find(b => b.attrs['data-confirm'] === 'confirm').click();
        await p;
        assert.equal(discarded, 1);
        assert.equal(log.modalCloses, 0);
    });
});

// A question before a transaction is signed (lib/sign-question.js) needs a few facts, a way to be closed with its page, and
// the focus back on a button that was drawn again. All of it is optional.
describe('what a question before signing adds', () => {
    const ps = (dlg) => dlg.querySelectorAll('p').map((p) => p.textContent);
    test('a string is one paragraph that describes the dialog, drawn as before', () => {
        const doc = fakeDoc(); const { dlg } = open(doc, 'One line');
        assert.deepEqual(dlg.children.map((c) => c.tag || c.tagName).map((x) => String(x).toLowerCase()), ['h2', 'p', 'div']);
        assert.equal(dlg.children[1].getAttribute('id'), dlg.getAttribute('aria-describedby'));
        assert.equal(dlg.children[1].getAttribute('class'), null);
    });
    test('a list is one line each, together the description, and never markup', () => {
        const doc = fakeDoc(); const { dlg } = open(doc, ['First.', '<b>Second</b>.', 'Third.']);
        assert.deepEqual(ps(dlg), ['First.', '<b>Second</b>.', 'Third.']);
        const described = dlg.querySelectorAll('div').filter((d) => d.getAttribute('id') === dlg.getAttribute('aria-describedby'));
        assert.equal(described.length, 1);
        assert.equal(described[0].querySelectorAll('p').length, 3);
    });
    test('close() from outside is a No: the dialog goes, the focus returns, and the next question works', async () => {
        const doc = fakeDoc(); const opener = doc.createElement('button'); doc.body.appendChild(opener); opener.focus();
        const ask = createConfirmDialog(doc);
        assert.equal(typeof ask.close, 'function', 'no way to close it from outside');
        ask.close();   // nothing is open
        const p = ask('x');
        ask.close();
        assert.equal(doc.querySelector('[role="alertdialog"]'), null);
        assert.equal(await p, false);
        assert.equal(doc.activeElement, opener);
        ask.close();
        const again = ask('y');
        btn(doc.querySelector('[role="alertdialog"]'), 'confirm').click();
        assert.equal(await again, true);
    });
    test('refocus() is asked only when the button that opened it is gone', async () => {
        for (const redrawn of [true, false]) {
            const doc = fakeDoc(); const opener = doc.createElement('button'), fresh = doc.createElement('button');
            doc.body.appendChild(opener); opener.focus();
            let asked = 0;
            const ask = createConfirmDialog(doc), p = ask('x', { refocus: () => { asked++; fresh.focus(); } });
            if (redrawn) { opener.remove(); doc.body.appendChild(fresh); }
            btn(doc.querySelector('[role="alertdialog"]'), 'cancel').click();
            assert.equal(await p, false);
            assert.deepEqual([asked, doc.activeElement === (redrawn ? fresh : opener)], [redrawn ? 1 : 0, true]);
        }
    });
    test('a refocus() that throws does not lose the answer', async () => {
        const doc = fakeDoc(); const opener = doc.createElement('button'); doc.body.appendChild(opener); opener.focus();
        const ask = createConfirmDialog(doc), p = ask('x', { refocus: () => { throw new Error('gone'); } });
        opener.remove();
        btn(doc.querySelector('[role="alertdialog"]'), 'confirm').click();
        assert.equal(await p, true);
    });
    test('singleClicks: the second click of a double click that opened it answers nothing', async () => {
        for (const singleClicks of [true, false]) {
            const doc = fakeDoc(); const ask = createConfirmDialog(doc, { singleClicks });
            let answer = 'open'; ask('x').then((a) => { answer = a; });
            const dlg = doc.querySelector('[role="alertdialog"]');
            btn(dlg, 'confirm').dispatch('click', { detail: 2 });
            await new Promise((r) => setImmediate(r));
            assert.equal(answer, singleClicks ? 'open' : true, 'the other users of the dialog are as they were');
            if (!singleClicks) continue;
            dlg.parent.dispatch('click', { detail: 2 }); await new Promise((r) => setImmediate(r));
            assert.equal(answer, 'open');
            btn(dlg, 'confirm').dispatch('click', { detail: 1 }); await new Promise((r) => setImmediate(r));
            assert.equal(answer, true);
        }
    });
    test('singleClicks: the second press of a double click takes no focus and selects nothing', () => {
        for (const singleClicks of [true, false]) {
            const doc = fakeDoc(); createConfirmDialog(doc, { singleClicks })('x');
            const dlg = doc.querySelector('[role="alertdialog"]'), press = (el, detail) => el.dispatch('mousedown', { detail }).defaultPrevented;
            assert.deepEqual([press(btn(dlg, 'confirm'), 2), press(dlg.parent, 2), press(btn(dlg, 'confirm'), 1), press(dlg.children[1], 1)], [singleClicks, singleClicks, false, false]);
        }
    });
    test('a click on its text keeps the keyboard in the dialog', () => {
        const doc = fakeDoc(); const { dlg } = open(doc);
        assert.equal(dlg.getAttribute('tabindex'), '-1');
    });
});
