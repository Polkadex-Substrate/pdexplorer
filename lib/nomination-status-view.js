// "Your validators": the nominator panel on the wallet dashboard and the
// account page. One row per nominated validator with its status this era,
// and the banners from lib/nomination-status.js. For the owner only: "Add or
// change validators" in the header (design 2026-11-27, 2.1 E1), always, with
// the capacity line from the chain quota under the title (NM-20), and "Change
// validators" on a banner (E2). Both open the validators editor through
// openEditor({ keep }); without it the banner falls back to openPicker(keep),
// the validators to keep prefilled and the problem ones shown removed. The model
// comes from GET /api/account/:address/staking-status, one call per account.
// Names come from the chain: everything printed goes through escapeHtml.
// Tested in test/nomination-status.test.js.

import { escapeHtml as esc } from './html-escape.js';
import { icon } from './ui-parts.js';
import { STAKE_COPY, stakeCopy } from './stake-plan.js';
import { readNominationsQuota } from './stake-choice-sync.js';
import { NOT_TAKING_COPY } from './nomination-status.js';
import { othersWords } from './other-account-words.js';

const HELP = '/help/staking-status';
const FLAG_TEXT = {
    leaving: 'Leaving', blocked: NOT_TAKING_COPY['BN-03'], commission100: '100% commission', offline: 'Offline', 'not-seen-yet': 'No heartbeat yet',
    disabled: 'Disabled', 'reported-offline': 'Reported offline', 'reported-offline-earlier': 'Reported offline earlier', slashed: 'Slashed recently'
};
const WARN = new Set(['leaving', 'commission100', 'offline', 'disabled', 'reported-offline', 'slashed']);
const short = (a) => { const s = String(a || ''); return s.length > 16 ? `${s.slice(0, 8)}...${s.slice(-6)}` : s; };

// The capacity line (NM-20, NM-20f) for the owner, only from a quota the chain gave; no fallback figure is ever shown.
function capacityHtml(n, quota) {
    const max = Number(quota);
    if (!Number.isInteger(max) || max <= 0) return '';
    const m = max - n;
    const [id, text] = m > 0 ? ['NM-20', stakeCopy('NM-20', { n, max, m })] : ['NM-20f', stakeCopy('NM-20f', { n, max })];
    return `<p class="ui-caption nom-capacity" data-sc="${id}">${esc(text)}</p>`;
}

export function renderNominationStatus(model, { helpIcon, canChange = false, quota = null, title = 'Your validators', own = true } = {}) {
    if (!model || !model.nominating) return '';
    const say = (t) => esc(own ? t : othersWords(t));
    const help = typeof helpIcon === 'function' ? helpIcon : () => '';
    const banners = (model.banners || []).map(b => `<div class="nom-banner nom-banner-${esc(b.kind)}" role="status">`
        + `<b>${say(b.title)}</b> <span>${say(b.text)}</span>`
        + (canChange && b.action === 'change' ? ` <button type="button" class="ui-action" data-nom-action="change" data-banner="${esc(b.kind)}">${icon('bx-refresh')}Change validators</button>` : '')
        + '</div>').join('');
    const rows = (model.targets || []).map(t => {
        const badges = (t.flags || []).filter(f => FLAG_TEXT[f]).map(f => `<span class="balance-locks-badge ${WARN.has(f) ? 'balance-locks-orphan' : 'balance-locks-unknown'}">${esc(FLAG_TEXT[f])}</span>`).join(' ');
        return `<tr><td><a href="/validator/${encodeURIComponent(t.address)}" class="item-link">${esc(t.name || short(t.address))}</a></td>`
            + `<td>${esc(t.label)} ${badges}</td><td>${(t.notes || []).map(say).join(' ')}</td></tr>`;
    }).join('');
    const note = model.offline && model.offline.source === 'none' ? `<p class="balance-locks-note">${esc(model.offline.note)}</p>` : '';
    return '<div class="list-container glass nom-status">'
        + `<div class="list-header"><div class="nom-head"><h2>${esc(title)} ${help('staking-status', 'Is my stake earning? What each status means')}</h2>`
        + (canChange ? capacityHtml((model.targets || []).length, quota) : '') + '</div>'
        + `<a href="${HELP}" class="item-link">What the statuses mean</a>`
        + (canChange ? `<button type="button" class="ui-action" data-nom-action="edit">${icon('bx-edit-alt')}${esc(STAKE_COPY['NM-01'])}</button>` : '') + '</div>'
        + banners + note
        + '<div class="balance-locks-table-wrap"><table class="data-table balance-locks-table">'
        + '<thead><tr><th class="table-th">Validator</th><th class="table-th">Status this era</th><th class="table-th">Notes</th></tr></thead>'
        + `<tbody>${rows}</tbody></table></div></div>`;
}

// opts.title and own: false: the heading, and the sentences without "you", on an account that is not the reader's own. opts.onModel(model): the answer, for the chips of the page.
const mounted = new WeakMap();
export async function mountNominationStatus(el, address, opts = {}) {
    const { fetchJson, helpIcon, canChange, openPicker, openEditor, api, title, own, onModel } = opts;
    if (!el || !address || typeof fetchJson !== 'function') return;
    try {
        const model = await fetchJson(`/api/account/${encodeURIComponent(address)}/staking-status`);
        if (el.isConnected === false) return;
        const editor = typeof openEditor === 'function';
        const can = typeof canChange === 'function' && !!canChange() && (editor || typeof openPicker === 'function');
        // The chain's nominations quota, read once per draw for the owner; a read that fails (or falls back) shows no line.
        const quota = can && typeof api === 'function' ? await readNominationsQuota(api(), { warn: (m) => { throw new Error(m); } }).catch(() => null) : null;
        if (el.isConnected === false) return;
        el.innerHTML = renderNominationStatus(model, { helpIcon, canChange: can, quota, title, own });
        if (typeof onModel === 'function') onModel(model);
        const first = !mounted.has(el);
        mounted.set(el, model);
        if (!first || typeof el.addEventListener !== 'function' || (!editor && typeof openPicker !== 'function')) return;
        el.addEventListener('click', (e) => {
            const b = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-nom-action]') : null;
            const action = b ? b.getAttribute('data-nom-action') : null;
            if (action === 'edit' && editor) return openEditor({});
            if (action !== 'change') return;
            const m = mounted.get(el);
            const banner = m && (m.banners || []).find(x => x.kind === b.getAttribute('data-banner'));
            if (banner && editor) openEditor({ keep: banner.keep.slice() });
            else if (banner) openPicker(banner.keep.slice());
        });
    } catch (_) {
        // The locks panel already explains the stake; an empty slot is enough.
        if (el.isConnected !== false) el.innerHTML = '';
    }
}
