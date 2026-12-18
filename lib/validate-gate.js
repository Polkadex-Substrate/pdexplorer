// The flag for the Validate area (validator status, setup and manage). On for
// everyone since 27 Nov 2026 (CEO decision): FEATURE_FLAGS.validate is true, and
// setting it back to false hides the area (nav entry, routes, help topics,
// sitemap) for everyone: the one rollback switch. There is no per-browser
// switch: ?validate=1 and ?validate=0 are ignored. The earlier opt-in stored
// pdex_validate_enabled=1; an opt-out never stored anything (it removed the
// key), so no stored value can hide the area. The old key is removed on load.
// Tested in test/validator-status.test.js and test/validate-page.test.js.

import { FEATURE_FLAGS } from './wallet-links.js';

export const VALIDATE_FLAG_KEY = 'pdex_validate_enabled';

export function validateEnabled({ flag = false, storage } = {}) {
    try { if (storage) storage.removeItem(VALIDATE_FLAG_KEY); } catch (e) { /* private mode, full quota: nothing to clean */ }
    return !!flag;
}

// The sitemap entries of the Validate area (server.js buildSitemapXml): none
// if FEATURE_FLAGS.validate is switched off for everyone; when on, the public
// node guide and every validator help article, and the session keys checker (/validate/keys, no wallet
// needed), and the automatic payouts guide (/validate/payouts) only with FEATURE_FLAGS.payoutGuide. The wallet dashboard (/validate) and the wizard (/validate/setup)
// are per wallet and stay out.
export function validateSitemapRoutes(on, topics = [], { payoutGuide = FEATURE_FLAGS.payoutGuide } = {}) {
    if (!on) return [];
    const guide = payoutGuide === true ? [{ path: '/validate/payouts', changefreq: 'monthly', priority: '0.5' }] : [];
    return [{ path: '/validate/node', changefreq: 'monthly', priority: '0.6' }, { path: '/validate/keys', changefreq: 'monthly', priority: '0.5' }]
        .concat(guide)
        .concat((topics || []).filter(t => t && t.flag === 'validate').map(t => ({ path: '/help/' + t.slug, changefreq: 'monthly', priority: '0.5' })));
}
