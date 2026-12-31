// The words of Reset on /cookies (cto-team/design/2026-12-23-small-fixes-spec.md, part B): what the dialog says will go,
// and the caption above the button when multisigs are saved. n: how many multisigs this browser has saved. The backup
// (lib/multisig-backup.js) holds names, signers and thresholds, not the saved call data, so the dialog says so.
//
// The reset itself (the order, and the reload) is script.js wireCookiesResetButton.
// Tested in test/cookies-reset.test.js.

import { PAGER_KEY } from './item-pager.js';

// Which keys go: the pdex_ ones, and the list this tab opened an item from.
export const isResetKey = (key) => !!key && (key.startsWith('pdex_') || key === PAGER_KEY);

export const RESET_DIALOG = Object.freeze({ title: 'Reset saved data?', confirmLabel: 'Reset', cancelLabel: 'Cancel' });

const LOST = 'It cannot be undone. It also forgets transactions you sent in the last 30 minutes whose result is not known yet: look at your account before you send one again.';
const saved = (n) => `${n} saved multisig${n === 1 ? '' : 's'}`;

export function resetBody(n) {
    if (!n) return 'This removes your wallet connection, watchlist and settings from this browser. ' + LOST;
    const one = n === 1;
    return `This removes ${saved(n)} and ${one ? 'its' : 'their'} call data, your watchlist, wallet connection and settings from this browser. ${LOST} `
        + `Export your multisig${one ? '' : 's'} first: My Account, Multisig, Back up or restore wallets. The export does not include call data.`;
}

// Drawn again on every visit to the page: the count is of now.
export function paintResetNote(el, n) {
    if (!el) return;
    el.hidden = !n;
    el.innerHTML = n ? `You have ${saved(n)}. <a href="/wallet?tab=multisig" class="validate-text-btn" data-spa-link="true">Back ${n === 1 ? 'it' : 'them'} up first</a>` : '';
}
