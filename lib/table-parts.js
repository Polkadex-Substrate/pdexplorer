// The markup of the one table every list uses (makeTable in script.js; nav pages spec 2026-12-24, section 1.3): the filter
// bar, the headings, the rows, the line of counts and the paging, as pure strings, and the focus kept over a redraw.
// The sort, filter and paging state stay in makeTable.
//
// plain (makeTable's stacked: false) is the table as it was before the phone layout; test/snapshots/s11-maketable-plain.json
// pins it byte for byte. No list uses it.

import { escapeHtml as esc } from './html-escape.js';

const count = (n) => Number(n).toLocaleString('en-US');

// ── sorting ──

// What a column's two directions are called, ascending first. A column may name its own (sortWords); else dates run
// oldest to newest, figures low to high and words A to Z, judged by the first value the rows hold.
const FIGURE = /^[-+]?[\d,]*\.?\d+(\s*(PDEX|%))?$/i;
function sortWords(col, rows) {
    if (col.sortWords) return col.sortWords;
    if (/time|date/i.test(col.key)) return ['oldest first', 'newest first'];
    const row = rows.find(r => r[col.key] != null && r[col.key] !== '');
    const v = row && row[col.key];
    return typeof v === 'number' || typeof v === 'bigint' || (typeof v === 'string' && FIGURE.test(v)) ? ['low to high', 'high to low'] : ['A to Z', 'Z to A'];
}

