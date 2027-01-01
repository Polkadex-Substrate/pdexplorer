import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { BehaviorSubject, of } from 'rxjs';
import { submitReviewedCall } from '../lib/reviewed-call-submit.js';
import { chainFixture, reviewWorld, event, addr } from './helpers/call-review-world.js';
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain?.disconnect(); });
const flush = () => new Promise(resolve => setTimeout(resolve, 20));
async function track(kind, events) {
    const w = reviewWorld(chain), r = w.api.registry, models = [];
    w.state.proxies = [{ delegate: w.pair.address, proxyType: 'Any', delay: '0' }];
    const origin = kind === 'multisig' ? { kind, multisig: w.multisig } : kind === 'proxy' ? { kind, real: addr(5), type: 'Any' } : { kind };
    const stream = new BehaviorSubject(r.createType('ExtrinsicStatus', 'Ready'));
    w.api.rpc.author.submitAndWatchExtrinsic = ext => { w.submitted.push(ext.toHex()); return stream; };
    w.api.derive.tx.events = () => of({ block: { block: { extrinsics: [r.createType('Extrinsic', w.submitted[0])], header: w.header() } },
        events: events.map(e => ({ ...e, phase: { isApplyExtrinsic: true, asApplyExtrinsic: { eqn: n => n === 0 } } })) });
    const result = await submitReviewedCall({ getContext: w.context, callHex: w.callHex, origin, confirm: async () => true,
        signer: { signPayload: async p => ({ id: 0, signature: r.createType('ExtrinsicPayload', p, { version: p.version }).sign(w.pair).signature }) },
        onOutcome: m => models.push(m) });
    assert.equal(result.error, null); await flush();
    return { models, w, async status(name) { stream.next(r.createType('ExtrinsicStatus', { [name]: w.header().hash })); await flush(); },
        close() { w.api.query.system.account = undefined; w.drop(); stream.complete(); } };
}
test('the actual submission tracker reports finalized multisig approval without successful inner execution', async () => {
    const t = await track('multisig', [event('multisig', 'NewMultisig'), event('system', 'ExtrinsicSuccess')]);
    try {
        await t.status('InBlock'); await t.status('Finalized');
        const last = t.models.at(-1);
        assert.equal(last.stage, 'finalized'); assert.equal(last.execution.execution, 'approved');
        assert.equal(last.execution.finalized, true); assert.equal(last.execution.executed, false);
        assert.match(last.body, /not executed/);
    } finally { t.close(); }
});
test('proxy dispatch failure preserves inclusion and never claims nothing changed', async () => {
    const t = await track('proxy', [event('proxy','ProxyExecuted',[{ isErr: true, asErr: { isBadOrigin: true, type: 'BadOrigin' } }]),event('system','ExtrinsicSuccess')]);
    try {
        await t.status('InBlock');
        const last = t.models.at(-1); assert.equal(last.stage,'failed'); assert.equal(last.execution.included,true);
        assert.equal(last.execution.outer,'success'); assert.equal(last.execution.executed,false);
        assert.doesNotMatch(last.body + last.text, /nothing changed|nothing.*took effect/i);
    } finally { t.close(); }
});
test('missing scoped events stay unverified even at finality', async () => {
    const t = await track('direct', []);
    try {
        await t.status('Finalized'); const last = t.models.at(-1);
        assert.equal(last.execution.execution,'unverified'); assert.equal(last.tone,'neutral');
    } finally { t.close(); }
});
test('a call that ran and failed inside says the network fee the chain took', async () => {
    const t = await track('proxy', [event('proxy','ProxyExecuted',[{ isErr: true, asErr: { isBadOrigin: true, type: 'BadOrigin' } }]),event('transactionPayment','TransactionFeePaid',[addr(1),'15800000000','0']),event('system','ExtrinsicSuccess')]);
    try {
        await t.status('InBlock');
        const last = t.models.at(-1); assert.equal(last.stage,'failed');
        assert.equal(last.next,'This transaction cost a network fee of 0.0158 PDEX.');
    } finally { t.close(); }
});
