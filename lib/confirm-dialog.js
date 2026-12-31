// A small in-app confirm for the unsent-text prompt, replacing window.confirm:
// role="alertdialog", focus trapped between its two buttons, Escape = keep
// editing, and the answer comes back as a promise (lib/close-control.js
// accepts either a boolean or a promise from its confirmFn).
//
// ask(message, { refocus }): a list as message is one line each; refocus() finds the button that opened it when that was drawn
// again meanwhile. A line can be { text, later }: text now, and what the promise later gives, if anything, once it is there.
// ask.close() closes an open question from outside, as a No. singleClicks: the second click of the double
// click that opened it answers nothing (lib/sign-question.js). plain: neither button is the pink one (lib/open-result-view.js).
// link: { href, text }, a link under the message that opens a new tab; the question stays open.
//
// Deliberately NOT a ".modal": the page-level Escape / Tab handler treats every
// open .modal as a dialog to close, and this one must answer for itself.

let seq = 0;

export function createConfirmDialog(doc, { title = 'Discard what you typed?', confirmLabel = 'Discard', cancelLabel = 'Keep editing', singleClicks = false, plain = false } = {}) {
    let pending = null, close = null;

    function ask(message, { refocus = null, link = null } = {}) {
        if (pending) return pending;
        const id = 'confirm-dialog-' + (++seq);
        const opener = doc.activeElement || null;
        let asking = true;   // a late line is written into this question only while it is open

        const backdrop = doc.createElement('div');
        backdrop.setAttribute('class', 'confirm-dialog-backdrop');
        const box = doc.createElement('div');
        box.setAttribute('class', 'confirm-dialog');
        box.setAttribute('role', 'alertdialog');
        box.setAttribute('tabindex', '-1');   // a click on its text keeps the keyboard here
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-labelledby', id + '-title');
        box.setAttribute('aria-describedby', id + '-msg');
        const h = doc.createElement('h2'); h.setAttribute('id', id + '-title'); h.textContent = title;
        const line = (x) => {
            const p = doc.createElement('p');
            p.textContent = String((x && x.later ? x.text : x) || '');
            if (x && x.later) {
                p.setAttribute('aria-live', 'polite');
                x.later.then((text) => { if (asking && text) p.textContent = String(text); }, () => { /* the first words stay */ });
            }
            return p;
        };
        const body = Array.isArray(message) ? doc.createElement('div') : line(message);
        body.setAttribute('id', id + '-msg');
        if (Array.isArray(message)) { body.setAttribute('class', 'confirm-dialog-lines'); for (const text of message) body.appendChild(line(text)); }
        const row = doc.createElement('div'); row.setAttribute('class', 'confirm-dialog-actions');
        const cancel = doc.createElement('button');
        cancel.setAttribute('type', 'button'); cancel.setAttribute('data-confirm', 'cancel'); cancel.textContent = cancelLabel;
        const ok = doc.createElement('button');
        ok.setAttribute('type', 'button'); ok.setAttribute('data-confirm', 'confirm'); ok.setAttribute('class', plain ? 'confirm-dialog-plain' : 'confirm-dialog-danger'); ok.textContent = confirmLabel;
        row.appendChild(cancel); row.appendChild(ok);
        box.appendChild(h); box.appendChild(body);
        let look = null;
        if (link) {
            look = doc.createElement('a');
            look.setAttribute('class', 'confirm-dialog-link'); look.setAttribute('href', link.href); look.setAttribute('target', '_blank'); look.setAttribute('rel', 'noopener');
            look.textContent = link.text; look.setAttribute('aria-label', `${link.text} (opens in a new tab)`);
            box.appendChild(look);
        }
        box.appendChild(row);
        backdrop.appendChild(box);
        doc.body.appendChild(backdrop);

        pending = new Promise((resolve) => {
            const done = (answer) => {
                pending = close = null; asking = false;
                backdrop.remove();
                try { if (opener && doc.contains(opener)) opener.focus(); else if (refocus) refocus(); } catch (_) { /* gone */ }
                resolve(answer);
            };
            close = () => done(false);
            const press = (e, answer) => { if (!singleClicks || !(e.detail > 1)) done(answer); };
            cancel.addEventListener('click', (e) => press(e, false));
            ok.addEventListener('click', (e) => press(e, true));
            backdrop.addEventListener('click', (e) => { if (e.target === backdrop) press(e, false); });
            if (singleClicks) backdrop.addEventListener('mousedown', (e) => { if (e.detail > 1) e.preventDefault(); });   // the focus stays on Cancel
            backdrop.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault(); e.stopPropagation();   // not also the page-level Escape
                    done(false);
                } else if (e.key === 'Tab') {
                    // The link, if any, and two buttons: keep focus on them and wrap. Stopped so the
                    // page-level modal trap does not pull focus into the .modal behind.
                    e.stopPropagation();
                    const active = doc.activeElement;
                    const first = look || cancel, last = ok, inside = [look, cancel, ok].includes(active);
                    if (e.shiftKey && (active === first || !inside)) { e.preventDefault(); last.focus(); }
                    else if (!e.shiftKey && (active === last || !inside)) { e.preventDefault(); first.focus(); }
                }
            });
        });
        cancel.focus();   // the safe choice
        return pending;
    }
    ask.close = () => { if (close) close(); };
    return ask;
}
