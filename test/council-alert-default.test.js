import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { applyCouncilMotionDefault, readCouncilAlertMembers } from '../lib/council-alert-default.js';
import { bodyOf } from './helpers/source.js';
const SERVER = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const SCRIPT = readFileSync(new URL('../script.js', import.meta.url), 'utf8');
function world() {
    const win = new Window();
    win.document.body.innerHTML = '<form><input type="checkbox" data-pref-path="governance.councilMotion"></form>';
    const form = win.document.querySelector('form'), checkbox = form.querySelector('input');
    let ctx = { address: 'member', revision: 1, api: {} };
    return { win, form, checkbox, context: () => ctx, change: patch => { ctx = { ...ctx, ...patch }; },
        apply: readMembers => applyCouncilMotionDefault(form, { getContext: () => ctx, readMembers, isSame: (a, b) => a === b }),
        close: () => win.happyDOM.close() };
}
async function recipients(prefs) {
    const sent = [], ctx = vm.createContext({
        dispatchWatermarked: async config => {
            if (config.prefMatches(prefs)) await config.makeEmail({ motionIndex: 2 }, { email: 'member@example.invalid' });
        },
        db: { getCouncilMotions: () => [] }, unsubscribeUrlFor: () => 'https://example.invalid/unsubscribe',
        emailSiteOrigin: () => 'https://example.invalid',
        emailLayout: model => { sent.push(model.title); return {}; }
    });
    vm.runInContext('async ' + bodyOf(SERVER, 'dispatchNewCouncilMotions'), ctx);
    await ctx.dispatchNewCouncilMotions();
    return sent;
}
for (const member of [true, false]) test(`member=${member}: form default reaches the existing motion notification filter`, async () => {
    const w = world(); try {
        await w.apply(async () => member ? ['member'] : ['someone-else']);
        assert.equal(w.checkbox.checked, member);
        const sent = await recipients({ governance: { councilMotion: w.checkbox.checked } });
        assert.equal(sent.length, member ? 1 : 0);
    } finally { await w.close(); }
});
test('members can opt out before subscribing', async () => {
    const w = world(); try {
        await w.apply(async () => ['member']);
        assert.equal(w.checkbox.checked, true);
        w.checkbox.checked = false;
        assert.deepEqual(await recipients({ governance: { councilMotion: w.checkbox.checked } }), []);
    } finally { await w.close(); }
});
for (const change of ['choice', 'submit', 'address', 'revision', 'api', 'removed']) test(`a late membership result does not overwrite ${change}`, async () => {
    const w = world(); try {
        let resolve; const pending = w.apply(() => new Promise(r => { resolve = r; }));
        if (change === 'choice') w.checkbox.dispatchEvent(new w.win.Event('change'));
        if (change === 'submit') w.form.dispatchEvent(new w.win.Event('submit', { cancelable: true }));
        if (change === 'address') w.change({ address: 'someone-else' });
        if (change === 'revision') w.change({ revision: 3 });
        if (change === 'api') w.change({ api: {} });
        if (change === 'removed') w.form.remove();
        if (resolve) resolve(['member']);
        await pending;
        assert.equal(w.checkbox.checked, false);
    } finally { await w.close(); }
});
test('no wallet or failed membership read leaves the default off', async () => {
    const w = world(); try {
        await w.apply(async () => { throw new Error('offline'); });
        assert.equal(w.checkbox.checked, false);
        w.change({ address: null });
        let reads = 0; await w.apply(async () => { reads++; return ['member']; });
        assert.equal(reads, 0); assert.equal(w.checkbox.checked, false);
    } finally { await w.close(); }
});
for (const pallet of ['council', 'councilCollective', 'generalCouncil']) test(`membership comes from the live ${pallet} query`, async () => {
    let reads = 0;
    const api = { query: { [pallet]: { members: async () => { reads++; return [{ toString: () => 'member' }]; } } } };
    assert.deepEqual(await readCouncilAlertMembers({ api }), ['member']);
    assert.equal(reads, 1);
});
test('opening the real subscription modal requests a default for its current wallet session', async () => {
    const win = new Window(); try {
        win.document.body.innerHTML = '<div id="email-subscribe-modal"><div id="email-subscribe-content"></div></div>';
        let calls = 0;
        const api = {}, ctx = vm.createContext({ document: win.document, setTimeout: () => {},
            renderEmailSubscribeForm: () => '<form id="email-subscribe-form"></form>', wireEmailSubscribeForm: () => {},
            getStoredWallet: () => 'member', walletSession: { revision: () => 4 }, globalApi: api,
            isSameAddress: (a,b) => a === b, readCouncilAlertMembers,
            applyCouncilMotionDefault: async (form, options) => {
                calls++; assert.equal(form.id, 'email-subscribe-form');
                assert.equal(options.getContext().address, 'member'); assert.equal(options.getContext().revision, 4);
                assert.equal(options.getContext().api, api); assert.equal(options.readMembers, readCouncilAlertMembers);
            }
        });
        vm.runInContext(bodyOf(SCRIPT, 'openEmailSubscribeModal'), ctx);
        ctx.openEmailSubscribeModal('council'); assert.equal(calls, 1);
    } finally { await win.happyDOM.close(); }
});
