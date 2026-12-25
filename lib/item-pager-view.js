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
// Tested in test/item-pager.test.js and test/item-pager-governance.test.js.

import { decideClose, isDirty, isPending, clearDrafts, anyDialogHeld, watchHolds, closeControlHtml } from './close-control.js';
import { pagerHtml } from './ui-parts.js';
import { escapeHtml } from './html-escape.js';
import { LISTS, CUT, createPagerStore, takeSnapshot, pagerModel, indexIn, extend, idsOf, numbersFrom, sameView, itemPath, idInPath, placeOf, homeOf } from './item-pager.js';

const SIGNING = 'Finish signing first';
const LOADING = 'Loading older transactions…';
const BUSY = '[aria-busy="true"]:not([data-busy-read])';
// A multisig review closed while its button is busy: the wallet or the chain still has the request.
const CLOSED_BUSY = '#multisig-review-modal button[aria-busy="true"]';
const plainClick = (e) => !e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * generation()   the count of route changes; depth() how many entries this tab pushed
 * navigate(path, { replace, pager })      script.js navigateTo
 * confirmFn(message)                      the in-app confirm
 * tables         { blocks: () => its makeTable instance, or { getOrder, getPlace }, ... }
 * head(kind)     the newest block (or 0), referendum, proposal or motion (or null) known
 * older(state)   asks for a page of older transactions: { reason, added, ended, seconds } (lib/account-load-older.js)
 */
