// The REAL makeTable of script.js on a happy-dom page (nav pages spec 2026-12-24, section 1.3), with the builders it
// draws through (lib/table-parts.js). where: the markup around the table; it holds <div id="t"></div>.
import vm from 'node:vm';
import { Window } from 'happy-dom';
import { escapeHtml } from '../../lib/html-escape.js';
import { enhanceInputActions } from '../../lib/input-actions.js';
import { bodyOf, stripComments, readRepo, tableParts } from './source.js';

const SCRIPT = stripComments(readRepo('../script.js', import.meta.url));
export const PAGE = '<div class="page-section" data-page="holders"><div class="list-container glass"><div id="t"></div></div></div>';
export const WALLET = '<div class="wallet-page page-section" data-page="wallet"><div id="wallet-dashboard"><div class="list-container glass"><div id="t"></div></div></div></div>';

export function tableWorld(where = PAGE) {
    const win = new Window({ url: 'https://explorer.test/', settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
    const doc = win.document;
    doc.body.innerHTML = where;
    const ctx = vm.createContext({ document: doc, window: win, console, Array, Object, String, Number, Math, Date, JSON, Map, Set, Promise, setTimeout, clearTimeout,
        stakingEscapeHtml: escapeHtml, enhanceInputActions, tableParts });
    vm.runInContext(bodyOf(SCRIPT, 'makeTable'), ctx);
    const box = doc.getElementById('t');
    const q = (s) => box.querySelector(s), qa = (s) => Array.from(box.querySelectorAll(s));
    const text = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : null);
    return {
        win, doc, box, q, qa, text, table: (config) => ctx.makeTable({ container: box, ...config }),
        col: (i) => qa('tbody tr').map(tr => text(tr.children[i])),
        fire: (el, type) => el.dispatchEvent(new win.Event(type, { bubbles: true })),
        choose(el, value) { el.value = value; this.fire(el, 'input'); this.fire(el, 'change'); }
    };
}
