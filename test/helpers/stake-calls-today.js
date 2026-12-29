// The plans and the call bytes of the stake flows that are not "stake again" (issue 338): first stake, add PDEX, replace
// validators, and the full and the partial unstake. test/snapshots/stake-calls-today.json holds them as they were before
// planStakeCalls knew rebondPlanck; the hex comes from the mainnet 394 metadata, not from the card.
import { encodeAddress } from '@polkadot/util-crypto';
import { planStakeCalls, planFullUnbond, buildStakeTx } from '../../lib/stake-plan.js';

const PDEX = 10n ** 12n;
const V = (n) => encodeAddress(new Uint8Array(32).fill(40 + n), 88);
export function stakeCallsToday(api) {
    const cases = {
        first: planStakeCalls({ hasBond: false, amountPlanck: 150n * PDEX, targets: [V(1), V(2)] }),
        add: planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, currentTargets: [V(1)], targets: [V(1)] }),
        replace: planStakeCalls({ hasBond: true, currentTargets: [V(1), V(2)], targets: [V(2), V(3)], validating: false }),
        addAndChoose: planStakeCalls({ hasBond: true, amountPlanck: 5n * PDEX, targets: [V(1)], validating: false }),
        fullUnstake: planFullUnbond(200n * PDEX),
        partialUnstake: { calls: [{ kind: 'unbond', args: { value: (3n * PDEX).toString() } }] }
    };
    return Object.fromEntries(Object.entries(cases).map(([k, plan]) => [k, { plan: JSON.parse(JSON.stringify(plan)), hex: buildStakeTx(api, plan).method.toHex() }]));
}
