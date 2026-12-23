import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadFixture,registryFromMetadata} from './helpers/extrinsic-builders.js';
import {scaleCalls} from '../lib/scale-params.js';
import {checkDispatch} from '../lib/runtime-dispatch.js';

const registry=registryFromMetadata(loadFixture('metadata-mainnet-394.json').metadata);
const call=registry.createType('Call',new Uint8Array([...scaleCalls(registry).find(c=>c.pallet==='System'&&c.method==='remark').index,4,1]));
function context({until=null,migration=false,paused=false}={}){
    return {safeMode:{enteredUntil:async()=>({isNone:until==null,unwrap:()=>until})},
        txPause:{pausedCalls:async()=>({isNone:!paused})},
        multiBlockMigrations:{cursor:async()=>({isNone:!migration})}};
}
test('migration or missing state prevents dispatch and active safe mode allows only whitelisted pallets',async()=>{
    assert.equal(call.section,'system');
    const run=(q,c=call)=>checkDispatch(registry,q,25,[c]);
    await assert.rejects(()=>run(context({migration:true})),/migration/i);
    await assert.rejects(()=>run({}),/verify|unavailable/i);
    await assert.rejects(()=>run(context({paused:true})),/paused/i);
    await run(context({until:25}));
    const batch=registry.createType('Call',new Uint8Array([...scaleCalls(registry).find(c=>c.pallet==='Utility'&&c.method==='batch').index,0]));
    await assert.rejects(()=>run(context({until:25}),batch),/safe mode/i);
    await run(context({until:24}),batch);
});
