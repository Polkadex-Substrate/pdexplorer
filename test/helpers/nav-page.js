// Shared checks of the navigation pages (spec 2026-12-24-nav-pages-spec.md): the page head, the tiles and dashes in the
// text a person reads. Elements come from a page dumped by full-page.js and parsed back (head-page.js parse).
import assert from 'node:assert/strict';

export const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);

// The head: one h1.ui-page-title on the page, in the first block, outside every card.
export function checkHead(section, title, meta = null) {
    const hs = section.querySelectorAll('h1');
    assert.equal(hs.length, 1, `${hs.length} h1 on the page`);
    const h = hs[0], head = h.closest('.list-header.ui-page-head');
    assert.ok(h.classList.contains('ui-page-title'), 'the h1 is not .ui-page-title');
    assert.equal(text(h), title);
    assert.ok(head && !h.closest('.glass'), 'the head is inside a card');
    let first = section.firstElementChild;
    while (first && first !== head && first.contains(head)) first = first.firstElementChild;
    assert.equal(first, head, 'the head is not the first block');
    if (meta !== null) assert.equal(text(head.querySelector('.ui-page-head-meta')), meta);
    return head;
}

// Every piece of text or named attribute with an em or en dash in it.
export function dashes(root) {
    const out = [];
    const walk = (n) => {
        if (n.nodeType === 3) { if (/[\u2013\u2014]/.test(n.data)) out.push(n.data.replace(/\s+/g, ' ').trim()); return; }
        if (n.nodeType !== 1) return;
        for (const a of ['title', 'placeholder', 'aria-label', 'value']) if (/[\u2013\u2014]/.test(n.getAttribute(a) || '')) out.push(`${a}: ${n.getAttribute(a)}`);
        n.childNodes.forEach(walk);
    };
    walk(root);
    return out;
}

// [label, value] of each tile of the first .ui-tiles, whose data-tiles is the number of them.
export function tilesOf(root) {
    const g = root.querySelector('.ui-tiles');
    assert.ok(g, 'no .ui-tiles');
    assert.equal(g.dataset.tiles, String(g.children.length));
    assert.equal(g.querySelectorAll('.accent, [style]').length, 0, 'an accent or an inline style in a tile');
    return Array.from(g.children).map(c => [text(c.querySelector('.label')), text(c.querySelector('.value'))]);
}
