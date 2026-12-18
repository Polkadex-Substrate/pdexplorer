// /validate/payouts, "Set up automatic payouts" (spec cto-team/design/payouts-197-199-spec.md, section 3): the page. One card with six
// numbered steps. The page builds the payout bot's config file in the browser from the stashes the person picks or types; it signs
// nothing, sends nothing and has no field for a key, a seed or a password. Logic and copy: lib/payout-guide.js; the file text:
// lib/payout-bot-config.js. The one chain read (is a stash bonded, is it validating) goes through the api the page already holds,
// and only when the connection is up; nothing typed here reaches the explorer's server.
//
// d: { esc, shortAddr, account ({ status, address }), getAccounts() (the wallet's accounts, or null), waitApi() (the connected api, or
//      null), getApi() (the api if already up, else null), isSame, readChain (tests; else lib/stashes-chain.js), clipboard, Blob, URL,
//      setTimer (the page's clock, for the 2 s "Copied" and the URL release) }
// Tested in test/payout-guide-view.test.js.

import { icon, chipHtml, linePanelHtml } from './ui-parts.js';
import { readStashChain } from './stashes-chain.js';
import { CONFIG_FILE_NAME } from './payout-bot-config.js';
import { GUIDE, guideModel, checkNotes, readStashChecks, dockerCommands, nodeCommands, convertedLine } from './payout-guide.js';

const current = new WeakMap();

// The validator stashes of the wallet's accounts, as { stash, name }: the same chain read as My stashes, rows that validate.
export async function loadValidatorStashes({ accounts = [], api, readChain = readStashChain, isSame = (a, b) => a === b } = {}) {
    const list = (accounts || []).filter(a => a && a.address);
    if (!list.length) return [];
    const res = await readChain(api, { accounts: list.map(a => String(a.address)), isSame });
    return ((res && res.rows) || []).filter(r => r && !r.failed && r.kind === 'validator').map((r) => {
        const acc = list.find(a => isSame(String(a.address), String(r.account || r.stash)));
        return { stash: String(r.stash), name: acc && acc.name ? String(acc.name) : '' };
    });
}

const step = (esc, n, title, body) => `<section class="validate-guide-step" id="payout-guide-step-${n}" aria-labelledby="payout-guide-step-${n}-title">`
    + `<h3 class="validate-guide-h3" id="payout-guide-step-${n}-title"><span class="ui-step is-open">${n}</span> ${esc(title)}</h3>${body}</section>`;
const cmdBlock = (esc, id, title, text) => `<div class="validate-cmd" role="group" aria-label="${esc(title)}"><pre class="validate-cmd-pre mono" id="${id}" tabindex="0"><code>${esc(text)}</code></pre>`
    + `<button type="button" class="validate-text-btn" data-copy="${id}" aria-label="Copy: ${esc(title)}" aria-live="polite">${icon('bx-copy')} <span class="payout-guide-btn-text">${esc(GUIDE.copy)}</span></button></div>`;

