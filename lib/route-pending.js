// The page a cold load is for, before the node has answered. The router starts once the connection is up or 6 seconds have
// passed (script.js init, audit F-063), and until then Home was drawn at every address. This shows the section of the
// address with a line that it is loading; the router draws the page itself a moment later and stays the one authority on
// routes. An address it does not know, and Home, change nothing. No imports; tested in test/nav-browser-qa.test.js.

const ALIAS = { stake: 'wallet', staking: 'wallet', unstake: 'wallet', email: 'email-preferences' };
const DETAIL = { account: 'account-details', validator: 'validator-details', block: 'block-details', tx: 'tx-details', extrinsic: 'tx-details' };

// The data-page of a path, from its first parts.
export function pendingPageOf(path) {
    const [first, rest] = String(path || '').split(/[?#]/)[0].replace(/^\/+|\/+$/g, '').split('/');
    if (rest && (first === 'democracy' || first === 'council')) return 'governance-details';
    return ALIAS[first] || DETAIL[first] || first || 'home';
}

// sections: every .page-section. navItems: the sidebar's links. loading: the markup of the line. It goes where the page says
// (data-route-slot), else into the first block with an id of a page that is still empty: never into a field or a button.
export function showPendingPage({ path, sections, navItems = [], loading }) {
    const page = pendingPageOf(path), list = Array.from(sections);
    const target = list.find(s => s.getAttribute('data-page') === page);
    if (page === 'home' || !target) return false;
    for (const s of list) s.style.display = s === target ? (page.includes('details') ? 'block' : 'flex') : 'none';
    const first = String(path).split(/[/?#]/)[0];
    for (const n of navItems) n.classList.toggle('active', n.getAttribute('data-target') === first);
    const slot = target.querySelector('[data-route-slot]') || (target.textContent.trim() ? null : target.querySelector(':is(div, section, article)[id]'));
    if (slot && !slot.textContent.trim()) {
        slot.innerHTML = loading;
        const card = slot.firstElementChild;
        if (card && card.classList.contains('glass') && slot.classList.contains('glass')) slot.innerHTML = card.innerHTML;   // one card, not two
    }
    return true;
}
