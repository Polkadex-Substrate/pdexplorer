// The governance item pages in /sitemap.xml: every referendum and motion the explorer has indexed, by the address the
// page calls canonical (a motion by its index, not its hash). Used by buildSitemapXml in server.js.
//
// Each list is a function that reads its table. One that fails, as before the first sync, must not hide the others.
import { govItemPath, normalizeItemIndex } from './gov-detail.js';

const LIST_LIMIT = 1000;

export function governanceSitemapUrls({ siteUrl, referenda, councilMotions, technicalMotions, limit = LIST_LIMIT }) {
    const rowsOf = (readRows) => { try { return readRows() || []; } catch (e) { return []; } };
    const urls = (readRows, key, pathOf) => rowsOf(readRows)
        .map(row => normalizeItemIndex(row ? row[key] : null)).filter(index => index !== null).map(Number)
        .sort((a, b) => b - a).slice(0, limit)
        .map(index => ({ loc: siteUrl + pathOf(index), changefreq: 'weekly', priority: '0.5' }));
    return [
        ...urls(referenda, 'refIndex', i => govItemPath('referendum', i)),
        ...urls(councilMotions, 'motionIndex', i => govItemPath('motion', i, 'council')),
        ...urls(technicalMotions, 'motionIndex', i => govItemPath('motion', i, 'technicalCommittee')),
    ];
}