function skeleton(esc) {
    return `<a href="/validate" class="validate-back" data-spa-link="true">${icon('bx-chevron-left')}Validate</a>`
        + '<div class="list-container glass validate-guide ui-hairline payout-guide">'
        + `<div class="list-header validate-card-head"><span class="ui-tile is-violet" aria-hidden="true">${icon('bx-bot')}</span><h2>${esc(GUIDE.title)}</h2></div>`
        + '<div class="validate-body">'
        + `<p>${esc(GUIDE.lead)}</p>`
        + linePanelHtml('is-info', 'bx-shield-quarter', esc(GUIDE.trust))
        + step(esc, 1, GUIDE.step1,
            '<div id="payout-guide-wallet"></div>'
            + `<label for="payout-guide-stashes" class="validate-label">${esc(GUIDE.addStashes)}</label>`
            + '<textarea id="payout-guide-stashes" class="validate-keys-input mono" rows="4" data-input-kind="address-list" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="payout-guide-stashes-hint"></textarea>'
            + `<p id="payout-guide-stashes-hint" class="validate-helper">${esc(GUIDE.addHint)}</p>`
            + '<div id="payout-guide-feedback" aria-live="polite"></div>')
        + step(esc, 2, GUIDE.step2,
            `<p>${esc(GUIDE.step2Body)}</p>`
            + `<label for="payout-guide-fee" class="validate-label">${esc(GUIDE.feeLabel)}</label>`
            + '<input id="payout-guide-fee" type="text" class="mono" data-input-kind="address" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="payout-guide-fee-hint payout-guide-fee-msg">'
            + `<p id="payout-guide-fee-hint" class="validate-helper">${esc(GUIDE.feeHint)}</p>`
            + '<p id="payout-guide-fee-msg" class="validate-msg" aria-live="polite"></p>')
        + step(esc, 3, GUIDE.step3, `<p>${esc(GUIDE.step3Body)}</p>`)
        + step(esc, 4, GUIDE.step4,
            '<div id="payout-guide-file-slot"></div>'
            + '<div class="payout-guide-actions">'
            + `<button type="button" id="payout-guide-copy" class="validate-secondary" disabled aria-live="polite">${icon('bx-copy')} <span class="payout-guide-btn-text">${esc(GUIDE.copy)}</span></button>`
            + `<button type="button" id="payout-guide-download" class="validate-primary" disabled>${esc(GUIDE.download)}</button></div>`
            + '<p id="payout-guide-copy-msg" class="validate-msg" aria-live="polite"></p>'
            + `<p>${esc(GUIDE.step4Body)}</p>`)
        + step(esc, 5, GUIDE.step5,
            '<h4 class="validate-guide-h4">Docker</h4>' + cmdBlock(esc, 'payout-guide-cmd-docker', 'Start the bot with Docker', dockerCommands())
            + '<h4 class="validate-guide-h4">Node 22</h4>' + cmdBlock(esc, 'payout-guide-cmd-node', 'Start the bot with Node 22', nodeCommands())
            + '<p id="payout-guide-cmd-msg" class="validate-msg" aria-live="polite"></p>')
        + step(esc, 6, GUIDE.step6, `<p>${esc(GUIDE.step6Body)}</p>`)
        + `<p><a href="/help/claiming-rewards" class="item-link" data-spa-link="true">${esc(GUIDE.footLink)}</a></p>`
        + '</div></div>';
}

