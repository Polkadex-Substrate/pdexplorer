// The Democracy tables and the motion lists as the item pager reads them (lib/item-pager-view.js): the order on screen, and
// the place to come back to. No signing and no data here. Tested in test/item-pager-governance.test.js.

// The items of a list as they stand on screen: open motions and the resolved rows below them alike. None of these lists is
// paged, so every row is there. A row's own link names it; a row without an index has none. Read from the page because a live
// tally changes the rows a table was sorted by, but moves none of them.
export const rowsOnScreen = (box) => (box ? Array.from(box.querySelectorAll('a[data-gov-row-link]'), (a) => ({ index: a.getAttribute('href').split('/').pop() })) : []);

// The motions of one collective: view is its entry in COLLECTIVE_VIEWS.
export const motionList = (doc, view) => ({
    getOrder: () => rowsOnScreen(doc.getElementById(view.rootId)),
    getPlace: () => ({ filter: view.filter, callFilter: view.callFilter })
});

// The table on the Referenda or the Proposals tab. A redraw of the same tab and pill (a live update, a new referendum) keeps
// its sort, search and filters; so does the first table after a return from an item.
export function createDemocracyTables(doc) {
    let on = null, back = null;
    return {
        // The tab was opened: from: what itemPager.takePlace gave, or null.
        start(from) { on = null; back = from || null; },
        make(list, pill, make) {
            const same = on && on.list === list && on.pill === pill ? on.table.getPlace() : undefined;
            const state = back && back.list === list && (back.state.pill || pill) === pill ? back.state.table : same;
            back = null;
            on = { list, pill, table: make(state) };
        },
        list: (list, boxId) => (on && on.list === list ? { getOrder: () => rowsOnScreen(doc.getElementById(boxId)), getPlace: () => ({ pill: on.pill, ...on.table.getPlace() }) } : null)
    };
}