export function createItemPager({ doc, win, generation, depth, navigate, confirmFn, tables, head = () => 0, older }) {
    const store = createPagerStore({ storage: () => win.sessionStorage });
    const listStates = {};
    let on = null;           // the item on screen: { box, kind, id, number, generation, note, said, told, blocked, from: the snapshot named on its entry }
    let focus = null;        // the step that had the focus: a redraw gives it back
    let returning = -1;      // the route change (generation) that is a Back from an item to the list it was opened from
    let asking = false, loading = false, moved = false;

    const current = () => (on && on.generation === generation() && on.box.isConnected ? on : null);
    const entry = () => { let st = null; try { st = win.history.state; } catch (e) { /* sandboxed */ } return st && typeof st === 'object' ? st : {}; };
    const snapshotNow = () => { const st = entry(); return typeof st.pager === 'string' ? store.get(st.pager) : null; };
    // Names a snapshot on the entry of the list on screen. The rest of the entry stays.
    const mark = (id) => { try { win.history.replaceState({ ...entry(), pagerList: id }, ''); } catch (e) { /* sandboxed */ } };
    const pageOf = () => on.box.closest('.page-section') || on.box;
    const dialogs = () => Array.from(doc.querySelectorAll('.modal')).filter((m) => m.style.display && m.style.display !== 'none');
    const signing = () => anyDialogHeld() || dialogs().some(isPending) || !!doc.querySelector(CLOSED_BUSY) || !!pageOf().querySelector(BUSY);
    const modelNow = () => pagerModel({ snapshot: snapshotNow(), kind: on.kind, id: on.id, number: on.number, head: head(on.kind), blocked: signing() ? SIGNING : '' });

    // ── drawing ──

    const live = () => on.box.querySelector('.ui-pager-live');
    function say(text, note = true) {
        if (note) on.note = text;
        const p = live();
        if (!p) return;
        p.classList.toggle('is-note', note && !!text);
        p.textContent = text;
    }
    function draw() {
        on.blocked = signing();
        const model = modelNow(), had = on.box.contains(doc.activeElement) && doc.activeElement.closest('[data-pager-step]');
        if (had) focus = had.getAttribute('data-pager-step');
        on.box.querySelectorAll('.ui-pager, .ui-pager-live').forEach((el) => el.remove());
        let bar = on.box.querySelector('.list-header');
        if (bar) bar.classList.toggle('has-pager', !!model);
        if (!model) return;
        if (!bar) {   // still loading, or it could not be loaded
            const card = on.box.querySelector('[data-pager-head]');   // a governance page draws its cards itself, one of them for the head
            (card || on.box).insertAdjacentHTML('afterbegin', `<div class="list-header ${card ? 'gd-head' : 'is-ruled'} has-pager"><h1 class="${card ? 'gd-title' : 'ui-detail-title'}">${escapeHtml(model.title)}</h1>${closeControlHtml({ parent: model.back.href.slice(1) })}</div>`);
            bar = on.box.querySelector('.list-header');
        }
        if (bar.classList.contains('gd-head')) bar.insertAdjacentHTML('beforeend', pagerHtml(model));   // that head is full: a row of its own
        else bar.querySelector('.close-control').insertAdjacentHTML('beforebegin', pagerHtml(model));
        const at = doc.activeElement, lost = !at || at === doc.body || at === doc.documentElement || !at.isConnected;
        if (focus && lost) {
            if (!model[focus].href && !model[focus].reason.startsWith(SIGNING)) focus = focus === 'next' ? 'prev' : 'next';
            on.box.querySelector(`[data-pager-step="${focus}"]`).focus({ preventScroll: true });
        }
        if (on.note) say(on.note);
        else if (on.said && !on.told) {   // a new status line is empty for one frame, so that its text is read out: once, however often the page is redrawn
            const p = live(), item = on;
            win.requestAnimationFrame(() => { if (p.isConnected && !p.textContent) { p.textContent = item.said; item.told = true; } });
        }
    }

    // ── leaving ──

    // Runs go() when the page may be left: at once, or after the question about typed text was answered with yes.
    function leave(go, { steps }) {
        const stop = () => { if (!steps || !signing()) return false; on.note = SIGNING; draw(); return true; };
        if (stop() || asking) return;
        const roots = [pageOf(), ...dialogs()].filter(isDirty), at = generation();
        const v = decideClose({ dirty: roots.length > 0, pending: false, confirmFn });
        const done = () => { roots.forEach(clearDrafts); go(); };
        if (v.close) { done(); return; }
        if (v.reason !== 'asking') return;
        asking = true;
        v.answer.finally(() => { asking = false; }).then((yes) => { if (yes && at === generation() && !stop()) done(); });
    }

    function move(way) {
        const model = modelNow(), to = model && model[way].id, s = snapshotNow();
        if (!to) return;
        if (s && model.position && indexIn(s, to) < 0) extend(s, numbersFrom(to));   // blocks go on by number
        focus = way;
        moved = true;
        navigate(itemPath(on.kind, to), { replace: true });
        win.scrollTo(0, 0);
    }

    async function loadOlder(snapshot) {
        if (loading) { say(LOADING); return; }
        const drawn = tables[snapshot.list]();
        if (drawn && !sameView(drawn.getPlace(), snapshot.state)) { on.note = CUT; draw(); return; }
        loading = true;
        const at = generation();
        say(LOADING);
        let r;
        try { r = await older(snapshot.state); } catch (e) { r = { reason: 'failed' }; }
        loading = false;
        const table = tables[snapshot.list]();
        const fresh = r.reason === 'added' || r.reason === 'end' ? extend(snapshot, idsOf(snapshot.list, r.added && table ? table.getOrder(r.added) : [])) : 0;
        if (r.ended || (r.reason === 'end' && !fresh)) snapshot.ended = true;
        if (at !== generation() || !current()) {
            if (current() && on.note === LOADING) { on.note = on.said = ''; draw(); }   // back on the last row meanwhile: the new ones are there
            return;
        }
        store.save(snapshot, indexIn(snapshot, on.id));
        if (fresh) { on.note = on.said = ''; draw(); leave(() => move('next'), { steps: true }); return; }
        on.note = { end: 'Last in list', added: 'No match in the older transactions yet. Press Next to look further.', busy: 'Still loading. Press Next again.',
            limited: `Too many requests. Try again in ${r.seconds} second${r.seconds === 1 ? '' : 's'}.` }[r.reason] || 'Could not load older transactions. Press Next to try again.';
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
            if (s && depth() > 0) { win.history.back(); return; }
            if (s) listStates[s.list] = s.state;
            else if (homeOf(on.kind)) listStates[homeOf(on.kind)] = {};   // "All referenda" opens the referenda
            navigate(model.back.href.slice(1));
        }, { steps: false });
    }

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
        if (!pager) { openFromList(e, link); return; }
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
        if (!current() || !live()) return;
        const now = signing();
        if (now === on.blocked && (now || on.note !== SIGNING)) return;
        if (!now && on.note === SIGNING) on.note = '';
        draw();
    };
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
            if (moved) { const m = modelNow(); on.said = m ? [m.said, ...['prev', 'next'].map((k) => m[k].reason).filter((r) => r && r !== SIGNING)].join('. ') : ''; }
            moved = false;
            draw();
        },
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
        takeState(list) { const s = listStates[list]; delete listStates[list]; return s; }
    };
}
