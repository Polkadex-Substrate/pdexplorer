// /stake with no wallet: what staking is, above the connect chooser (design 2026-12-24, WP1c).
//
// Three lines are drawn at once and always stay: the title (SC-150s), the risk (SC-15) and, last, the way in (SC-120). The
// past return, the smallest stake and the unstaking time appear in their place when they are read. A fact that cannot be
// read is left out, with no error text, and nothing here is a default: it is money a visitor decides on.
//
//   past return      the figure the Stake card shows for a first stake on the same list: the same pick, estimate and rounding
//   smallest stake   the larger of the two bonds, as server.js getMinNominatorBondCached has it for the card's limit. Unlike
//                    the server, one unread bond means no line, so this never names less than the card asks for
//   unstaking time   bondingDuration eras, from the live constants

import { STAKE_COPY, stakeCopy, returnFigure, planckToPdexGrouped } from './stake-plan.js';
import { pickValidators, returnEstimate, pickMeta, PICK_WINDOW } from './stake-pick.js';
import { readConst, eraDurationMs } from './stake-choice-sync.js';
import { icon, panelHtml, linePanelHtml } from './ui-parts.js';

// The past return of the automatic choice, { id, text } of SC-21 or SC-21b, or null. list: { validators, meta } from loadPickerData.
export function firstStakeReturn(list, { quota, same } = {}) {
    if (!list || !list.meta || list.meta.full !== true) return null;
    const { picks } = pickValidators(list.validators, pickMeta(list.meta), { quota, same });
    const est = returnEstimate(picks.map(p => p.address), new Map(list.validators.map(v => [String(v.address), v])), PICK_WINDOW, same);
    return est.none ? null : returnFigure(est);
}

// In planck, or null when either bond is unread or both are 0.
export async function readSmallestStake(api) {
    try {
        const read = async (name) => {   // async: a runtime without the entry fails here too, with the other read still handled
            const x = String(await api.query.staking[name]());
            if (!/^\d+$/.test(x)) throw new Error('not an amount');
            return BigInt(x);
        };
        const [a, b] = await Promise.all([read('minNominatorBond'), read('minValidatorBond')]);
        const min = a > b ? a : b;
        return min > 0n ? min : null;
    } catch (e) { return null; }
}

// 0 when any of the four constants is unread.
export const unstakingMs = (api) => eraDurationMs(api) * readConst(api, 'staking', 'bondingDuration', 0);

const sc = (id, text, esc, tag = 'span', cls = '') => `<${tag}${cls ? ` class="${cls}"` : ''} data-sc="${id}">${esc(text)}</${tag}>`;
const factHtml = (iconName, id, text, esc) => `<p class="stake-fact">${icon(iconName)}${sc(id, text, esc)}</p>`;
const returnHtml = (value, esc) => `<div class="stake-return-head">${sc('SC-20', STAKE_COPY['SC-20'], esc, 'span', 'stake-return-label')}${sc(value.id, value.text, esc, 'strong', 'stake-return-value')}</div>`
    + sc('SC-22b', STAKE_COPY['SC-22b'], esc, 'p', 'stake-return-basis');
const place = (fact) => `<div data-fact="${fact}" hidden></div>`;

export function stakeIntroHtml(esc) {
    return panelHtml('is-info stake-start', 'bx-info-circle', sc('SC-150s', STAKE_COPY['SC-150s'], esc, 'p', 'ui-panel-title') + place('return') + place('min') + place('time')
        + linePanelHtml('is-warn', 'bx-error', sc('SC-15', STAKE_COPY['SC-15'], esc)) + sc('SC-120', STAKE_COPY['SC-120'], esc, 'p'), { attrs: ' id="stake-intent-note"' });
}

// Draws the block first in root and fills it. Returns stop(): the page was left.
//   load   () => the validator list      quota  () => the nominations quota, asked once the list is there
//   api    () => the node, or null       watch  (fn) => unwatch; fn runs when the node connects, drops or comes back
//   same, duration, esc                  as the Stake card has them
export function mountStakeIntro(root, { load, quota, api, watch, same, duration, esc }) {
    root.insertAdjacentHTML('afterbegin', stakeIntroHtml(esc));
    const block = root.firstElementChild;
    let stopped = false;
    // A late answer draws into this visit's own block, and only while it is on the page.
    const live = () => !stopped && root.contains(block);
    const slot = (fact) => block.querySelector(`[data-fact="${fact}"]`);
    const show = (fact, html) => {
        const el = slot(fact);
        if (!live() || !el.hidden) return;
        el.innerHTML = html;
        el.hidden = false;
    };
    const readList = async () => {
        try {
            const list = await load();
            const value = live() && firstStakeReturn(list, { quota: quota(), same });
            if (value) show('return', returnHtml(value, esc));
        } catch (e) { /* no list: no return line */ }
    };
    // Again whenever the node changes state, for what is still missing: a read can be lost with its connection.
    const readNode = async () => {
        const node = live() ? api() : null;
        if (!node) return;
        const ms = unstakingMs(node);
        if (ms > 0) show('time', factHtml('bx-time-five', 'SC-82', stakeCopy('SC-82', { unbonding: duration(ms) }), esc));
        const min = slot('min').hidden ? await readSmallestStake(node) : null;
        if (min != null) show('min', factHtml('bx-coin', 'SC-123', stakeCopy('SC-123', { min: planckToPdexGrouped(min) }), esc));
    };
    const unwatch = watch(readNode);
    readList();
    readNode();
    return () => { stopped = true; unwatch(); };
}