// The phone's sort control: the headings are hidden there. One option per sortable column and direction; "Default order"
// is listed only while no sort is on, so the select never names an order the rows do not have.
function sortSelectHtml({ columns, rows, sortKey, sortDir }) {
    const now = columns.some(c => c.sort && c.key === sortKey) ? `${sortKey}:${sortDir}` : '';
    const options = columns.filter(c => c.sort).flatMap(c => {
        const words = sortWords(c, rows);
        return ['asc', 'desc'].map((dir, i) => [`${c.key}:${dir}`, `${c.label || c.key}, ${words[i]}`]);
    });
    if (!options.length) return '';
    if (!now) options.unshift(['', 'Default order']);
    return `<label class="table-sort"><span class="sr-only">Sort by</span><select class="table-sort-select">`
        + options.map(([v, l]) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(l)}</option>`).join('') + '</select></label>';
}
// A chosen option back to its column and direction.
export function parseSort(value) {
    const at = String(value).lastIndexOf(':');
    return at > 0 ? { key: value.slice(0, at), dir: value.slice(at + 1) } : { key: null, dir: 'asc' };
}

// ── the filter bar ──

const CLEAR = '<button type="button" class="table-filter-clear">Clear filters</button>';

// clearInBar: My Account keeps "Clear filters" where it was.
export function filterBarHtml({ columns, rows, colFilters, globalSearch, showGlobalSearch, sortKey, sortDir, plain = false, clearInBar = plain, filtered = false }) {
    const parts = [];
    if (showGlobalSearch && columns.some(c => c.searchable)) {
        parts.push(`<div class="table-filter-search">
                    <i class='bx bx-search'></i>
                    <input type="text" class="table-global-search" data-input-kind="search" placeholder="Search…" value="${esc(globalSearch)}" autocomplete="off">
                </div>`);
    }
    for (const col of columns.filter(c => c.filter)) {
        const val = colFilters[col.key] || '';
        if (col.filter.type === 'text') {
            parts.push(`<input type="text" class="table-col-filter" data-input-kind="search" data-input-actions="compact" data-col="${esc(col.key)}" placeholder="${esc(col.filter.placeholder || col.label)}" value="${esc(val)}" autocomplete="off">`);
        } else if (col.filter.type === 'select') {
            const options = (col.filter.options || []).map(o => (typeof o === 'object' ? o : { value: o, label: o }))
                .map(o => `<option value="${esc(o.value)}" ${String(val) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`);
            parts.push(`<select class="table-col-filter" data-col="${esc(col.key)}"${plain ? '' : ` aria-label="${esc(col.label || col.key)}"`}><option value="">${esc(col.filter.all || `All ${col.label}`)}</option>${options.join('')}</select>`);
        }
    }
    const sort = plain ? '' : sortSelectHtml({ columns, rows, sortKey, sortDir });
    const alone = !parts.length;   // a table with nothing to filter: its bar holds the phone's sort control only
    if (clearInBar && filtered) parts.push(CLEAR);
    if (sort) parts.push(sort);
    return parts.length ? `<div class="table-filter-bar${alone ? ' is-sort-only' : ''}">${parts.join('')}</div>` : '';
}

// ── the headings and the rows ──

const ARROW = { asc: 'bx-up-arrow-alt', desc: 'bx-down-arrow-alt', '': 'bx-sort' };
const ARIA = { asc: 'ascending', desc: 'descending', '': 'none' };
export function headRowHtml({ columns, sortKey, sortDir, plain = false }) {
    return columns.map(col => {
        const dir = sortKey === col.key ? sortDir : '';
        const cls = ['table-th', col.sort ? 'sortable' : '', dir ? 'sorted' : ''].filter(Boolean).join(' ');
        const label = esc(col.label || col.key), at = ` data-col="${esc(col.key)}"${col.title ? ` title="${esc(col.title)}"` : ''}`;
        if (!col.sort) return `<th class="${cls}"${at}>${label}</th>`;
        if (plain) return `<th class="${cls}"${at}>${label} <i class="bx ${ARROW[dir]}"></i></th>`;
        return `<th class="${cls}"${at} aria-sort="${ARIA[dir]}"><button type="button" class="table-sort-btn">${label}<i class="bx ${ARROW[dir]}" aria-hidden="true"></i></button></th>`;
    }).join('');
}

// On a phone each row is a small card: a cell carries its column's label, and the first column leads unless a column
// names its own cell ('is-lead', 'is-tag', 'is-end').
export function bodyRowsHtml({ columns, rows, rowClass = null, plain = false, emptyText = '' }) {
    if (!rows.length) return `<tr><td colspan="${columns.length}" class="table-empty-row">${esc(emptyText)}</td></tr>`;
    const lead = !columns.some(c => c.cell);
    const open = columns.map((col, i) => {
        if (plain) return '<td>';
        const cls = lead && i === 0 ? 'is-lead' : col.cell;
        return `<td${cls ? ` class="${cls}"` : ''} data-label="${esc(col.label || col.key)}">`;
    });
    return rows.map(row => {
        const rc = rowClass ? rowClass(row) : '';
        return `<tr${rc ? ` class="${rc}"` : ''}>` + columns.map((col, i) => open[i] + (col.format ? col.format(row) : esc(row[col.key])) + '</td>').join('') + '</tr>';
    }).join('');
}

// ── the line of counts, "Show more" and the page numbers ──

// first and last are null when every row that matches is drawn.
export function summaryHtml({ first = null, last = null, matched, total, suffix, clear = false }) {
    const from = matched !== total && first != null ? ` <span class="table-summary-muted">(filtered from ${count(total)})</span>` : '';
    const words = first != null ? `Showing <strong>${count(first)} to ${count(last)}</strong> of ${count(matched)} ${esc(suffix)}${from}`
        : matched !== total ? `Showing <strong>${count(matched)}</strong> of ${count(total)} ${esc(suffix)}` : `${count(total)} ${esc(suffix)}`;
    return clear ? `<div class="table-summary has-clear">${CLEAR}<span>${words}</span></div>` : `<div class="table-summary">${words}</div>`;
}

export function showMoreHtml(step, remaining) {
    return `<div class="table-showmore">
                        <button type="button" class="table-showmore-btn">Show ${count(step)} more
                            <span class="table-showmore-remaining">(${count(remaining)} remaining)</span>
                        </button>
                    </div>`;
}

// "Prev 1 … 4 5 6 … 23 Next": the first page, the last and two each side of the current one, so the strip stays short.
export function paginationHtml(current, totalPages) {
    if (totalPages <= 1) return '';
    const wanted = new Set([1, totalPages, current, current - 1, current + 1, current - 2, current + 2]);
    const list = [...wanted].filter(p => p >= 1 && p <= totalPages).sort((a, b) => a - b);
    const step = (label, to, off) => `<button type="button" class="table-pagebtn" data-page="${to}"${off ? ' disabled' : ''}>${label}</button>`;
    const parts = [step('Prev', current - 1, current === 1)];
    let last = 0;
    for (const p of list) {
        if (last && p - last > 1) parts.push('<span class="table-pageellipsis">…</span>');
        parts.push(`<button type="button" class="table-pagebtn${p === current ? ' active' : ''}" data-page="${p}"${p === current ? ' aria-current="page"' : ''}>${p}</button>`);
        last = p;
    }
    parts.push(step('Next', current + 1, current === totalPages));
    return `<nav class="table-pagination" aria-label="Pages">${parts.join('')}</nav>`;
}

// ── the focus over a redraw ──

// The table is drawn again on a key press, a sort, a page and the 12 s refresh. saveFocus says what held the focus, so
// restoreFocus can find the same control in the new markup. Outside the filter bar a control is known by its words (a
// page number, a link in a row) and its place among the equal ones.
const among = (box, sel, same) => Array.from(box.querySelectorAll(sel)).filter(same);
export function saveFocus(box, el) {
    if (!el || !box.contains(el) || !el.matches) return null;
    const caret = typeof el.selectionStart === 'number' ? el.selectionStart : null;
    const th = el.closest('th[data-col]');
    if (th) return { sel: '.table-sort-btn', same: (e) => e.closest('th').getAttribute('data-col') === th.getAttribute('data-col'), n: 0 };
    for (const sel of ['.table-global-search', '.table-sort-select', '.table-showmore-btn', '.table-filter-clear']) if (el.matches(sel)) return { sel, same: () => true, n: 0, caret };
    if (el.matches('.table-col-filter')) { const col = el.getAttribute('data-col'); return { sel: '.table-col-filter', same: (e) => e.getAttribute('data-col') === col, n: 0, caret }; }
    const page = el.matches('.table-pagebtn');
    const words = page ? el.textContent : el.outerHTML;
    const same = page ? (e) => e.textContent === words : (e) => e.outerHTML === words;
    const sel = page ? '.table-pagebtn' : `tbody ${el.tagName.toLowerCase()}`;
    return el.closest('tbody') || page ? { sel, same, n: Math.max(0, among(box, sel, same).indexOf(el)), page } : null;
}
export function restoreFocus(box, at) {
    if (!at) return;
    const list = among(box, at.sel, at.same);
    let el = list[at.n] || list[0] || null;
    if (at.page && (!el || el.disabled)) el = box.querySelector('.table-pagebtn[aria-current="page"]');   // Next on the last page
    if (!el) return;
    el.focus({ preventScroll: true });   // a refresh must not move the page
    if (at.caret != null && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(at.caret, at.caret); } catch (e) { /* not a text field */ } }
}
