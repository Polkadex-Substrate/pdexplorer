// What a signing dialog says while an earlier transaction of its account has no known result, and the check its button makes
// before anything is signed. The memory, the chain reads and the words are lib/open-result.js; the question is drawn by
// lib/confirm-dialog.js. Tested in test/open-result-view.test.js.
//
// The order at a press: the caller's own checks, then press() inside the hold of the click ("Checking…"), then submitSignedTx.
// An account without an earlier transaction gets its attempt at once: no chain read, no wait.
// While the dialog stays open, each new block lets its note check again (newBlock). That only changes what is shown.

import { createConfirmDialog } from './confirm-dialog.js';
import { linePanelHtml } from './ui-parts.js';
import { escapeHtml as esc } from './html-escape.js';
import { signingIn } from './close-control.js';
import { unknownPlace } from './restake.js';
import { LIMIT_MS, openCopy } from './open-result.js';
import { ACCOUNT_CHANGED_TEXT, CHECK_LATE_TEXT, withinTime } from './sign-wait.js';

// Where the earlier one can be looked at, in a new tab so that the typed input stays: { href, text } or null.
export function openLink({ entry: x, state, block }) {
    if (state === 'gone') return null;
    if (x.kind === 'sent' && x.what && x.what.to) {
        if (!x.hash) return null;
        return { href: state === 'landed' && block != null ? `/tx/${block}/${x.hash}` : '/search?q=' + x.hash, text: openCopy('OR-24') };
    }
    if (state === 'used') return null;
    const { which, text } = unknownPlace(x);
    return { href: which === 'events' ? `/account/${x.address}?tab=events` : `/wallet/${x.address}?tab=multisig`, text };
}
const LOOK = { gone: ['', 'bx-info-circle'], landed: ['is-info', 'bx-info-circle'] };   // news; the rest is a warning
const linkHtml = (l) => (l ? ` <a class="open-note-link" href="${esc(l.href)}" target="_blank" rel="noopener" aria-label="${esc(l.text)} (opens in a new tab)">${esc(l.text)}</a>` : '');

