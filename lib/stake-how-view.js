// "How it works" in the simple view of the Stake PDEX card: one closed disclosure with the explanations, so the card
// itself shows only what a person needs before signing. The words are STAKE_COPY's; nothing here is part of the plan.
import { stakeCopy as t } from './stake-plan.js';

// How many eras after an offence the network applies the penalty (staking.slashDeferDuration), from the connected
// runtime; null when it cannot be read or is not a positive number. Never a number written here.
export function slashDeferEras(getApi) {
    try {
        const value = getApi().consts.staking.slashDeferDuration;
        const n = value == null ? NaN : Number(value.toString());
        return Number.isSafeInteger(n) && n > 0 ? n : null;
    } catch (e) { return null; }
}

// The lines, in the order they are read: [{ id, text, extra }]. staked: the account has a stake (the waiting time and
// the optional amount are said here then, not on the card). stakes, reward, era: lines the card built, or null.
// ret: { basis, pdex } when there is a past return. rule: the validators were chosen by the rule.
export function stakeHowModel({ staked, stakes, eraText, waiting, reward, ret, era, rule, reserve, defer }) {
    const line = (id, params) => ({ id, text: t(id, params) });
    return [
        stakes,
        eraText && line('SC-12', { era: eraText }),
        staked && waiting,
        reward,
        ret && { id: 'SC-22', text: ret.basis },
        ret && ret.pdex && { id: 'SC-23', text: ret.pdex },
        ret && line('SC-25'),
        line('SC-31'),
        era && { id: 'SC-36', text: era },
        rule && line('SC-32'),
        staked && line('SC-04b'),
        line('SC-05', { reserve }),
        defer && { ...line('SC-16', { defer }), extra: line('SC-16b') },
        !defer && line('SC-16b')
    ].filter(Boolean);
}

export function stakeHowHtml(lines, esc, open = false) {
    if (!lines) return '';
    const span = (l) => `<span data-sc="${l.id}">${esc(l.text)}</span>`;
    return `<details class="validate-disclosure stake-how"${open ? ' open' : ''}><summary data-sc="SC-17">${esc(t('SC-17'))}</summary>`
        + `<ul class="stake-how-list">${lines.map(l => `<li>${span(l)}${l.extra ? ` ${span(l.extra)}` : ''}</li>`).join('')}</ul></details>`;
}
