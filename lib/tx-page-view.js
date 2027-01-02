// The transaction page (/tx/<block>/<hash>) as markup, from what lib/tx-page-model.js says. No request and no clock here:
// script.js reads the answer, hands it over and wires the page (wireTxPage once, wireTxNotFound after each not found card).
//
// Every state starts with the link back (pageBackHtml), then the page head, then one card. Every text of the model is plain
// text, also names and asset symbols somebody else chose: each one is escaped here, and a name stands above its address,
// never instead of it. docs/design-standards.md, "Summary list", says how another page does the same.

import { escapeHtml as esc } from './html-escape.js';
import { icon, chipHtml, panelHtml, linePanelHtml, pageHeadHtml, copyBtnHtml, showCopied, stateHtml, loadFailedHtml } from './ui-parts.js';
import { pageBackHtml } from './close-control.js';
import { renderCallHtml } from './call-args-format.js';
import { oneDirection } from './tx-page-model.js';
import { olderTransactions } from './search-page.js';

const CHIP = { green: 'is-positive', red: 'is-error', amber: 'is-wait', neutral: 'is-neutral' };
const GLYPH = { check: 'bx-check', x: 'bx-x', warning: 'bx-error', clock: 'bx-time-five', info: 'bx-info-circle', lock: 'bx-lock-alt' };
const PANEL = { red: ['is-error', 'bx-error-circle'], amber: ['is-warn', 'bx-error'], blue: ['is-info', 'bx-info-circle'], neutral: ['', 'bx-info-circle'] };
const FIRST = 10;   // the actions of a batch shown at once
const COPY_FAILED = 'Could not copy. Select the text and copy it.';
export const TX_NOT_FOUND_SEO = { title: 'Transaction not found - Polkadex Explorer', description: 'There is no such transaction at this address.', noindex: true };
const NOT_FAILED = 'Not found does not mean failed. Check the account before you send again.';

const chip = (c) => chipHtml(CHIP[c.tone], GLYPH[c.icon], c.text, esc);
const cut = (text, head, tail) => { const t = String(text ?? ''); return t.length > head + tail + 1 ? `${t.slice(0, head)}…${t.slice(-tail)}` : t; };
const grouped = (block) => (/^\d+$/.test(String(block)) ? String(block).replace(/\B(?=(\d{3})+$)/g, ',') : String(block ?? ''));
const note = (text) => (text ? `<span class="ui-caption tx-note">${esc(text)}</span>` : '');
const figure = (amount) => `<span class="tx-figure">${esc(amount.text)}</span>`;
const copyLine = (inner, copy) => (copy ? `<span class="tx-copyline" data-copy="${esc(copy.text)}">${inner}${copyBtnHtml(copy.label)}</span>` : inner);
const hashCode = (full, short) => `<code class="address-cell"${short === full ? '' : ` title="${esc(full)}"`}>${esc(short)}</code>`;
const accountHtml = (a, copy) => (a.name ? `<bdi class="tx-name">${esc(a.name)}</bdi>` : '')
    + copyLine(`<a href="/account/${esc(encodeURIComponent(a.address))}" class="item-link address-cell">${esc(a.address)}</a>`, copy);

// ── a list of facts: table.ui-kv with row headers ──

const VALUE = {
    amount: (r) => figure(r.value),
    address: (r) => accountHtml(r.value, r.copy),
    hash: (r) => copyLine(hashCode(r.value.full, r.value.short), r.copy),
    action: (r) => `<span class="tx-name">${esc(r.value.title)}</span>${note(r.value.sentence)}`,
    block: (r) => `<a href="/block/${esc(encodeURIComponent(r.value.number))}" class="item-link is-inline tx-link">${esc(r.value.text)}</a>`,
    text: (r) => (r.id === 'call' ? `<code class="ui-code">${esc(r.value)}</code>` : esc(r.value))
};
const line = (label, inner) => `<tr><th scope="row">${esc(label)}</th><td>${inner}</td></tr>`;
const rowHtml = (r) => line(r.label, (VALUE[r.kind] || VALUE.text)(r) + note(r.note));
const listHtml = (body) => `<div class="ui-kv-wrap"><table class="ui-kv tx-kv">${body}</table></div>`;

