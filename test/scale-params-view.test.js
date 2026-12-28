import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { SCALE_LIMITS, scaleCalls, scaleDefault, encodeScaleCall } from '../lib/scale-params.js';
import { mountScaleFields } from '../lib/scale-params-view.js';
const registry = registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata);
function world(pallet, method) {
    const win = new Window({ width: 375 }); const root = win.document.createElement('div'); win.document.body.append(root);
    const c = scaleCalls(registry).find(c => c.pallet === pallet && c.method === method);
    const changes = [];
    const editor = mountScaleFields(root, { registry, fields: c.fields, onChange: v => changes.push(v) });
    const control = path => root.querySelector(`[data-scale-path="${path}"]`);
    const set = (path, value) => { const el = control(path); assert.ok(el, path); el.value = value; el.dispatchEvent(new win.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
    return { win, root, editor, changes, control, set, close: async () => { editor.destroy(); await win.happyDOM.close(); } };
}
test('native labels, explicit enum selection and decimal text controls preserve a large amount', async () => {
    const w = world('Balances', 'transfer_keep_alive');
    try {
        assert.ok(w.control('args.value'), 'amount input is rendered');
        assert.equal(w.control('args.value').type, 'text', 'no floating-point number input');
        assert.ok(w.win.document.querySelector(`label[for="${w.control('args.value').id}"]`));
        w.set('args.dest', 'Id'); w.set('args.dest.Id', '0x' + '11'.repeat(32)); w.set('args.value', '9007199254740993');
        assert.equal(w.editor.value().value, '9007199254740993');
        assert.equal(encodeScaleCall(registry, { pallet: 'Balances', method: 'transfer_keep_alive', args: w.editor.value() }).ok, true);
        assert.ok(w.changes.length >= 3);
    } finally { await w.close(); }
});
test('hex/text mode is explicit and switching mode clears ambiguous old bytes', async () => {
    const w = world('System', 'remark');
    try {
        w.set('args.remark', '0x41');
        w.set('args.remark.mode', 'text');
        assert.deepEqual(w.editor.value().remark, { mode: 'text', value: '' });
        w.set('args.remark', '0x41');
        assert.deepEqual(w.editor.value().remark, { mode: 'text', value: '0x41' });
    } finally { await w.close(); }
});
test('option fields are keyboard-reachable and Some(0) survives as an explicit value', async () => {
    const w = world('Treasury', 'spend');
    try {
        w.set('args.valid_from', 'Some');
        const child = w.control('args.valid_from.Some'); assert.ok(child);
        child.focus(); assert.equal(w.win.document.activeElement, child);
        w.set('args.valid_from.Some', '0');
        assert.deepEqual(w.editor.value().valid_from, { some: true, value: '0' });
        w.set('args.valid_from', 'None');
        assert.equal(w.control('args.valid_from.Some'), null);
        assert.deepEqual(w.editor.value().valid_from, { some: false });
    } finally { await w.close(); }
});
test('vectors add and remove nested calls with visible controls and correct field paths', async () => {
    const w = world('Utility', 'batch_all');
    try {
        const add = w.root.querySelector('[data-scale-add="args.calls"]'); assert.ok(add);
        add.click();
        w.set('args.calls[0].pallet', 'System'); w.set('args.calls[0].method', 'remark');
        w.set('args.calls[0].args.remark', '0x1234');
        const encoded = encodeScaleCall(registry, { pallet: 'Utility', method: 'batch_all', args: w.editor.value() });
        assert.equal(encoded.ok, true, JSON.stringify(encoded.errors));
        w.root.querySelector('[data-scale-remove="args.calls[0]"]').click();
        assert.deepEqual(w.editor.value().calls, []);
    } finally { await w.close(); }
});
test('field errors are visible, linked to controls, focusable and cleared after editing', async () => {
    const w = world('Balances', 'transfer_keep_alive');
    try {
        const el = w.control('args.value'); assert.ok(el);
        w.editor.showErrors([{ path: 'args.value', message: 'Enter a whole number.' }]);
        assert.equal(el.getAttribute('aria-invalid'), 'true');
        const error = w.win.document.getElementById(el.getAttribute('aria-describedby'));
        assert.equal(error.textContent, 'Enter a whole number.');
        assert.equal(error.hidden, false);
        assert.equal(w.win.document.activeElement, el);
        w.set('args.value', '1');
        assert.equal(el.hasAttribute('aria-invalid'), false);
        assert.equal(error.hidden, true);
    } finally { await w.close(); }
});
test('metadata text is rendered as text, all required fields remain in the DOM, and destroyed editors stop notifying', async () => {
    const w = world('Multisig', 'as_multi');
    try {
        for (const path of ['args.threshold','args.max_weight.ref_time','args.max_weight.proof_size']) assert.ok(w.control(path), path);
        const fields = [{ name: '<img src=x onerror=alert(1)>', type: 4 }];
        w.editor.destroy();
        const e = mountScaleFields(w.root, { registry, fields });
        assert.equal(w.root.querySelector('img'), null);
        assert.ok(w.root.textContent.includes('<img src=x onerror=alert(1)>'));
        e.destroy();
    } finally { await w.close(); }
});
test('repeated edits do not exhaust the budget of a small current form', async () => {
    const w = world('Treasury', 'spend');
    try {
        for (let i = 0; i < 600; i++) { w.set('args.valid_from', 'Some'); w.set('args.valid_from', 'None'); }
        w.set('args.valid_from', 'Some');
        assert.ok(w.control('args.valid_from.Some'), 'render budget counts live fields, not editing history');
    } finally { await w.close(); }
});
test('editor layout keeps controls shrinkable on phones and hides empty errors', async () => {
    const w = world('Multisig', 'as_multi');
    try {
        const style = w.win.document.createElement('style'); style.textContent = readFileSync(new URL('../styles.css', import.meta.url), 'utf8'); w.win.document.head.append(style);
        const group = w.root.querySelector('.scale-group'); assert.ok(group);
        assert.equal(Number.parseFloat(w.win.getComputedStyle(group).minWidth), 0);
        assert.equal(w.win.getComputedStyle(w.control('args.threshold')).boxSizing, 'border-box');
        const error = w.root.querySelector('.scale-error'); assert.equal(w.win.getComputedStyle(error).display, 'none');
    } finally { await w.close(); }
});
test('events from controls removed by a variant change cannot modify the replacement draft', async () => {
    const w = world('Balances', 'transfer_keep_alive');
    try {
        const old = w.control('args.dest.Id'); assert.ok(old);
        w.set('args.dest', 'Index');
        const changes = w.changes.length;
        old.value = '0x' + '11'.repeat(32);
        old.dispatchEvent(new w.win.Event('input', { bubbles: true }));
        assert.deepEqual(w.editor.value().dest, { variant: 'Index', value: '' });
        assert.equal(w.changes.length, changes);
    } finally { await w.close(); }
});

test('nested batch validation focuses the missing selector after a pallet is chosen', async () => {
    const w = world('Utility', 'batch_all');
    try {
        w.root.querySelector('[data-scale-add]').click();
        const validate = () => {
            const result = encodeScaleCall(registry, { pallet: 'Utility', method: 'batch_all', args: w.editor.value() });
            assert.equal(result.ok, false);
            w.editor.showErrors(result.errors);
        };
        validate();
        const pallet = w.control('args.calls[0].pallet'), method = w.control('args.calls[0].method');
        assert.ok(w.win.document.activeElement === pallet);
        w.set('args.calls[0].pallet', 'System');
        validate();
        assert.ok(w.win.document.activeElement === method, 'method should receive focus');
        assert.equal(pallet.hasAttribute('aria-invalid'), false);
        assert.equal(method.getAttribute('aria-invalid'), 'true');
        assert.equal(method.getAttribute('aria-required'), 'true');
        assert.ok(w.win.document.getElementById(method.getAttribute('aria-describedby')).textContent);
        w.set('args.calls[0].method', 'remark');
        assert.equal(method.hasAttribute('aria-invalid'), false);
    } finally { await w.close(); }
});

test('batch import errors identify only the affected input and clear on edit', async () => {
    const w = world('Utility', 'batch_all');
    try {
        const c = scaleCalls(registry).find(c => c.pallet === 'Utility' && c.method === 'batch_all');
        const root = w.win.document.createElement('div');
        w.root.append(root);
        const editor = mountScaleFields(root, { registry, fields: c.fields, importCall: () => { throw new Error('Invalid call bytes.'); } });
        root.querySelector('[data-scale-add]').click();
        const set = (key, value) => {
            const el = root.querySelector('[data-scale-path="args.calls[0].' + key + '"]');
            el.value = value; el.dispatchEvent(new w.win.Event('change', { bubbles: true }));
        };
        set('pallet', 'Utility'); set('method', 'batch');
        const inputs = [...root.querySelectorAll('[data-batch-input]')];
        assert.equal(inputs.length, 2);
        for (const input of inputs) {
            const details = input.closest('details');
            details.open = true;
            input.value = '0x01'; details.querySelector('button').click();
            assert.ok(w.win.document.activeElement === input);
            assert.equal(input.getAttribute('aria-invalid'), 'true');
            const error = w.win.document.getElementById(input.getAttribute('aria-describedby'));
            assert.ok(error === details.querySelector('[data-batch-error]'));
            assert.equal(error.textContent, 'Invalid call bytes.');
            input.value = '0x00'; input.dispatchEvent(new w.win.Event('input', { bubbles: true }));
            assert.equal(input.hasAttribute('aria-invalid'), false);
            assert.equal(error.textContent, '');
        }
        assert.equal(editor.value().calls[0].args.calls.length, 0);
        editor.destroy();
    } finally { await w.close(); }
});

test('phone batch editor fits actions and provides tall selectors', async () => {
    const w = world('Utility', 'batch_all');
    try {
        const style = w.win.document.createElement('style');
        style.textContent = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
        w.win.document.head.append(style);
        const add = w.root.querySelector('[data-scale-add]');
        add.click();
        assert.equal(w.win.getComputedStyle(add).width, '100%');
        assert.equal(w.win.getComputedStyle(w.control('args.calls[0].method')).minHeight, '44px');
    } finally { await w.close(); }
});

test('batch capacity warning clears after removal without marking the import invalid', async () => {
    const win = new Window(), root = win.document.body;
    const fields = scaleCalls(registry).find(c => c.pallet === 'Utility' && c.method === 'batch_all').fields;
    const value = { calls: Array(SCALE_LIMITS.items).fill(null) };
    const editor = mountScaleFields(root, { registry, fields, value, importCall: () => assert.fail('full batch') });
    try {
        const input = root.querySelector('[data-batch-input]'), error = root.querySelector('[data-batch-error]');
        input.value = '0x000004ab';
        root.querySelector('[data-batch-import]').click();
        assert.match(error.textContent, /Remove a call/);
        assert.equal(input.hasAttribute('aria-invalid'), false);
        root.querySelector('[data-scale-remove]').click();
        assert.equal(error.textContent, '');
        assert.equal(input.value, '0x000004ab');
    } finally { editor.destroy(); await win.happyDOM.close(); }
});

test('standalone vector actions identify Spanish without relabeling runtime data', async () => {
    const win = new Window(), root = win.document.body;
    root.lang = 'en';
    win.localStorage.setItem('pdex_display_v1', '{"language":"es"}');
    const fields = scaleCalls(registry).find(c => c.pallet === 'Utility' && c.method === 'batch_all').fields;
    const editor = mountScaleFields(root, { registry, fields });
    try {
        const add = root.querySelector('[data-scale-add]');
        assert.equal(add.textContent, 'Añadir elemento');
        assert.equal(add.closest('[lang]').lang, 'es');
        add.click();
        assert.equal(root.querySelector('[data-scale-remove]').closest('[lang]').lang, 'es');
        assert.equal(root.querySelector('select').closest('[lang]').lang, 'en');
    } finally { editor.destroy(); await win.happyDOM.close(); }
});
