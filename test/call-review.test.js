import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareCallReview, reviewedCallOutcome } from '../lib/call-review.js';
import { chainFixture, reviewWorld, event, addr } from './helpers/call-review-world.js';
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain?.disconnect(); });
const prepare = (w, origin = { kind: 'direct' }, callHex = w.callHex) => prepareCallReview({ api: w.api, signer: w.pair.address, origin, callHex });
test('direct review retains exact nested bytes, account, integer strings and explicit deposit knowledge', async () => {
    const w = reviewWorld(chain), call = w.api.tx.utility.batchAll([w.api.tx(w.callHex), w.api.tx.system.remark('0x1234')]);
    const r = await prepare(w, undefined, call.method.toHex());
    assert.ok(r, 'review is built from the selected registry');
    assert.equal(r.model.callHex, call.method.toHex());
    assert.equal(r.model.outerHex, call.method.toHex());
    assert.equal(r.model.signer, w.pair.address); assert.equal(r.model.executionAccount, w.pair.address);
    assert.equal(r.model.fee, '123'); assert.equal(r.model.deposit, '0');
    assert.match(JSON.stringify(r.model.call), /9007199254740993/);
    assert.ok(r.model.depositNote, 'arbitrary runtime deposits must not be silently presented as zero');
    assert.equal(Object.isFrozen(r.model), true);
});
test('proxy review checks the live delegate and filter and builds a forced-type wrapper', async () => {
    const w = reviewWorld(chain); w.state.proxies = [{ delegate: w.pair.address, proxyType: 'Any', delay: '0' }];
    const r = await prepare(w, { kind: 'proxy', real: addr(5), type: 'Any' });
    assert.ok(r); assert.equal(r.model.executionAccount, addr(5));
    assert.equal(r.tx.method.section, 'proxy'); assert.equal(r.tx.method.args[1].unwrap().toString(), 'Any');
    assert.equal(r.tx.method.args[2].toHex(), w.callHex);
    w.state.proxies = []; await assert.rejects(() => r.revalidate(), /proxy|delegat/i);
});
test('unverified, delayed or filtered proxy authority is refused before review/signing', async () => {
    for (const [type, delay] of [['Staking', '0'], ['Any', '1'], ['Unknown', '0']]) {
        const w = reviewWorld(chain); w.state.proxies = [{ delegate: w.pair.address, proxyType: type, delay }];
        await assert.rejects(() => prepare(w, { kind: 'proxy', real: addr(5), type }), /proxy|filter|delay|type/i);
    }
});
test('multisig review reuses live preparation and distinguishes approval, execution and deposit', async () => {
    const w = reviewWorld(chain);
    const first = await prepare(w, { kind: 'multisig', multisig: w.multisig, mode: 'initiate' });
    assert.ok(first); assert.equal(first.model.intent, 'approve'); assert.ok(BigInt(first.model.deposit) > 0n);
    assert.equal(first.model.executionAccount, w.multisig.address);
    w.state.pending = { approvals: [addr(2)], depositor: addr(2), when: { height: '25', index: '0' }, deposit: '14' };
    await assert.rejects(() => first.revalidate(), /pending|changed/i);
    const last = await prepare(w, { kind: 'multisig', multisig: w.multisig, mode: 'approve' });
    assert.equal(last.model.intent, 'execute'); assert.equal(last.model.deposit, '0');
    assert.equal(last.tx.method.args[3].toHex(), w.callHex);
});
test('unknown origins, privileged nested calls, hash-only and raw authority wrappers fail closed', async () => {
    const w = reviewWorld(chain);
    await assert.rejects(() => prepare(w, { kind: 'sudo' }), /origin/i);
    const root = w.api.tx.system.setCode('0x1234');
    await assert.rejects(() => prepare(w, undefined, w.api.tx.utility.batchAll([root]).method.toHex()), /origin|privileged/i);
    const proxy = w.api.tx.proxy.proxy(addr(5), 'Any', w.api.tx(w.callHex));
    await assert.rejects(() => prepare(w, undefined, proxy.method.toHex()), /origin|wrapper/i);
    await assert.rejects(() => prepare(w, undefined, w.callHex + '00'), /canonical|trailing/i);
});
test('review rejects missing fee estimates and notices a changed call/runtime/fee', async () => {
    const w = reviewWorld(chain), r = await prepare(w);
    assert.ok(r); w.state.fee = '124'; await assert.rejects(() => r.revalidate(), /changed|fee/i);
    w.state.fee = undefined; await assert.rejects(() => prepare(w), /fee/i);
});
test('outer inclusion without dispatch evidence is unverified, including timeout states', () => {
    for (const stage of ['inBlock','finalized','waiting','unconfirmed']) {
        const got = reviewedCallOutcome({ kind: 'direct', batches: 0 }, stage, []);
        assert.equal(got?.execution, 'unverified'); assert.equal(got?.executed, false);
    }
});
test('proxy and batch success require their inner evidence; inner errors preserve outer inclusion', () => {
    const success = event('system', 'ExtrinsicSuccess');
    assert.equal(reviewedCallOutcome({ kind: 'proxy', batches: 0 }, 'finalized', [success])?.execution, 'unverified');
    assert.equal(reviewedCallOutcome({ kind: 'direct', batches: 1 }, 'finalized', [success])?.execution, 'unverified');
    const failed = reviewedCallOutcome({ kind: 'proxy', batches: 0 }, 'inBlock', [event('proxy','ProxyExecuted',[{ isErr:true, asErr: { isBadOrigin: true, type:'BadOrigin' } }]),success]);
    assert.equal(failed?.included, true); assert.equal(failed?.execution, 'failed');
    const ok = reviewedCallOutcome({ kind: 'direct', batches: 1 }, 'finalized', [event('utility','BatchCompleted'),success]);
    assert.equal(ok?.executed, true); assert.equal(ok?.finalized, true);
});
test('multisig approvals never imply execution and malformed execution results stay unverified', () => {
    const success = event('system','ExtrinsicSuccess');
    const model = { kind:'multisig', threshold:2, batches:0 };
    assert.equal(reviewedCallOutcome(model,'finalized',[event('multisig','MultisigApproval'),success])?.execution,'approved');
    assert.equal(reviewedCallOutcome(model,'finalized',[event('multisig','MultisigExecuted',[]),success])?.execution,'unverified');
    assert.equal(reviewedCallOutcome(model,'finalized',[event('multisig','MultisigExecuted',[{isErr:false}]),success])?.execution,'executed');
});

test('preparing and revalidating reviews does not retain chain event listeners', async () => {
    const w = reviewWorld(chain), count = w.listenerCount();
    for (let i = 0; i < 3; i++) { const r = await prepare(w); await r.revalidate(); }
    assert.equal(w.listenerCount(), count);
});

test('governance proposal and close execution require their dedicated origin/preimage review', async () => {
    const w = reviewWorld(chain); w.api.query.council.members = async () => [w.pair.address];
    const inner = w.api.tx.system.setCode('0x1234');
    const call = w.api.tx.council.propose(2, inner, inner.method.encodedLength);
    await assert.rejects(() => prepare(w, undefined, call.method.toHex()), /governance|origin|dedicated/i);
});

test('a review refuses decoded argument lists that would be truncated', async () => {
    const w = reviewWorld(chain), call = w.api.tx.staking.nominate(Array.from({ length: 129 }, () => addr(5)));
    await assert.rejects(() => prepare(w, undefined, call.method.toHex()), /review.*limit|too.*review/i);
});