// several: more than one action failed, so the panel cannot give the reason of each.
function actionHtml(r, several) {
    const v = r.value, side = (word, name, a) => (a ? `<span class="tx-line ui-quiet">${word}</span>${accountHtml(a, { text: a.address, label: `Copy ${name} address of action ${r.n}` })}` : '');
    return line(r.label, `${chip(r.chip)}<span class="tx-line${v.amount ? ' tx-figure' : ''}">${esc(v.title)}</span>`
        + side('from', 'sender', v.from) + side('to', 'recipient', v.to) + note(r.note) + (several ? note(r.reason) + chainErrorHtml(r.chainError, 'span') : ''));
}
const chainErrorHtml = (name, tag) => (name ? `<${tag}${tag === 'span' ? ' class="ui-caption tx-note"' : ''}>Chain error: <code class="ui-code">${esc(name)}</code></${tag}>` : '');

// The first actions, then a button with the rest under it: it stays where it is when it is pressed, and so does the focus.
function batchHtml(batch) {
    if (!batch) return '';
    const several = batch.rows.filter(r => r.reason).length > 1, draw = (r) => actionHtml(r, several);
    const first = batch.rows.slice(0, FIRST), rest = batch.rows.slice(FIRST);
    const all = `Show all ${batch.total.toLocaleString('en-US')} actions`;
    return `<tbody>${first.map(draw).join('')}</tbody>` + (rest.length
        ? `<tbody><tr class="tx-more"><td colspan="2"><button type="button" class="validate-secondary" data-tx-all="${esc(all)}" aria-expanded="false" aria-controls="tx-rest">${esc(all)}</button></td></tr></tbody>`
            + `<tbody id="tx-rest" hidden>${rest.map(draw).join('')}</tbody>` : '');
}

// ── the page ──

const page = (back, head, card) => pageBackHtml({ parent: 'transactions', text: 'All transactions', depth: back }) + head + card
    + '<p class="sr-only" role="status" data-tx-said></p>';
const card = (inner) => `<div class="list-container glass">${inner}</div>`;
const askedFor = (hash) => copyLine(hashCode(String(hash ?? ''), cut(hash, 10, 8)), { text: String(hash ?? ''), label: 'Copy transaction hash' });
const plainHead = (title, hash, block) => pageHeadHtml({ title, esc, meta: hash === undefined ? [] : [askedFor(hash), ...(block === undefined ? [] : [`Block ${esc(grouped(block))}`])] });
const disclosure = (id, summary, inner) => `<details class="ui-disclosure" id="${id}"><summary>${esc(summary)}</summary>${inner}</details>`;
const section = (id, title, inner, hidden = false) => `<section class="ui-section" aria-labelledby="${id}"><h2 class="ui-section-title${hidden ? ' sr-only' : ''}" id="${id}">${esc(title)}</h2>${inner}</section>`;

// Without a hash: as index.html holds it, for the time before the scripts know the address.
export function txLoadingHtml({ hash, block, depth }) {
    return page(depth, plainHead('Transaction', hash, block), card(stateHtml('loading', 'Loading transaction…', { roomy: true, esc })));
}

