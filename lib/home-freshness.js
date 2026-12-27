// Home's figures from /api/network-info: whether an answer is current, and the Cached chip on each group of them (#282).
// One chip for a group, never one for each figure: Average APY, the era and stakers strip, and Network information.

import { chipHtml } from './ui-parts.js';

// The server reads the figures again every 10 minutes when all is well, so 'Stale' alone says nothing.
export const OLD_AFTER_MS = 20 * 60 * 1000;

// Old: the answer says it failed, or its figures were read more than OLD_AFTER_MS before now.
export function isOld(data, now) {
    if (!data) return false;
    if (data.error || data.status === 'Error') return true;
    const at = data.lastSync;
    return typeof at === 'number' && at > 0 && now - at > OLD_AFTER_MS;
}

// The time of the answer by the server's own clock, so that a wrong clock on the visitor's device does not matter. A copy
// kept on the way carries the Date it was made and, in Age, the seconds since.
export function answerNow(response) {
    const header = (name) => response?.headers?.get?.(name);
    const sent = Date.parse(header('date')), age = Number(header('age'));
    return Number.isFinite(sent) ? sent + (age > 0 && Number.isFinite(age) ? age * 1000 : 0) : Date.now();
}

const PLACES = { apy: 'home-apy-state', strip: 'home-era-state', network: 'home-network-state' };

// marks: { apy, strip, network }, true to show the chip and false to take it away; a group left out stays as it is.
export function markHome(doc, esc, marks) {
    for (const [group, id] of Object.entries(PLACES)) {
        const el = group in marks ? doc.getElementById(id) : null;
        if (!el) continue;
        el.innerHTML = marks[group] ? chipHtml('is-wait', 'bx-time-five', 'Cached', esc) : '';
        if (group === 'strip') el.hidden = !marks[group];   // the line has no room of its own until it is needed
    }
}

// The figures could not be read: whatever is on screen is from the last visit. Current era is not looked at, as the node
// itself can draw it; Network information still shows only dashes.
export function markNotRead(doc, esc) {
    const shown = (id) => { const t = doc.getElementById(id)?.textContent.trim(); return !!t && t !== '-'; };
    markHome(doc, esc, { apy: shown('home-avg-apy'), strip: ['network-validators', 'network-nominators', 'network-max-active-stake'].some(shown) });
}
