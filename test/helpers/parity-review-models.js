import { chainFixture, reviewWorld, addr } from './call-review-world.js';
import { submitReviewedCall } from '../../lib/reviewed-call-submit.js';

// Real mainnet codecs and reviewed payloads; in-memory chain I/O only. Capture
// at the review boundary, declining before any signature or submission.
export async function parityReviewModels() {
    const chain = await chainFixture(), reviews = {};
    try {
        for (const kind of ['direct', 'proxy', 'multisig']) {
            const w = reviewWorld(chain); let requested = 0;
            try {
                w.state.proxies = [{ delegate: w.pair.address, proxyType: 'Any', delay: '0' }];
                const origin = kind === 'proxy' ? { kind, real: addr(5), type: 'Any' } : kind === 'multisig' ? { kind, multisig: w.multisig } : { kind };
                await submitReviewedCall({ getContext: w.context, callHex: w.callHex, origin,
                    confirm: async model => { reviews[kind] = JSON.parse(JSON.stringify(model)); return false; },
                    signer: { signPayload: async () => { requested++; throw new Error('Browser fixtures must never request a signature'); } } });
                if (!reviews[kind] || requested || w.submitted.length) throw new Error(`Could not capture an unsigned ${kind} review`);
            } finally { w.api.query.system.account = undefined; w.drop(); }
        }
        return reviews;
    } finally { await chain.disconnect(); }
}
