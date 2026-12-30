// The question before one of five actions is signed (lib/sign-question.js), for tests that run the functions of script.js:
// the real question with its real dialog, on the document given or on one of its own.
import { Window } from 'happy-dom';

// Absent before the question moved out of the browser's confirm().
export const signLib = await import('../../lib/sign-question.js').then((m) => m, (e) => { if (e && e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; });

// names: what script.js imports from the file, with askToSign, for a function lifted out of it. asked: the browser's own
// confirm(), which must stay unused; it answers No, as a browser that suppresses dialogs does.
export function questionWorld({ doc = new Window().document, page = () => 0, wallet = () => 'r1', notice = () => {} } = {}) {
    const asked = [];
    const ask = signLib.createSignQuestion ? signLib.createSignQuestion({ doc, page, wallet, notice }) : Object.assign(async () => false, { close() {} });
    const box = () => doc.querySelector('[role="alertdialog"]');
    const button = (which) => box() && box().querySelector(`[data-confirm="${which}"]`);
    return { doc, ask, box, asked, button,
        count: () => doc.querySelectorAll('[role="alertdialog"]').length,
        title: () => (box() ? box().querySelector('h2').textContent : null),
        lines: () => (box() ? Array.from(box().querySelectorAll('p'), (p) => p.textContent) : []),
        yes: () => { const b = button('confirm'); if (b) b.click(); return !!b; },
        no: () => { const b = button('cancel'); if (b) b.click(); return !!b; },
        names: { ...signLib, askToSign: ask, closeOpenQuestion() {}, openPress: async () => undefined, confirm: (m) => { asked.push(m); return false; } } };
}

// The same, answered by a press of its main button right after it opened.
export function answeredYes(opts) {
    const w = questionWorld(opts);
    w.names.askToSign = Object.assign((...a) => { const answer = w.ask(...a); Promise.resolve().then(w.yes); return answer; }, { close: () => w.ask.close() });
    return w;
}