// results: createOpenResults. revision(): the wallet session, node(): the connection, page(): the count of route changes.
// refresh(address): reads the stake of the account from the chain into the page; true when that worked.
export function createOpenNotes({ doc, results, same = (a, b) => a === b, revision, node, page = () => 0, refresh = async () => false }) {
    const openings = new Map();   // slot -> the read of an opening, or of a new block, that is still on its way
    const drawn = new Map();   // slot -> what its note holds: { turn, rows, words, of }, of: whose, { group, address }
    let turns = 0, asking = null;
    // Used ones of the ledger that ended when a form with amounts of its own read those again, while the amounts of the page
    // stayed old: the dialogs of the page still say them, and read, before they sign. Rows of state().
    let owed = [];
    const owedTo = (group, address) => (group === 'ledger' ? owed.filter(r => same(r.entry.address, address)) : []);

    // A note of a slot: rows of state(), and the words for each.
    function paint(slot, turn, rows, words, of = (drawn.get(slot) || {}).of) {
        const el = slot && doc.getElementById(slot);
        if (!el) return;
        drawn.set(slot, { turn, rows, words, of });
        const html = rows.map(r => linePanelHtml(...(LOOK[r.state] || ['is-warn', 'bx-error']), esc(words(r)) + linkHtml(openLink(r)))).join('');
        if (el.innerHTML !== html) el.innerHTML = html;
    }
    const begin = (slot, { group, address }) => { const turn = ++turns; paint(slot, turn, [], () => '', { group, address }); return turn; };
    const latest = (slot, turn) => !slot || (drawn.get(slot) || {}).turn === turn;
    const mine = (group, address) => results.list(group).entries().filter(x => same(x.address, address));

    // The dialog opened: the note at once, and again when the chain has answered.
    function opened(o) {
        openings.delete(o.slot);
        const turn = begin(o.slot, o), open = mine(o.group, o.address);
        if (!open.length && !owedTo(o.group, o.address).length) return;
        onItsWay(o.slot, lookedAt(o, turn, open));
    }
    function onItsWay(slot, read) {
        const reading = read.catch(() => false).finally(() => { if (openings.get(slot) === reading) openings.delete(slot); });
        openings.set(slot, reading);
    }
    // The page heard of a new block: a note on screen that holds an open one looks again, one look at a time. Not while the tab
    // is hidden, and not from the click until the button is given back.
    function newBlock() {
        if (asking || doc.visibilityState === 'hidden') return;
        for (const [slot, note] of drawn) {
            if (!openings.has(slot) && note.rows.some(r => r.state === 'open') && onScreen(slot) && !signingIn(doc.getElementById(slot))) onItsWay(slot, lookedAgain(slot, note));
        }
    }
    const onScreen = (slot) => { const el = doc.getElementById(slot), modal = el && el.closest('.modal'); return !!el && !(modal && modal.style.display === 'none'); };
    // The answer for the open ones of the note. Still open: the note stays as it is, so nothing is read out, unless the look
    // before got no answer. Closed, opened again, another account or node meanwhile: nothing is drawn. A stake that moved is
    // said with fresh amounts but is not over: the person did not ask, so the next press still stops once.
    async function lookedAgain(slot, { turn, of: { group, address } }) {
        const session = revision(), at = page(), from = node();
        const goes = () => latest(slot, turn) && session === revision() && at === page() && from === node() && onScreen(slot);
        const now = await results.state(address, group);
        if (!goes()) return false;
        const { rows: said } = drawn.get(slot), rows = said.map(r => (r.state === 'open' ? now.find(n => n.entry === r.entry) : r)).filter(Boolean);
        if (rows.length === said.length && rows.every((r, i) => r.state === said[i].state && (said[i].checked || !r.checked))) return false;
        const fresh = await freshFor(group, address, rows, refresh, false, () => false);
        if (!goes()) return false;
        const el = doc.getElementById(slot), inside = el.contains(doc.activeElement), nth = [...el.querySelectorAll('a')].indexOf(doc.activeElement);
        paint(slot, turn, rows, (r) => wordsOf(r, fresh, false, true));
        if (inside) keepFocus(el, nth);
        return false;
    }
    // The cursor was on a link of the note that was drawn again: on the link in its place now, or on the note.
    function keepFocus(el, nth) {
        const links = el.querySelectorAll('a'), a = links[nth] || links[0];
        if (!a) el.tabIndex = -1;
        (a || el).focus({ preventScroll: true });
    }
    // True when an earlier one is over and the stake was read again.
    async function lookedAt({ group, address, slot }, turn, open) {
        const session = revision(), words = (r) => wordsOf(r, true, false, true);
        paint(slot, turn, open.filter(x => !x.proven).map(entry => ({ entry, state: 'open', checked: true, block: entry.block, left: null })), words);
        const rows = [...await results.state(address, group), ...owedTo(group, address)];
        const used = group !== 'send' && rows.some(r => r.state === 'used'), fresh = await freshFor(group, address, rows);
        if (latest(slot, turn) && session === revision()) paint(slot, turn, rows, (r) => wordsOf(r, fresh, false, true));
        return used;
    }
    // A used one of the ledger moved the stake: true when the amounts were read again, and only then it is over.
    // form: read() was for the amounts of a form only. goes(): false when it will not be said, so that it is not over either.
    async function freshFor(group, address, rows, read = refresh, form = false, goes = () => true) {
        if (group !== 'ledger' || !rows.some(r => r.state === 'used')) return true;
        const fresh = await reread(address, read);
        if (fresh && goes()) {
            owed = form ? [...owed, ...rows.filter(r => r.state === 'used')] : owed.filter(r => !same(r.entry.address, address));
            results.finish(rows);
        }
        return fresh;
    }
    const reread = (address, read) => withinTime(Promise.resolve().then(() => read(address)), LIMIT_MS).then(x => x === true, () => false);
    const wordsOf = (r, fresh, pressed = false, keeps = false) => results.text(r.entry, { ...r, fresh, pressed, keeps });

    // The press: { attempt } for submitSignedTx (its option once), or null when nothing may be signed now; then the note, the
    // question or say(text) has said why. slot: the note; say: where a dialog without a note, or a stop, is told, with the links
    // to look at. refresh: as above, for a form with amounts of its own. form(address): true when it reads only those, because
    // the page that shows the others is not on screen.
    async function press({ group, address, what, hold = null, slot = null, button = null, say = () => {}, refresh: read = refresh, form = () => false }) {
        const attempt = (over = []) => watched(results.attempt({ group, address, what, over }));
        const own = form(address), due = () => (own ? [] : owedTo(group, address));
        if (!mine(group, address).length && !due().length) { repaint(); return attempt(); }   // what the opening said stays: it is said once
        const session = revision(), at = page(), from = node();
        let turn = slot && (drawn.get(slot) || begin(slot, { group, address }) && drawn.get(slot)).turn;
        // Closed, stopped, left, another account or another node: the answer of this press goes nowhere.
        const goes = () => {
            if (!latest(slot, turn) || at !== page() || (hold && hold.wanted && !hold.wanted())) return false;
            const why = session !== revision() ? ACCOUNT_CHANGED_TEXT : from !== node() ? CHECK_LATE_TEXT : '';
            if (why) say(why);
            return !why;
        };
        // Pressed while the opening, or a new block, still reads: its answer first, so what it says is not lost and new amounts are seen.
        if (openings.has(slot)) {
            const changed = await openings.get(slot);
            if (!goes() || changed) return null;
            if (!mine(group, address).length && !due().length) return attempt();
        }
        if (slot) turn = begin(slot, { group, address });
        const rows = [...await results.state(address, group, what), ...due()];
        const used = group !== 'send' && rows.some(r => r.state === 'used'), fresh = await freshFor(group, address, rows, read, own);
        if (!goes()) return null;
        const stop = used || rows.some(r => r.press === 'refuse'), asked = rows.filter(r => r.press === 'ask');
        const words = (r) => wordsOf(r, fresh, stop && r.state !== 'gone', !!slot);
        paint(slot, turn, rows, words);
        if (!slot && rows.length) say(rows.map(words).join(' '), rows.map(openLink).filter(Boolean));
        if (rows.length) show(button);   // the note above it may have pushed it out of the window
        if (stop) return null;
        if (!asked.length) return attempt();
        if (!(await ask(asked, hold, button)) || !goes()) return null;
        if (hold) hold.take();
        return attempt(asked.map(r => r.entry));
    }

    async function ask(rows, hold, button) {
        if (asking) return false;
        const first = rows.find(r => r.state === 'open') || rows[0], q = results.question(first.entry, first), b = button && doc.getElementById(button);
        const lines = [first, ...rows.filter(r => r !== first)].map(r => results.question(r.entry, r).body);
        asking = createConfirmDialog(doc, { title: q.title, confirmLabel: q.go, cancelLabel: q.back, plain: true, singleClicks: true });
        // Nothing is signed while the question is open, so the button is let go of; it gets the focus back.
        if (hold) hold.end();
        if (b) b.focus({ preventScroll: true });
        try { return await asking(lines, { link: openLink(first) }); } finally { asking = null; }
    }
    function show(button) {
        const b = button && doc.getElementById(button);
        if (b && b.scrollIntoView) b.scrollIntoView({ block: 'nearest' });
    }

    // A note about an open transaction leaves as soon as its result is known.
    function repaint() {
        for (const [slot, { turn, rows, words }] of drawn) {
            const kept = rows.filter(r => r.state !== 'open' || mineStill(r.entry));
            if (kept.length !== rows.length) paint(slot, turn, kept, words);
        }
    }
    const mineStill = (x) => !x.ended && ['send', 'ledger'].some(g => results.list(g).entries().includes(x));
    // The attempt as submitSignedTx takes it; every word of the tracker also brings the notes up to date.
    const watched = (once) => ({ entry: once.entry, wrap: (given) => {
        const x = once.wrap(given);
        return { ...x, onStage(name, model) { try { return x.onStage(name, model); } finally { repaint(); } } };
    } });

    // For Stake again (lib/restake-view.js), which reads the chain itself right after: ends what the final chain has answered,
    // and gives the words for it, or ''.
    async function settle(address) {
        if (!mine('ledger', address).length) return '';
        const rows = await results.state(address, 'ledger'), fresh = await freshFor('ledger', address, rows);
        repaint();
        return rows.filter(r => r.state !== 'open').map(r => wordsOf(r, fresh)).join(' ');
    }

    return { opened, newBlock, press, repaint, settle, close() { if (asking) asking.close(); } };
}