export async function mountPayoutGuide(el, d) {
    if (!el) return;
    const token = {};
    current.set(el, token);
    const live = () => current.get(el) === token;
    const esc = d.esc;
    const doc = el.ownerDocument, view = doc.defaultView || globalThis;
    const same = typeof d.isSame === 'function' ? d.isSame : (a, b) => a === b;
    const short = typeof d.shortAddr === 'function' ? d.shortAddr : (a) => `${String(a).slice(0, 8)}...${String(a).slice(-6)}`;
    const timer = typeof d.setTimer === 'function' ? d.setTimer : () => null;   // the page's clock (script.js passes walletSections.timer); without one "Copied" stays until the file changes
    const q = (sel) => el.querySelector(sel);

    el.innerHTML = skeleton(esc);
    const st = { copied: null, wallet: [], walletKnown: false, text: '', fee: '', checks: {}, attempted: new Set(), checkFailed: false, busy: false, model: null };

    const entryNotes = (address) => { const n = checkNotes(st.checks[address]); return { chip: n.chip ? chipHtml('is-wait', 'bx-time-five', n.chip, esc) : '', note: n.note ? linePanelHtml(n.tone === 'info' ? 'is-info' : 'is-warn', n.tone === 'info' ? 'bx-info-circle' : 'bx-error', esc(n.note)) : '' }; };

    function paintWallet() {
        const slot = q('#payout-guide-wallet');
        if (!st.walletKnown) { slot.innerHTML = ''; return; }
        if (!st.wallet.length) { slot.innerHTML = `<p class="validate-helper">${esc(GUIDE.noValidatorStash)}</p>`; return; }
        slot.innerHTML = '<ul class="payout-guide-list">' + st.wallet.map((w, i) => {
            const n = entryNotes(w.stash);
            return `<li><input type="checkbox" id="payout-guide-stash-${i}" data-stash="${esc(w.stash)}"${w.on ? ' checked' : ''}> `
                + `<label for="payout-guide-stash-${i}">${w.name ? `${esc(w.name)} ` : ''}<span class="mono">${esc(short(w.stash))}</span></label> ${n.chip}${n.note}</li>`;
        }).join('') + '</ul>';
    }

    function paint() {
        const model = guideModel({ wallet: st.wallet.filter(w => w.on).map(w => w.stash), text: st.text, fee: st.fee });
        st.model = model;
        const wallet = new Set(st.wallet.map(w => w.stash));
        // feedback under the textarea
        let f = '';
        for (const i of model.invalid) f += `<p class="validate-msg is-error payout-guide-invalid">${icon('bx-error-circle')} ${esc(i.text)}</p>`;
        if (model.tooMany) f += `<p class="validate-msg is-error payout-guide-toomany">${icon('bx-error-circle')} ${esc(GUIDE.tooMany)}</p>`;
        for (const c of model.converted) f += linePanelHtml('is-info payout-guide-converted', 'bx-info-circle', esc(convertedLine(c.address)));
        if (model.duplicatesLine) f += `<p class="validate-helper payout-guide-duplicates">${esc(model.duplicatesLine)}</p>`;
        const typed = model.entries.filter(e => !wallet.has(e.address)).map(e => ({ e, n: entryNotes(e.address) })).filter(x => x.n.chip || x.n.note);
        if (typed.length) f += '<ul class="payout-guide-list">' + typed.map(x => `<li><span class="mono">${esc(short(x.e.address))}</span> ${x.n.chip}${x.n.note}</li>`).join('') + '</ul>';
        if (st.checkFailed && model.entries.length) f += `<p class="validate-helper payout-guide-chaindown">${esc(GUIDE.chainDown)}</p>`;
        if (model.countLine) f += `<p class="validate-msg is-ok payout-guide-count">${icon('bx-check-circle')} ${esc(model.countLine)}</p>`;
        q('#payout-guide-feedback').innerHTML = f;
        // wallet notes follow the chain checks
        if (st.walletKnown && st.wallet.length) paintWalletNotes();
        // the fee address
        const msg = q('#payout-guide-fee-msg'), fee = model.fee, input = q('#payout-guide-fee');
        msg.className = 'validate-msg' + (fee.problem ? ' is-error' : '');
        msg.innerHTML = fee.problem ? `${icon('bx-error-circle')} ${esc(fee.text)}` : (fee.note ? esc(fee.note) : '');
        if (fee.problem) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
        // the file
        q('#payout-guide-file-slot').innerHTML = model.fileText
            ? `<div class="validate-cmd"><pre class="validate-cmd-pre mono" id="payout-guide-config" tabindex="0"><code>${esc(model.fileText)}</code></pre></div>`
            : (model.tooMany ? '' : `<p class="validate-helper">${esc(GUIDE.emptyFile)}</p>`);
        // "Copied" describes one file text: a changed file reads Copy again
        if (st.copied !== null && st.copied !== model.fileText) { q('#payout-guide-copy .payout-guide-btn-text').textContent = GUIDE.copy; st.copied = null; }
        q('#payout-guide-copy').disabled = !model.fileText;
        q('#payout-guide-download').disabled = !model.fileText;
    }
    // Only the notes of the wallet rows change when a chain check lands; the checkboxes stay as they are.
    function paintWalletNotes() {
        const items = el.querySelectorAll('#payout-guide-wallet li');
        st.wallet.forEach((w, i) => {
            const li = items[i];
            if (!li) return;
            for (const n of Array.from(li.querySelectorAll('.ui-chip, .ui-panel'))) n.remove();
            const n = entryNotes(w.stash);
            li.insertAdjacentHTML('beforeend', n.chip + n.note);
        });
    }

    // The chain checks: only through the api the page already holds, only for addresses not tried yet.
    async function refreshChecks() {
        if (st.busy) return;
        st.busy = true;
        try {
            for (let guard = 0; guard < 8 && live(); guard++) {
                const api = typeof d.getApi === 'function' ? d.getApi() : null;
                if (!api || !st.model) return;
                const missing = st.model.entries.map(e => e.address).filter(a => !st.attempted.has(a));
                if (!missing.length) return;
                missing.forEach(a => st.attempted.add(a));
                const r = await readStashChecks(api, missing);
                if (!live()) return;
                if (r === null) st.checkFailed = true; else { Object.assign(st.checks, r); st.checkFailed = false; }
                paint();
            }
        } finally { st.busy = false; }
    }

    const copyText = async (btn, text, msg) => {
        const clip = d.clipboard || (view.navigator && view.navigator.clipboard) || (globalThis.navigator && globalThis.navigator.clipboard);
        const label = btn.querySelector('.payout-guide-btn-text');
        msg.textContent = '';
        try {
            await clip.writeText(text);
            if (!live()) return;
            label.textContent = GUIDE.copied;
            if (btn.id === 'payout-guide-copy') st.copied = text;
            timer(() => { if (live()) { label.textContent = GUIDE.copy; if (btn.id === 'payout-guide-copy') st.copied = null; } }, 2000);
        } catch (e) { if (live()) msg.textContent = GUIDE.copyFailed; }
    };

    q('#payout-guide-stashes').addEventListener('input', (e) => { st.text = e.target.value; paint(); refreshChecks(); });
    q('#payout-guide-fee').addEventListener('input', (e) => { st.fee = e.target.value; paint(); });
    q('#payout-guide-wallet').addEventListener('change', (e) => {
        const box = e.target;
        const w = box && box.getAttribute && st.wallet.find(x => x.stash === box.getAttribute('data-stash'));
        if (!w) return;
        w.on = !!box.checked;
        paint();
    });
    q('#payout-guide-copy').addEventListener('click', () => { if (st.model && st.model.fileText) copyText(q('#payout-guide-copy'), st.model.fileText, q('#payout-guide-copy-msg')); });
    for (const b of el.querySelectorAll('[data-copy]')) {
        b.addEventListener('click', () => copyText(b, q('#' + b.getAttribute('data-copy')).textContent, q('#payout-guide-cmd-msg')));
    }
    q('#payout-guide-download').addEventListener('click', () => {
        if (!st.model || !st.model.fileText) return;
        const BlobCtor = d.Blob || view.Blob || globalThis.Blob, urlApi = d.URL || view.URL || globalThis.URL;
        const url = urlApi.createObjectURL(new BlobCtor([st.model.fileText], { type: 'application/json' }));
        const a = doc.createElement('a');
        a.setAttribute('href', url);
        a.setAttribute('download', CONFIG_FILE_NAME);
        a.hidden = true;
        doc.body.appendChild(a);
        a.click();
        a.remove();
        timer(() => urlApi.revokeObjectURL(url), 1000);
    });

    paint();

    // The wallet's validator stashes, when a wallet is connected and the chain connection comes up.
    const acct = d.account;
    if (acct && acct.status === 'connected' && acct.address) {
        try {
            const accounts = (typeof d.getAccounts === 'function' ? await d.getAccounts() : null) || [{ address: acct.address, name: '' }];
            const api = typeof d.waitApi === 'function' ? await d.waitApi() : null;
            if (!live() || !api) return;
            const rows = await loadValidatorStashes({ accounts, api, readChain: d.readChain, isSame: same });
            if (!live()) return;
            st.wallet = rows.map(r => ({ ...r, on: true }));
            st.walletKnown = true;
            paintWallet();
            paint();
            await refreshChecks();
        } catch (e) { /* the wallet read failed: the typed list still works */ }
    }
}
