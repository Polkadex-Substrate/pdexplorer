// Which Open Graph card a URL path shows. Import-free apart from the generated
// card map, so the build step, the SPA and the tests all share this one rule.
//
// The rule is the same one nginx applies (nginx.conf, `map $uri
// $og_section_shell`), and test/og-images.test.js checks the two agree:
//
//   /democracy               exact section route   -> democracy card, full shell
//   /democracy/referendum/5  first segment matches -> democracy card, "deep"
//                            shell (no canonical, no og:url: the section's
//                            canonical would tell Google the referendum page
//                            is a duplicate of /democracy)
//   /block/123, /help/x      no section            -> home card (index.html)
//
// The page of one item (/block/123, /democracy/referendum/5) keeps that card and
// gets its own title and canonical in the served HTML: $og_item_shell in
// nginx.conf and ITEM_SHELLS in tools/og/shells.mjs.

import { OG_CARDS, OG_ROUTES } from './og-images.js';

export const OG_ORIGIN = 'https://explorer.polkadex.ee';

// File name of the prefix-fallback shell inside each section directory. The
// leading underscore keeps it out of the SPA's route space.
export const OG_DEEP_SHELL = '_deep.html';

export function normalizeOgPath(pathname) {
    let p = String(pathname || '/').split(/[?#]/)[0];
    if (!p.startsWith('/')) p = '/' + p;
    p = p.replace(/\/+$/, '');
    return p || '/';
}

// The /validate pages that are indexable besides /validate itself. Every other /validate/<page> (an address, setup,
// stashes) is personal or a tool and is noindex. The build writes each of these two its own shell, so a crawler gets
// the exact page and a canonical, and the section's deep shell (the rest) carries noindex.
export const OG_INDEXABLE_SUBPAGES = ['/validate/node', '/validate/keys'];
// The sections whose deep shell is noindex.
export const OG_DEEP_NOINDEX = ['/validate'];

// True for a path that must not be indexed: a /validate page other than the hub, node and keys.
export function ogPathNoindex(pathname) {
    const path = normalizeOgPath(pathname);
    return path.startsWith('/validate/') && !OG_INDEXABLE_SUBPAGES.includes(path);
}

// { route, deep } for a section path, or null when the home card applies.
export function ogRouteFor(pathname) {
    const path = normalizeOgPath(pathname);
    const exact = OG_ROUTES.find(r => r.path === path);
    if (exact) return { route: exact, deep: false };
    if (OG_INDEXABLE_SUBPAGES.includes(path)) return { route: { ...OG_ROUTES.find(r => r.path === '/' + path.split('/')[1]), path }, deep: false };
    const first = '/' + path.split('/')[1];
    if (first === path || first === '/') return null;
    const section = OG_ROUTES.find(r => r.path === first);
    return section ? { route: section, deep: true } : null;
}

export function ogCardFor(pathname) {
    const m = ogRouteFor(pathname);
    return OG_CARDS[m ? m.route.card : 'home'];
}

export function ogImageUrl(card) {
    return OG_ORIGIN + card.file;
}