// answer: for the call, the events and the raw data; json(value): the tree of script.js; time(ms): the reader's own time.
export function txPageHtml(m, { answer, json, time, depth }) {
    const when = m.meta.time === null ? '' : time(m.meta.time), names = answer.names || {}, trees = answer.eventTrees || [];
    // A name is chosen by its owner: in a call too, the address stays beside it.
    const ctx = { nameOf: (a) => (Object.hasOwn(names, a) && typeof names[a] === 'string' ? `${oneDirection(names[a])} (${cut(a, 6, 5)})` : null) };
    const f = m.finality, p = m.panel;
    const head = pageHeadHtml({ title: m.title, esc, meta: [when, m.meta.blockText].filter(Boolean).map(esc),
        titleExtra: chip(m.chip) + (f ? chip(f.chip) : '') + (f && f.line ? `<span class="ui-caption tx-final">${esc(f.line)}</span>` : '') });
    const panel = p ? panelHtml(...PANEL[p.tone], p.sentences.map(s => `<p>${esc(s)}</p>`).join('') + chainErrorHtml(p.chainError, 'p'), { title: p.title, esc }) : '';
    const fixed = m.correction ? linePanelHtml(...PANEL.blue, esc(m.correction)) : '';
    const events = m.eventCount === null ? '<p class="ui-lede">The events of this transaction are not at hand.</p>'
        : trees.map(t => renderCallHtml(t, ctx, { raw: false })).join('') || '<p class="ui-lede">No events.</p>';
    return page(depth, head, card(
        section('tx-sum', 'Summary', panel + fixed + listHtml(`${batchHtml(m.batch)}<tbody>${m.rows.map(rowHtml).join('')}</tbody>`), true)
        + (m.showCall ? section('tx-asked', 'What was requested', renderCallHtml(answer.call, ctx, { raw: false })) : '')
        + section('tx-tech', 'Technical details', '<p class="ui-section-caption">The call, every event and the raw data, as the chain recorded them.</p>'
            + listHtml(`<tbody>${m.technical.map(rowHtml).join('')}</tbody>`)
            + disclosure('call', 'Call and arguments', renderCallHtml(answer.call, ctx) || '<p class="ui-lede">The call could not be read.</p>')
            + disclosure('events', m.eventCount === null ? 'Events' : `Events (${m.eventCount.toLocaleString('en-US')})`, events)
            + disclosure('raw', 'Raw data (JSON)', `<div class="json-container">${json({ hash: answer.hash, signer: answer.from, method: answer.event, extrinsic: answer.extrinsic, events: answer.events })}</div>`))));
}

// The result cannot be read: the node dropped the data of that block. Any other failure: an empty place for renderApiError.
export function txFailedHtml({ hash, block, depth, unread }) {
    return page(depth, plainHead('Transaction', hash, block), unread ? loadFailedHtml({ title: 'Couldn\'t read the result', esc, retryId: 'tx-retry',
        detail: `The node no longer keeps the data of block #${grouped(block)}, so the explorer cannot say whether this transaction succeeded.` }) : card('<div data-tx-error></div>'));
}

// Why there is no transaction, and the one useful way on:
//   1. an event id: its block, where the event lives.
//   2. not a hash (hand-edited or cut short): the search, with what was typed.
//   3. not in the block (the server also tried two either side): ask the server which block holds it.
const missing = (hash, badHash) => (!badHash ? 'block' : /^event-/i.test(String(hash)) ? 'event' : 'hash');
export function txNotFoundHtml({ hash, block, badHash, depth }) {
    const at = esc(grouped(block)), why = missing(hash, badHash);
    const [title, body, glyph, word] = {
        event: ['An event, not a transaction', 'Events are listed in their block.', 'bx-cube', `View block #${at}`],
        hash: ['Not a transaction hash', 'A transaction hash has 64 characters (0 to 9, a to f), with or without 0x. Check the link.', 'bx-search', 'Search for it'],
        block: [`Not in block #${at}`, `This hash is not in block #${at} or the two blocks either side. The link may be old.`, 'bx-search', 'Find its block']
    }[why];
    return page(depth, plainHead('Transaction not found', hash), card(`<div class="ui-section"><h2 class="ui-section-title">${title}</h2>`
        + `<p class="ui-lede">${body}</p><p class="ui-lede">${NOT_FAILED}</p><div class="tx-actions">`
        + `<button type="button" id="tx-recover-btn" class="ui-action" data-busy-read>${icon(glyph)}${word}</button>`
        + (why === 'hash' ? '' : `<a href="/search?q=${esc(encodeURIComponent(hash || ''))}" class="validate-secondary">${icon('bx-search')}Search for this hash</a>`)
        + '</div><p id="tx-recover-status" class="ui-lede" role="status"></p></div>'));
}

