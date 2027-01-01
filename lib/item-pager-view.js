// The item pager on the page (#301): it binds a click in a list to the order of that list, draws Previous and Next in the
// head of the item's page, and decides whether the page may be left (lib/item-pager.js holds the order).
//
// A step never leaves while something is being signed: a busy button on the page or in an open dialog, or a dialog that
// is held for the wallet (lib/close-control.js). A busy button that only reads carries data-busy-read. Typed text is
// asked about first, with the words of the close control. Both are checked again after every wait.
//
// A step replaces the history entry, so one Back returns to the list. state.pager on the entry names the snapshot.
// A list that starts afresh on every visit (LISTS[..].place) is marked at the click: state.pagerList on its own entry names
// the snapshot, so Back, also after a reload, finds the place it was left at (takePlace).
// A dialog can have the same steps (openDialog, the treasury proposal): a state beside that of the page, in memory only. Its
// step draws the neighbour in the open dialog and replaces the address; the page behind it is not left.
// Tested in test/item-pager.test.js, test/item-pager-governance.test.js, test/item-pager-treasury.test.js,
// test/item-pager-lists.test.js, test/item-pager-account.test.js, test/item-pager-chain-lists.test.js and
// test/item-pager-assets.test.js.

import { decideClose, isDirty, isPending, clearDrafts, anyDialogHeld, watchHolds, closeControlHtml, pageBackHtml } from './close-control.js';
import { pagerHtml } from './ui-parts.js';
import { escapeHtml } from './html-escape.js';
import { LISTS, CUT, createPagerStore, takeSnapshot, pagerModel, indexIn, extend, idsOf, numbersFrom, sameView, itemPath, idInPath, placeOf, homeOf } from './item-pager.js';

const SIGNING = 'Finish signing first';
// What reading on says: of the transactions, or in the noun of a list whose pages come from the chain.
const wordsOf = (list) => {
    const { noun } = LISTS[list], what = noun ? `more ${noun}` : 'older transactions';
    return { loading: `Loading ${what}…`, failed: `Could not load ${what}. Press Next to try again.`, none: `No match in the ${noun ? `next ${noun}` : what} yet. Press Next to look further.` };
};
const isLoading = (note) => note.startsWith('Loading ');
const BUSY = '[aria-busy="true"]:not([data-busy-read])';
// A multisig review closed while its button is busy: the wallet or the chain still has the request.
const CLOSED_BUSY = '#multisig-review-modal button[aria-busy="true"]';
const plainClick = (e) => !e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * generation()   the count of route changes; depth() how many entries this tab pushed
 * navigate(path, { replace, pager })      script.js navigateTo
 * confirmFn(message)                      the in-app confirm
 * tables         { blocks: () => its makeTable instance, or { getOrder, getPlace } (drawnRows), ... }. A list of one account is
 *                asked for with the state of the snapshot when its older rows are read: null when that table is gone
 * head(kind)     the newest block (or 0), referendum, proposal or motion (or null) known
 * older(state, list, ids)   asks for the page below ids, the order so far: { reason, added, ended, seconds } (lib/account-load-older.js, lib/chain-pages.js)
 */
