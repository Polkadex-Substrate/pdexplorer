// The pages of a list that is read from the chain (#304), in the memory of the tab: one place for the button of the list
// and for the item pager (lib/item-pager-view.js), so both read with the same cursor and each page is read once.
//
// An entry is { list, state, pages, page }: state is what the list was opened with (a kind, an account, a search), pages
// every page read so far, each { rows, next, ... } as read() gave it, and page the one on screen. Its id is in the state of
// a click (kept), so a return finds it. After a reload it is gone: then nothing is guessed, and the way on is the list.
// Once a call from one of these pages was sent, and after each later stage of it, what was read before is old: a return reads
// the list afresh from its first page. Next still goes on in the pages the item was opened from, with their own cursor.
// Tested in test/item-pager-chain-lists.test.js and test/item-pager-assets.test.js.
import { idsOf } from './item-pager.js';
import { withinTime } from './sign-wait.js';
import { callStages } from './close-control.js';

const KEEP = 6, READ_MS = 30000;
let seq = 0;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + (seq++).toString(36);
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// read(cursor, first): the page at cursor (null: the first one), or a rejection. first: the first page read, for the block it is of.
function createEntry(list, state, read) {
    let reading = null;
    return {
        id: newId(), list, state, read, pages: [], page: 0, stages: callStages(),
        rows() { return this.pages.flatMap(p => p.rows); },
        cursor() { return this.pages.length ? this.pages[this.pages.length - 1].next || null : null; },
        // Reads the following page. A second call meanwhile gets the same answer. One that takes over READ_MS is given up for
        // all who wait, and what it still brings is ignored: the next call asks for the same page again.
        more() {
            reading ||= withinTime(this.read(this.cursor(), this.pages[0]), READ_MS).then(p => { this.pages.push(p); return p; }).finally(() => { reading = null; });
            return reading;
        }
    };
}

// takePlace and mount are those of the item pager.
export function createChainPages({ takePlace = () => null, mount = () => {} } = {}) {
    const kept = new Map(), shown = {};   // id -> entry, oldest first; list -> the entry on screen
    const find = (list, state) => { const e = state ? kept.get(state.kept) : shown[list]; return e && e.list === list ? e : null; };
    return {
        mount,
        // The page of a list opens: with every page it had when this is a return from one of its items, else with none.
        // fresh: read it all again, as Retry does.
        open(list, { read, state = {}, fresh = false }) {
            const from = takePlace([list]), was = from && !fresh ? find(list, from.state) : null;
            const e = was && was.stages === callStages() && same(was.state, state) ? was : createEntry(list, state, read);
            if (e === was) { e.read = read; e.page = Math.min(from.state.page, e.pages.length) - 1; }
            kept.delete(e.id);
            kept.set(e.id, e);
            if (kept.size > KEEP) kept.delete(kept.keys().next().value);
            shown[list] = e;
            return e;
        },
        // For the pager: the list on screen, or the one a snapshot was taken of (null when it is gone).
        table(list, state) {
            const e = find(list, state);
            return e && { getOrder: (rows = e.rows()) => rows.slice(), getPlace: () => ({ ...e.state, kept: e.id, page: e.page + 1 }) };
        },
        // The rows below ids: those the list has read meanwhile, else the following page. The answer is that of loadPage in
        // lib/account-load-older.js.
        async older(state, list, ids) {
            const e = find(list, state), known = new Set(ids);
            if (!e) return { reason: 'failed' };
            if (idsOf(list, e.rows()).some(id => !known.has(id))) return { reason: 'added', added: e.rows(), ended: !e.cursor() };
            if (e.pages.length && !e.cursor()) return { reason: 'end' };
            try {
                const { rows } = await e.more();
                return { reason: 'added', added: rows, ended: !e.cursor() };
            } catch { return { reason: 'failed' }; }
        }
    };
}
