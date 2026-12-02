import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { loadFixture, registryFromMetadata } from './helpers/extrinsic-builders.js';
import { mountScaleCallWorkspace } from '../lib/scale-call-view.js';
const fixture = loadFixture('metadata-mainnet-394.json');
const registry = registryFromMetadata(fixture.metadata);
function world(ready = true, writeText) {
    const win = new Window({ width: 375 }), root = win.document.createElement('div'); win.document.body.append(root);
    let ctx = ready ? { registry, metadata: registry.metadata, genesisHash: fixture.genesisHash, specVersion: 394, transactionVersion: 3 } : null;
    const copied = []; let tick, stopped = false;
    const ui = mountScaleCallWorkspace(root, { getContext: () => ctx, writeText: writeText || (async text => copied.push(text)),
        watch: fn => { tick = fn; return () => { stopped = true; }; } });
    const select = (attribute, value) => { const el = root.querySelector(`[${attribute}]`); assert.ok(el, attribute); el.value = value; el.dispatchEvent(new win.Event('change', { bubbles: true })); };
    const input = (path, value) => { const el = root.querySelector(`[data-scale-path="${path}"]`); assert.ok(el, path); el.value = value; el.dispatchEvent(new win.Event('input', { bubbles: true })); };
    const chooseRemark = () => { select('data-scale-pallet', 'System'); select('data-scale-method', 'remark'); input('args.remark', '0x1234'); };
    const encode = () => { const form = root.querySelector('form'); assert.ok(form, 'keyboard-submittable form'); form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); };
    return { root, win, ui, copied, select, input, chooseRemark, encode, tick: () => tick?.(), setContext: value => { ctx = value; }, context: () => ctx,
        stopped: () => stopped, close: async () => { ui.destroy(); await win.happyDOM.close(); } };
}
test('the runtime workspace encodes and copies call bytes without a wallet or submission API', async () => {
    const w = world(); try {
        w.chooseRemark(); w.encode();
        const out = w.root.querySelector('[data-scale-output]'); assert.ok(out);
        const c = registry.createType('Call', out.value);
        assert.equal(c.section, 'system'); assert.equal(c.method, 'remark'); assert.equal(c.args[0].toHex(), '0x1234');
        w.root.querySelector('[data-scale-copy]').click(); await Promise.resolve();
        assert.deepEqual(w.copied, [out.value]);
        assert.match(w.root.textContent, /394/);
    } finally { await w.close(); }
});
test('changing a call or a field clears the old encoded output and resets incompatible arguments', async () => {
    const w = world(); try {
        w.chooseRemark(); w.encode();
        w.input('args.remark', '0xab');
        assert.equal(w.root.querySelector('[data-scale-output]').value, '');
        assert.equal(w.root.querySelector('[data-scale-copy]').disabled, true);
        w.select('data-scale-method', 'remark_with_event');
        assert.equal(w.root.querySelector('[data-scale-path="args.remark"]').value, '');
    } finally { await w.close(); }
});
for (const change of ['specVersion','transactionVersion','genesisHash','metadata','registry','error']) test(change + ' changes discard drafts and prevent stale encoding/copy even before the watcher fires', async () => {
    const w = world(); try {
        w.chooseRemark(); w.encode();
        const ctx = { ...w.context(), [change]: change === 'error' ? 'The runtime changed. Reload.' : change === 'registry' ? registryFromMetadata(fixture.metadata) : change === 'metadata' ? {} : 'changed' };
        w.setContext(ctx);
        w.root.querySelector('[data-scale-copy]').click(); await Promise.resolve();
        assert.deepEqual(w.copied, []);
        assert.equal(w.root.querySelector('[data-scale-output]').value, '');
        assert.equal(w.root.querySelector('[data-scale-encode]').disabled, true);
        assert.equal(w.root.querySelector('[data-scale-path="args.remark"]'), null);
        assert.match(w.root.textContent, /changed|Reload|load/i);
    } finally { await w.close(); }
});
test('a connection that becomes ready loads initially; teardown cancels watching and handlers', async () => {
    const w = world(false); try {
        const encode = w.root.querySelector('[data-scale-encode]'); assert.ok(encode); assert.equal(encode.disabled, true);
        w.setContext({ registry, metadata: registry.metadata, genesisHash: fixture.genesisHash, specVersion: 394, transactionVersion: 3 }); w.tick();
        w.chooseRemark(); w.encode();
        assert.ok(w.root.querySelector('[data-scale-output]').value);
        w.ui.destroy(); assert.equal(w.stopped(), true);
        assert.equal(w.root.children.length, 0);
    } finally { await w.close(); }
});
test('errors identify required fields and clipboard failure has a recoverable visible message', async () => {
    const w = world(true, async () => { throw new Error('clipboard denied'); }); try {
        w.select('data-scale-pallet', 'Balances'); w.select('data-scale-method', 'transfer_keep_alive'); w.encode();
        assert.ok(w.root.querySelector('[aria-invalid="true"]'));
        assert.equal(w.root.querySelector('[data-scale-output]').value, '');
        w.chooseRemark(); w.encode(); w.root.querySelector('[data-scale-copy]').click(); await Promise.resolve(); await Promise.resolve();
        assert.match(w.root.querySelector('[data-scale-status]').textContent, /copy|select/i);
    } finally { await w.close(); }
});
