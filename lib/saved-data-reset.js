// The words of Reset on /cookies (cto-team/design/2026-12-23-small-fixes-spec.md, part B): what the dialog says will go,
// and the caption above the button when multisigs are saved. n: how many multisigs this browser has saved. The backup
// (lib/multisig-backup.js) holds names, signers and thresholds, not the saved call data, so the dialog says so.
//
// Import-free. The reset itself (which keys go, and in which order) is script.js wireCookiesResetButton.
// Tested in test/cookies-reset.test.js.

export const RESET_DIALOG = Object.freeze({ title: 'Reset saved data?', confirmLabel: 'Reset', cancelLabel: 'Cancel' });

const saved = (n) => `${n} saved multisig${n === 1 ? '' : 's'}`;

export function resetBody(n) {
    if (!n) return 'This removes your wallet connection, watchlist and settings from this browser. It cannot be undone.';
    const one = n === 1;
    return `This removes ${saved(n)} and ${one ? 'its' : 'their'} call data, your watchlist, wallet connection and settings from this browser. It cannot be undone. `
        + `Export your multisig${one ? '' : 's'} first: My Account, Multisig, Back up or restore wallets. The export does not include call data.`;
}

// Drawn again on every visit to the page: the count is of now.
export function paintResetNote(el, n) {
    if (!el) return;
    el.hidden = !n;
    el.innerHTML = n ? `You have ${saved(n)}. <a href="/wallet?tab=multisig" class="validate-text-btn" data-spa-link="true">Back ${n === 1 ? 'it' : 'them'} up first</a>` : '';
}