export function createItemPager({ doc, win, generation, depth, navigate, confirmFn, tables, head = () => 0, older }) {
    const store = createPagerStore({ storage: () => win.sessionStorage });
    const listStates = {};
    let on = null;           // the item on screen: { box, kind, id, number, generation, note, said, told, blocked, from: the snapshot named on its entry }
    let focus = null;        // the step that had the focus: a redraw gives it back
    let returning = -1;      // the route change (generation) that is a Back from an item to the list it was opened from
    let dlg = null;          // the open dialog: { modal, box, page, id, rows, show, from, generation, model, blocked, note, said, told }
    let lastTable = null;    // from: { id, snapshot, known: every row seen by id, tab, place } of the last dialog opened from a table
    let asking = false, loading = false, moved = false;

    const current = () => (on && on.generation === generation() && on.box.isConnected ? on : null);
    const entry = () => { let st = null; try { st = win.history.state; } catch (e) { /* sandboxed */ } return st && typeof st === 'object' ? st : {}; };
    const snapshotNow = () => { const st = entry(); return typeof st.pager === 'string' ? store.get(st.pager) : null; };
    // Names a snapshot on the entry of the list on screen. The rest of the entry stays.
    const mark = (id) => { try { win.history.replaceState({ ...entry(), pagerList: id }, ''); } catch (e) { /* sandboxed */ } };
    const pageOf = () => on.box.closest('.page-section') || on.box;
    const dialogs = () => Array.from(doc.querySelectorAll('.modal')).filter((m) => m.style.display && m.style.display !== 'none');
    const signing = (page = pageOf()) => anyDialogHeld() || dialogs().some(isPending) || !!doc.querySelector(CLOSED_BUSY) || !!page.querySelector(BUSY);
    const modelNow = () => pagerModel({ snapshot: snapshotNow(), kind: on.kind, id: on.id, number: on.number, head: head(on.kind), blocked: signing() ? SIGNING : '' });

    // ── drawing ──

    const live = (v = on) => v.box.querySelector('.ui-pager-live');
    function say(text, note = true, v = on) {
        if (note) v.note = text;
        const p = live(v);
        if (!p) return;
        p.classList.toggle('is-note', note && !!text);
        p.textContent = text;
    }
    // What was there goes; the step that had the focus is remembered.
    function clear(v) {
        const had = v.box.contains(doc.activeElement) && doc.activeElement.closest('[data-pager-step]');
        if (had) focus = had.getAttribute('data-pager-step');
        v.box.querySelectorAll('.ui-pager, .ui-pager-live').forEach((el) => el.remove());
    }
    // After the steps are drawn: the focus, and the status line.
    function settle(v, model, lost) {
        if (focus && lost) {
            if (!model[focus].href && !model[focus].reason.startsWith(SIGNING)) focus = focus === 'next' ? 'prev' : 'next';
            v.box.querySelector(`[data-pager-step="${focus}"]`).focus({ preventScroll: true });
        }
        if (v.note) say(v.note, true, v);
        else if (v.said && !v.told) {   // a new status line is empty for one frame, so that its text is read out: once, however often the page is redrawn
            const p = live(v), text = v.said;
            win.requestAnimationFrame(() => { if (p.isConnected && !p.textContent) { p.textContent = text; v.told = true; } });
        }
    }
    // A page with a link back above its title (pageBackHtml) keeps that one only. Opened from a list, it goes where the link of
    // the pager would (goBack); without the list any more it is the page's own again.
    function ownBack(model) {
        const link = on.box.querySelector('[data-page-back]'), s = model && snapshotNow();
        if (link && (s || link.hasAttribute('data-pager-back'))) {
            const had = doc.activeElement === link;
            link.outerHTML = pageBackHtml({ ...JSON.parse(link.getAttribute('data-page-back')), depth: depth(), list: s ? { ...model.back, left: !!s.left } : null });
            if (had) on.box.querySelector('[data-page-back]').focus({ preventScroll: true });
        }
        return !!link;
    }
    const saidOf = (m) => [m.said, ...['prev', 'next'].map((k) => m[k].reason).filter((r) => r && r !== SIGNING)].join('. ');
    function draw() {
        on.blocked = signing();
        if (on.blocked) watchBusy.observe(pageOf(), { subtree: true, childList: true }); else watchBusy.disconnect();
        const model = modelNow(), own = ownBack(model);
        clear(on);
        let bar = on.box.querySelector('.list-header');
        on.box.querySelectorAll('[data-all-link]').forEach((el) => { el.hidden = !!model; });   // "All bounties": the link back of the pager takes its place
        if (bar) bar.classList.toggle('has-pager', !!model);
        if (!model) return;
        if (!bar) {   // still loading, or it could not be loaded
            const card = on.box.querySelector('[data-pager-head]');   // a governance page or a thread draws its cards itself, one of them for the head
            const head = card && card.getAttribute('data-pager-head') !== 'plain';   // the head of a governance page
            (card || on.box).insertAdjacentHTML('afterbegin', `<div class="list-header ${head ? 'gd-head ' : card ? '' : 'is-ruled '}has-pager"><h1 class="${head ? 'gd-title' : 'ui-detail-title'}">${escapeHtml(model.title)}</h1>${closeControlHtml({ parent: model.back.href.slice(1) })}</div>`);
            bar = on.box.querySelector('.list-header');
        }
        const close = bar.querySelector('.close-control');
        if (bar.classList.contains('gd-head') || !close) bar.insertAdjacentHTML('beforeend', pagerHtml(own ? { ...model, back: null } : model));   // the head of a governance page is full: a row of its own
        else close.insertAdjacentHTML('beforebegin', pagerHtml(model));
        const at = doc.activeElement, lost = !at || at === doc.body || at === doc.documentElement || !at.isConnected;
        settle(on, model, lost);
    }

    // ── leaving ──

    // Runs go() when the page may be left: at once, or after the question about typed text was answered with yes.
    // v: the dialog whose content goes; without it the page goes, with every dialog on it.
    function leave(go, { steps, v = null }) {
        const stop = () => { if (!steps || !signing(v ? v.page : undefined)) return false; (v || on).note = SIGNING; if (v) drawDialog(); else draw(); return true; };
        if (stop() || asking) return;
        const roots = (v ? [v.box] : [pageOf(), ...dialogs()]).filter(isDirty), at = generation();
        const ask = decideClose({ dirty: roots.length > 0, pending: false, confirmFn });
        const done = () => { roots.forEach(clearDrafts); go(); };
        if (ask.close) { done(); return; }
        if (ask.reason !== 'asking') return;
        asking = true;
        ask.answer.finally(() => { asking = false; }).then((yes) => { if (yes && at === generation() && (!v || v === shown()) && !stop()) done(); });
    }

    function move(way) {
        const model = modelNow(), to = model && model[way].id, s = snapshotNow();
        if (!to) return;
        if (s && model.position && indexIn(s, to) < 0) extend(s, numbersFrom(to));   // blocks go on by number
        const below = store.get(entry().pagerList);   // this page held a list itself, and its entry is another item's now
        if (below) below.left = true;
        focus = way;
        moved = true;
        navigate(itemPath(on.kind, to), { replace: true });
        win.scrollTo(0, 0);
    }

    // Do the rows of the list go on below the item? A list of one account is read again on each visit: its table may be gone,
    // or its rows may start anew above it. The pages of a list from the chain are gone after a reload.
    const reaches = (drawn, s) => (LISTS[s.list].memory || LISTS[s.list].noun ? !!drawn && idsOf(s.list, drawn.getOrder()).includes(s.ids[s.ids.length - 1]) : true);
    async function loadOlder(snapshot) {
        const words = wordsOf(snapshot.list);
        if (loading) { say(words.loading); return; }
        const drawn = tables[snapshot.list](snapshot.state);
        if ((drawn && !sameView(drawn.getPlace(), snapshot.state)) || !reaches(drawn, snapshot)) { on.note = CUT; draw(); return; }
        loading = true;
        const at = generation();
        say(words.loading);
        let r;
        try { r = await older(snapshot.state, snapshot.list, snapshot.ids); } catch (e) { r = { reason: 'failed' }; }
        loading = false;
        if (store.get(snapshot.id) !== snapshot) return;   // forgotten meanwhile
        const table = tables[snapshot.list](snapshot.state);
        const fresh = r.reason === 'added' || r.reason === 'end' ? extend(snapshot, idsOf(snapshot.list, r.added && table ? table.getOrder(r.added) : [])) : 0;
        if (r.ended || (r.reason === 'end' && !fresh)) snapshot.ended = true;
        if (at !== generation() || !current()) {
            if (current() && isLoading(on.note)) { on.note = on.said = ''; draw(); }   // back on the last row meanwhile: the new ones are there
            return;
        }
        store.save(snapshot, indexIn(snapshot, on.id));
        if (fresh) { on.note = on.said = ''; draw(); leave(() => move('next'), { steps: true }); return; }
        on.note = { end: 'Last in list', added: words.none, busy: 'Still loading. Press Next again.',
            limited: `Too many requests. Try again in ${r.seconds} second${r.seconds === 1 ? '' : 's'}.` }[snapshot.ended ? 'end' : r.reason] || words.failed;
        draw();
    }

    function press(way) {
        const model = modelNow(), step = model && model[way];   // worked out again: a block may have arrived, or a signature ended
        if (!step) return;
        if (step.reason && step.reason !== SIGNING) { say(step.reason); return; }
        if (step.more && !signing()) loadOlder(snapshotNow());   // typed text is asked about when there is a row to go to
        else leave(() => move(way), { steps: true });
    }

    function goBack() {
        const s = snapshotNow(), model = modelNow();
        leave(() => {
            if (s && depth() > 0 && !s.left) { win.history.back(); return; }
            if (s) listStates[s.list] = s.state;
            else if (homeOf(on.kind)) listStates[homeOf(on.kind)] = {};   // "All referenda" opens the referenda
            navigate(model.back.href.slice(1));
        }, { steps: false });
    }

    // ── a dialog ──

    const shown = () => (dlg && dlg.generation === generation() && dlg.box.isConnected && dlg.modal.style.display !== 'none' ? dlg : null);
    // The rows as they were at the click, each as it was last read. By a link: every number there is.
    function dialogModel(v) {
        const { known, snapshot } = v.from;
        for (const r of v.rows() || []) known.set(String(r.id), r);
        const near = snapshot ? null : [...known.keys()].sort((a, b) => Number(a) - Number(b));
        return pagerModel({ snapshot, near, kind: 'treasury', id: v.id, blocked: v.blocked ? SIGNING : '' });
    }
    function drawDialog() {
        const v = dlg;
        v.blocked = signing(v.page);
        v.model = dialogModel(v);
        clear(v);
        if (!v.model) return;
        v.box.firstElementChild.insertAdjacentHTML('beforebegin', pagerHtml({ ...v.model, back: null }));   // the first row
        settle(v, v.model, true);
    }
    function moveDialog(v, way) {
        const to = v.model[way].id;
        if (!to) return;
        const state = { ...entry(), ...(v.from.snapshot ? { pagerDialog: v.from.id } : {}) };
        try { win.history.replaceState(state, '', '/' + itemPath('treasury', to)); } catch (e) { /* sandboxed */ }
        Object.assign(v, { id: to, note: '', told: false });
        v.show(v.from.known.get(to));
        focus = way;
        v.said = saidOf(dialogModel(v));
        drawDialog();
        for (const el of [v.modal, v.box.parentElement]) el.scrollTop = 0;
    }
    function pressDialog(way) {
        const v = dlg;
        if (!v.model[way].href) drawDialog();   // worked out again: a signature may have ended, or a proposal arrived
        const { reason } = v.model[way];
        if (reason && reason !== SIGNING) say(reason, true, v);
        else leave(() => moveDialog(v, way), { steps: true, v });
    }
    function lookDialog() {
        const v = shown();
        if (!v) return;
        const now = signing(v.page);
        if (!now && v.note === SIGNING) v.note = '';
        else if (now === v.blocked && JSON.stringify(dialogModel(v)) === JSON.stringify(v.model)) return;
        drawDialog();
    }
    const watchPage = new win.MutationObserver(lookDialog);   // the page behind the dialog is redrawn: a busy button may be gone

    // ── clicks ──

    function openFromList(e, link) {
        const list = Object.keys(LISTS).find((k) => tables[k] && link.closest('#' + LISTS[k].box)), table = list && tables[list]();
        const path = (link.getAttribute('href') || '').replace(/^\//, '');
        if (!table || (link.target && link.target !== '_self')) return;
        const snapshot = takeSnapshot({ list, path, rows: table.getOrder(), state: table.getPlace() });
        if (!snapshot) return;
        e.preventDefault();
        store.save(snapshot, indexIn(snapshot, idInPath(snapshot.kind, path)));
        if (LISTS[list].place) mark(snapshot.id);
        navigate(path, { pager: snapshot.id });
    }
    doc.addEventListener('click', (e) => {
        const link = e.target && e.target.closest && e.target.closest('a');
        const pager = link && link.closest('.ui-pager');
        if (!pager) focus = null;   // the reader is elsewhere now
        if (!link || !plainClick(e)) return;
        if (link.hasAttribute('data-pager-back') && current() && on.box.contains(link)) { e.preventDefault(); goBack(); return; }
        if (!pager) { openFromList(e, link); return; }
        if (shown() && dlg.box.contains(pager)) { e.preventDefault(); pressDialog(link.getAttribute('data-pager-step')); return; }
        if (!current() || !on.box.contains(pager)) return;
        e.preventDefault();
        const way = link.getAttribute('data-pager-step');
        if (way) press(way); else goBack();
    });
    doc.addEventListener('keydown', (e) => {   // a disabled step has no href: the browser gives it no click
        const step = e.key === 'Enter' && e.target && e.target.closest && e.target.closest('.ui-pager [aria-disabled="true"]');
        if (step) step.click();
    });
    doc.addEventListener('focusin', (e) => { const step = e.target && e.target.closest && e.target.closest('[data-pager-step]'); focus = step ? step.getAttribute('data-pager-step') : null; });
    const look = () => {
        lookDialog();
        if (!current() || !live()) return;
        const now = signing();
        if (now === on.blocked && (now || on.note !== SIGNING)) return;
        if (!now && on.note === SIGNING) on.note = '';
        draw();
    };
    const watchBusy = new win.MutationObserver(look);   // while the steps are off: a redraw may take the busy button away
    watchHolds(look);
    win.addEventListener('popstate', () => {   // before the page is routed; the entry is the new one already
        returning = on && on.generation === generation() && on.from && on.from === entry().pagerList ? generation() + 1 : -1;
    });
    new win.MutationObserver(look).observe(doc, { subtree: true, attributes: true, attributeFilter: ['aria-busy'] });

    return {
        // After every redraw of an item's page. id: as in its address; number: a block's number once it is known.
        mount(box, kind, id, number) {
            if (!box) return;
            const same = on && on.box === box && on.kind === kind && on.id === id && on.generation === generation();
            on = { box, kind, id, number, generation: generation(), note: same ? on.note : '', said: same ? on.said : '', told: same && on.told, from: entry().pager };
            const s = snapshotNow(), i = s && s.kind === kind ? indexIn(s, id) : -1;
            if (i >= 0 && !same) store.save(s, i);
            if (moved) { const m = modelNow(); on.said = m ? saidOf(m) : ''; }
            moved = false;
            draw();
        },
        // A treasury proposal opens in its dialog. rows(): every proposal as last read; show(row) draws one in box; page: the
        // page behind it. order: the rows of the table it was clicked in, with its tab and place; from: what dialogFrom gave.
        openDialog({ modal, box, page, id, rows, show, order = null, tab, place, from = null }) {
            if (!from) {
                const snapshot = order && takeSnapshot({ list: 'treasury', path: itemPath('treasury', id), rows: order, state: {} });
                from = { id: snapshot ? snapshot.id : '', snapshot, known: new Map((order || []).map((r) => [String(r.id), r])), tab, place };
                if (snapshot) lastTable = from;
            }
            dlg = { modal, box, page: page.closest('.page-section') || page, id: String(id), rows, show, from, generation: generation(), note: '', said: '' };
            focus = null;
            dialogModel(dlg);
            show(from.known.get(dlg.id));
            drawDialog();
            watchPage.disconnect();
            watchPage.observe(dlg.page, { subtree: true, childList: true });
        },
        // home: it was opened from a table, whose address comes back on the same entry.
        closeDialog(home) {
            dlg = null;
            watchPage.disconnect();
            if (!home || !win.location.search) return;
            const { pagerDialog, ...state } = entry();
            try { win.history.replaceState(state, '', win.location.pathname); } catch (e) { /* sandboxed */ }
        },
        // The page opens on an entry of a dialog that was opened from a table (Back from a link in it): its order, tab and
        // place while this tab has them. Null for a link, and after a reload.
        dialogFrom() {
            const { pagerDialog } = entry();
            if (typeof pagerDialog !== 'string' || generation() <= 1) return null;
            return lastTable && lastTable.id === pagerDialog ? lastTable : { id: pagerDialog, snapshot: null, known: new Map() };
        },
        // The place of the table on this tab while a dialog opened from it is on screen: a redraw keeps it.
        dialogPlace(tab) { return dlg && dlg.generation === generation() && dlg.from.snapshot && dlg.from.tab === tab ? dlg.from.place : undefined; },
        // The place a list is built with when it has to be read again: after a reload, for the link back or older rows. Once.
        keepState(list, state) { listStates[list] = state; },
        // A page with these lists opens: { list, state } when it is a return from one of their items, by Back or by the link
        // back, or the list was reloaded; null for any other visit, also a Back from another page.
        takePlace(lists) {
            const asked = lists.find((l) => listStates[l]), { pagerList } = entry();
            const s = !asked && typeof pagerList === 'string' && (generation() <= 1 || generation() === returning) ? store.get(pagerList) : null;
            if (asked) return { list: asked, state: placeOf(asked, this.takeState(asked)) };
            return s && lists.includes(s.list) ? { list: s.list, state: placeOf(s.list, s.state) } : null;
        },
        // The wallet changed: a list that belonged to it has no pager any more, and nothing leads back to it.
        forget(list) {
            store.drop(list);
            delete listStates[list];
            if (current()) { if (isLoading(on.note)) on.note = ''; draw(); }
        },
        takeState(list) { const s = listStates[list]; delete listStates[list]; return s; }
    };
}
