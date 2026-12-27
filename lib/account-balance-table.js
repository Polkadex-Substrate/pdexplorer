// The balance rows of the table at the top of /account/<address> (total, reserved, frozen, free): drawn with the page from
// /api/account, then kept equal to the Balance breakdown under it (lib/balance-locks-view.js opts.onModel), so an action,
// a replaced block and a late answer are ordered once, by the panel. Tested in test/account-table-figures.test.js.

// An amount as the table prints it: the server's numbers (server.js formatPDEX) and toFixed(4), so a last decimal never
// moves when the balance did not. From 10^9 PDEX a double has too few digits: whole planck, rounded to the nearest.
const planck = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : null);
const ONE = 10n ** 12n, EXACT_FROM = 10n ** 21n;
const units = (n) => Number(n / ONE) + Number(n % ONE) / 1e12;
// null: not an amount. The server adds free and reserved as numbers, so total does too.
function tableAmount(balance, key) {
    const n = planck(balance && balance[key]);
    if (n == null) return null;
    if (n < EXACT_FROM) {
        const free = planck(balance.free), reserved = planck(balance.reserved);
        const parts = key === 'total' && free != null && reserved != null && free + reserved === n;
        return (parts ? units(free) + units(reserved) : units(n)).toFixed(4);
    }
    const r = (n + 50000000n) / 100000000n;
    return `${r / 10000n}.${String(r % 10000n).padStart(4, '0')}`;
}

// onModel for the table in root. Its cells ([data-account-figure]) are taken now, so nothing is ever written into a later page.
export function balanceTable(root) {
    const cells = Array.from(root.querySelectorAll('[data-account-figure]'), (el) => ({ el, key: el.getAttribute('data-account-figure'), own: el.textContent }));
    return (model) => {
        for (const { el, key, own } of cells) {
            const text = model ? tableAmount(model.balance, key) : own;
            if (text != null && text !== el.textContent) el.textContent = text;
        }
    };
}
