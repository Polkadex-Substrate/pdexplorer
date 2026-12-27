// The balance rows of the table at the top of /account/<address> (total, reserved, frozen, free): drawn with the page from
// /api/account, then kept equal to the Balance breakdown under it (lib/balance-locks-view.js opts.onModel), so an action,
// a replaced block and a late answer are ordered once, by the panel. Tested in test/account-table-figures.test.js.

// An amount as the table prints it. Up to 2^53 planck through the server's numbers (server.js formatPDEX) and toFixed(4), so a
// last decimal never moves when the balance did not; above that in whole planck, rounded to the nearest. null: not an amount.
function tableAmount(v) {
    if (typeof v !== 'string' || !/^\d+$/.test(v)) return null;
    const n = BigInt(v), one = 10n ** 12n;
    if (n <= BigInt(Number.MAX_SAFE_INTEGER)) return (Number(n / one) + Number(n % one) / 1e12).toFixed(4);
    const units = (n + 50000000n) / 100000000n;
    return `${units / 10000n}.${String(units % 10000n).padStart(4, '0')}`;
}

// onModel for the table in root. Its cells ([data-account-figure]) are taken now, so nothing is ever written into a later page.
export function balanceTable(root) {
    const cells = Array.from(root.querySelectorAll('[data-account-figure]'), (el) => ({ el, key: el.getAttribute('data-account-figure'), own: el.textContent }));
    return (model) => {
        for (const { el, key, own } of cells) {
            const text = model ? tableAmount(model.balance && model.balance[key]) : own;
            if (text != null && text !== el.textContent) el.textContent = text;
        }
    };
}