// find(hash): the answer of /api/extrinsic-by-hash; go(path) opens a page of the explorer. stillHere(): the
// reader has not gone to another page. The card stays in the document then, so the card itself cannot tell.
export function wireTxNotFound(box, { hash, block, badHash, find, go, stillHere = () => true }) {
    const btn = box.querySelector('#tx-recover-btn'), status = box.querySelector('#tx-recover-status'), doc = box.ownerDocument;
    const why = missing(hash, badHash), idle = btn.innerHTML;
    btn.addEventListener('click', async () => {
        if (why !== 'block') { go(why === 'event' ? 'block/' + block : 'search?q=' + encodeURIComponent(hash || '')); return; }
        const hadFocus = doc.activeElement === btn;
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.innerHTML = `${icon('bx-loader-alt bx-spin')}Searching…`;
        status.textContent = '';
        let said;
        try {
            const data = await find(hash);
            if (!btn.isConnected || !stillHere()) return;
            if (data.found && Number.isFinite(data.block)) {
                status.textContent = `Found in block #${grouped(data.block)}. Opening…`;
                go('tx/' + data.block + '/' + data.txHash);
                return;
            }
            const n = Number(data.scanned) || 200, unread = Number(data.unread) || 0, all = n + unread, older = olderTransactions(data.indexed, unread, 'from the sender\'s account page');
            said = older && older.whole ? older.text : `Not in ${all > n ? `${n.toLocaleString('en-US')} of ` : ''}the last ${all.toLocaleString('en-US')} blocks${all > n ? '; the others could not be read' : ''}. ${older ? older.text || 'Try again in a minute.' : 'Search for this hash also checks block hashes and loaded transfers.'}`;
        } catch (err) {
            said = err.status === 429 ? err.message : 'Search failed. Try again.';
        }
        status.textContent = said;
        btn.disabled = false;
        btn.setAttribute('aria-busy', 'false');
        btn.innerHTML = idle;
        if (hadFocus && (doc.activeElement === doc.body || doc.activeElement === btn)) btn.focus();
    });
}

// A new state of the page. What had the focus is gone: the link back gets it again, anything else gives it to the title
// (Try again). A step of the item pager is the pager's own to restore.
export function drawTxPage(box, html) {
    const at = box.contains(box.ownerDocument.activeElement) ? box.ownerDocument.activeElement : null;
    const target = !at || at.closest('.ui-pager') ? null : at.closest('.ui-page-back') ? '.ui-page-back' : 'h1';
    box.innerHTML = html;
    const el = target && box.querySelector(target);
    if (!el) return;
    if (target === 'h1') el.tabIndex = -1;
    el.focus({ preventScroll: true });
}

// A click on a copy button copies what its line holds ([data-copy]); said: the status line of the page. Also for the account page.
export async function copyHeld(e, said, { write, wait = (fn) => setTimeout(fn, 1500) }) {
    const btn = e.target.closest('.js-copy-address'), holder = btn && btn.closest('[data-copy]');
    if (!holder) return;
    said.textContent = '';
    try { await write(holder.getAttribute('data-copy')); } catch (err) { said.textContent = COPY_FAILED; btn.title = COPY_FAILED; return; }
    btn.removeAttribute('title');
    wait(showCopied(btn, said));
}

// The clicks of the page, once: copy buttons and "Show all". write(text): a promise of the clipboard.
export function wireTxPage(box, { write, wait }) {
    box.addEventListener('click', async (e) => {
        const more = e.target.closest('[data-tx-all]');
        if (more) {
            const open = more.getAttribute('aria-expanded') !== 'true';
            more.setAttribute('aria-expanded', String(open));
            more.textContent = open ? `Show only the first ${FIRST} actions` : more.getAttribute('data-tx-all');
            box.querySelector('#tx-rest').hidden = !open;
            return;
        }
        await copyHeld(e, box.querySelector('[data-tx-said]'), { write, wait });
    });
}

// A link that ends in the name of a closed part (call, events, raw) opens it. The element, or null when it is not on the
// page on screen: the last transaction stays in the document after the reader has left it.
export function shownAnchor(doc, id) {
    const el = id ? doc.getElementById(id) : null, at = el && el.closest('.page-section');
    if (!el || (at && at.style.display === 'none')) return null;
    if (el.tagName === 'DETAILS') el.open = true;
    return el;
}
