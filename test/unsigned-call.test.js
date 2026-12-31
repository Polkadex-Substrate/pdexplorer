import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chainFixture, reviewWorld, event } from './helpers/call-review-world.js';
import { submitUnsignedCall } from '../lib/unsigned-call.js';
let chain;
before(async () => { chain = await chainFixture(); });
after(async () => { await chain.disconnect(); });

function setup() {
    const w = reviewWorld(chain);
    const hex = w.api.tx.system.remark('0x1234').method.toHex();
    const state = { valid: true, sent: [], checks: [], releases: 0, shown: [], reviews: [] };
    w.api.at = async hash => ({ query:w.api.query, runtimeVersion: w.api.runtimeVersion, call: { taggedTransactionQueue: {
        validateTransaction: async (source, bytes, at) => {
            state.checks.push({source, bytes, hash, at});
            return { isOk: state.valid };
        }
    } } });
    const tx = w.api.tx;
    w.api.tx = call => {
        const value = tx(call);
        value.send = async callback => {
            state.sent.push(value.toHex());
            state.callback = callback;
            return () => state.releases++;
        };
        return value;
    };
    const args = { getContext: () => ({...w.context(), address:null}), callHex:hex,
        confirm: async model => { state.reviews.push(model); return true; }, show: model => state.shown.push(model) };
    return {w, state, args};
}
test('unsigned validates exact bytes at the current head twice and tracks actual finality', async () => {
    const {w, state, args} = setup();
    const refs=[];
    const result = await submitUnsignedCall({...args,onReference:value=>refs.push(value)});
    assert.equal(refs.length,1);
    assert.match(refs[0].txHash,/^0x[0-9a-f]{64}$/);
    assert.equal(refs[0].block,256);
    assert.equal(state.checks.length, 2);
    assert.equal(state.reviews.length, 1);
    assert.equal(state.reviews[0].callHex, args.callHex);
    assert.equal(state.sent.length, 1);
    for (const c of state.checks) {
        assert.equal(c.source, 'External');
        assert.equal(c.bytes, state.sent[0]);
        assert.equal(c.hash.toString(), w.header().hash.toString());
        assert.equal(c.at.toString(), c.hash.toString());
    }
    state.callback({status:{type:'InBlock'}, events:[]});
    assert.equal(state.shown.at(-1).execution.execution, 'unverified');
    state.callback({status:{type:'Finalized'}, events:[event('system','ExtrinsicSuccess')]});
    assert.equal(state.shown.at(-1).execution.executed, true);
    assert.equal(state.shown.at(-1).execution.finalized, true);
    assert.equal(state.releases, 1);
    result.destroy();
    assert.equal(state.releases, 1);
});
for (const cause of ['invalid','missing','cancel','expired','revision','disconnected','wrong network','trailing bytes','head upgraded']) {
    test('no unsigned broadcast on ' + cause, async () => {
        const {w, state, args} = setup();
        if (cause === 'invalid') state.valid = false;
        if (cause === 'missing') w.api.at = undefined;
        if (cause === 'wrong network') w.api.genesisHash = '0x'+'11'.repeat(32);
        if (cause === 'trailing bytes') args.callHex += '00';
        args.confirm = async () => {
            if (cause === 'head upgraded') {
                const at = w.api.at;
                w.api.at = async hash => ({ ...await at(hash), runtimeVersion: {specVersion:395,transactionVersion:3} });
            }
            if (cause === 'expired') state.valid = false;
            if (cause === 'revision') w.state.revision++;
            if (cause === 'disconnected') w.drop();
            return cause !== 'cancel';
        };
        await assert.rejects(submitUnsignedCall(args));
        assert.equal(state.sent.length, 0);
        assert.equal(w.listenerCount(), 0);
    });
}
test('unsigned dispatch failure is visible, including a synchronous subscription callback', async () => {
    const {w, state, args} = setup();
    const build = w.api.tx;
    w.api.tx = call => { const tx = build(call); const send = tx.send;
        tx.send = async cb => { const off = await send(cb); cb({status:{type:'Finalized'},dispatchError:'BadOrigin'}); return off; };
        return tx;
    };
    await submitUnsignedCall(args);
    assert.equal(state.shown.at(-1)?.stage, 'failed');
    assert.equal(state.shown.at(-1).execution.execution, 'failed');
    assert.equal(state.releases, 1);
});

for (const phase of ['validation', 'broadcast']) test('deadline settles a stalled ' + phase, async () => {
    const {w, state, args} = setup();
    let resume;
    const stall = new Promise(resolve => { resume = resolve; });
    if (phase === 'validation') w.api.at = () => stall;
    else {
        const build = w.api.tx;
        w.api.tx = call => { const value = build(call); value.send = () => stall; return value; };
    }
    let timer;
    try {
        await assert.rejects(Promise.race([
            submitUnsignedCall({ ...args, timeoutMs: 45 }),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('hung')), 500); })
        ]), phase === 'validation' ? /timed out/i : /uncertain/i);
    } finally {
        clearTimeout(timer);
        resume(() => state.releases++);
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.releases, phase === 'broadcast' ? 1 : 0);
    assert.equal(w.listenerCount(), 0);
});
test('unsigned validation cannot bypass an active migration',async()=>{
    const {w,state,args}=setup(),at=w.api.at;
    w.api.at=async hash=>({...await at(hash),query:{
        safeMode:{enteredUntil:async()=>({isNone:true})},multiBlockMigrations:{cursor:async()=>({isNone:false})},
        txPause:{pausedCalls:async()=>({isNone:true})}
    }});
    await assert.rejects(async()=>{const run=await submitUnsignedCall(args);run.destroy();},/migration/i);
    assert.equal(state.sent.length,0);assert.equal(state.reviews.length,0);
});
for (const [type, open] of [['Dropped', true], ['Invalid', true], ['Usurped', false]]) test(`unsigned ${type}: ${open ? 'one node gave it up, so it is not confirmed and not failed' : 'stays failed'}, and the watch ends`, async () => {
    const {state, args} = setup();
    await submitUnsignedCall(args);
    state.callback({status:{type}, events:[]});
    const {stage, body} = state.shown.at(-1);
    assert.deepEqual([stage, body], open ? ['waiting', 'Not confirmed. One node gave it up, another may still hold it. Check before you send it again.'] : ['failed', 'Unsigned transaction failed.']);
    assert.equal(state.releases, 1);
    const n = state.shown.length;
    state.callback({status:{type:'Finalized'}, events:[]});
    assert.equal(state.shown.length, n);
});
test('unsigned: a dispatch error stays failed, also with a status that is open', async () => {
    const {state, args} = setup();
    await submitUnsignedCall(args);
    state.callback({status:{type:'Dropped'}, events:[], dispatchError:{isModule:false}});
    assert.equal(state.shown.at(-1).stage, 'failed');
});
