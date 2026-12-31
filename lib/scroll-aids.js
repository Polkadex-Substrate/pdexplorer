// Back to top with a progress ring, and a left menu that keeps your place
// (cto-team/design/2026-12-31-scroll-ring-menu-design.md). Display and navigation only.
//
// Import-free, DOM through the injected window, no timer and nothing stored.
// test/scroll-aids.test.js (happy-dom) and test/scroll-aids-browser.test.js.

const SIZE = 44, BASE = 24, SIDE = 18, GAP = 12, EDGE = 8, FALLBACK_H = 32;
// Fixed things at the bottom of the screen that the button must sit above.
const OBSTACLES = '#tx-status-zone, #governance-toast-zone, #storage-notice-banner, .wc-pending';

const reduced = (win) => { try { return !!win.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
const motion = (win) => (reduced(win) ? 'instant' : 'smooth');

// One callback per frame, however often it is asked for.
function perFrame(win, fn) {
    let asked = false;
    return () => {
        if (asked) return;
        asked = true;
        win.requestAnimationFrame(() => { asked = false; fn(); });
    };
}

export function createBackToTop({ win }) {
    const doc = win.document, root = doc.documentElement;
    const body = doc.body || doc.querySelector('body') || root;   // a test document that replaced its body has no .body
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'to-top';
    btn.setAttribute('aria-label', 'Back to top');
    btn.title = 'Back to top';
    btn.innerHTML = '<svg class="to-top-ring" viewBox="0 0 44 44" aria-hidden="true" focusable="false">'
        + '<circle class="to-top-track" cx="22" cy="22" r="20"></circle>'
        + '<circle class="to-top-bar" cx="22" cy="22" r="20" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"></circle></svg>'
        + '<i class="bx bx-up-arrow-alt" aria-hidden="true"></i>';
    const bar = btn.querySelector('.to-top-bar');
    body.appendChild(btn);
    let shown = null;

    function mainTarget() {
        for (const h of doc.querySelectorAll('.page-section.active h1, .page-section.active h2')) {
            if (h.getClientRects().length) return h;
        }
        return doc.querySelector('main') || body;
    }
    function focusMain() {
        const el = mainTarget();
        if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
        el.focus({ preventScroll: true });
    }
    // The distance from the bottom of the screen that clears every obstacle under the button.
    function lift() {
        const h = win.innerHeight, right = root.clientWidth || win.innerWidth;
        let bottom = BASE;
        for (const el of doc.querySelectorAll(OBSTACLES)) {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            if (r.right <= right - SIDE - SIZE || r.left >= right - SIDE) continue;
            bottom = Math.max(bottom, Math.ceil(h - r.top) + GAP);
        }
        return bottom;
    }
    function show(on) {
        if (on === shown) return;
        shown = on;
        const hadFocus = !on && doc.activeElement === btn;
        btn.classList.toggle('is-shown', on);
        btn.tabIndex = on ? 0 : -1;
        if (on) btn.removeAttribute('aria-hidden'); else btn.setAttribute('aria-hidden', 'true');
        if (hadFocus) focusMain();
    }
    function update() {
        const h = win.innerHeight, y = Math.max(0, win.scrollY || 0);
        const range = (root.scrollHeight || 0) - h;
        const done = range > 0 ? Math.min(1, y / range) : 0;
        bar.setAttribute('stroke-dashoffset', String(Math.round((1 - done) * 1000) / 10));
        const bottom = lift();
        // No room above them and below the topbar, which lies over the button: hidden.
        const topbar = doc.querySelector('.topbar');
        const fits = bottom + SIZE + EDGE <= h - Math.max(0, topbar ? topbar.getBoundingClientRect().bottom : 0);
        btn.style.bottom = bottom > BASE && fits ? bottom + 'px' : '';
        // The end of the page leaves room for the button where it now is (styles.css, .site-footer).
        if (bottom > BASE && fits) root.style.setProperty('--to-top-room', (bottom + SIZE + GAP) + 'px');
        else root.style.removeProperty('--to-top-room');
        show(y > h && fits);
    }

    btn.addEventListener('click', () => {
        focusMain();
        win.scrollTo({ top: 0, behavior: motion(win) });
    });
    const soon = perFrame(win, update);
    win.addEventListener('scroll', soon, { passive: true });
    win.addEventListener('resize', soon, { passive: true });
    const sizes = new win.ResizeObserver(soon);
    const seen = new Set();
    function watch() {
        for (const el of [body, ...doc.querySelectorAll(OBSTACLES)]) {
            if (!seen.has(el)) { seen.add(el); sizes.observe(el); }
        }
    }
    // The toast zone and the wallet-wait card are added to the body when first needed.
    const added = new win.MutationObserver(() => { watch(); soon(); });
    added.observe(body, { childList: true });
    watch();
    update();

    return {
        element: btn,
        update,
        destroy() {
            win.removeEventListener('scroll', soon);
            win.removeEventListener('resize', soon);
            sizes.disconnect();
            added.disconnect();
            root.style.removeProperty('--to-top-room');
            btn.remove();
        }
    };
}

export function createMenuAid({ win }) {
    const doc = win.document;
    const sidebar = doc.getElementById('sidebar');
    const nav = sidebar && sidebar.querySelector('.sidebar-nav');
    if (!nav) return { reveal() {}, update() {}, destroy() {} };

    // The buttons lie over the edges of the menu, so they are its siblings in a box of its size.
    const box = doc.createElement('div');
    box.className = 'nav-scroll';
    nav.replaceWith(box);
    const make = (dir) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'nav-more is-' + dir;
        b.tabIndex = -1;
        b.setAttribute('aria-hidden', 'true');
        b.innerHTML = `<i class="bx bx-chevron-${dir}"></i><span></span>`;
        b.addEventListener('mousedown', (e) => e.preventDefault());   // never takes the focus
        b.addEventListener('click', () => step(dir === 'up' ? -1 : 1));
        return b;
    };
    const up = make('up'), down = make('down');
    box.append(up, nav, down);

    const entries = () => [...nav.querySelectorAll('.nav-item')].filter((a) => !a.hidden);
    const height = () => up.offsetHeight || FALLBACK_H;
    // Where an element sits in the menu's content, whatever is scrolled now.
    function place(el) {
        const r = el.getBoundingClientRect();
        const top = r.top - nav.getBoundingClientRect().top + nav.scrollTop;
        return { top, bottom: top + r.height };
    }
    let follow = true;   // until the person moves the menu, a change of its size keeps the active entry in view

    function update() {
        const view = nav.clientHeight, at = nav.scrollTop, h = height();
        const all = view > 0 ? entries().map(place) : [];
        const over = nav.scrollHeight > view + 1;
        const above = over && all.some((p) => p.top < at - 0.5);
        const below = over && all.some((p) => p.bottom > at + view + 0.5);
        const hiddenUp = above ? all.filter((p) => p.top < at + h - 0.5).length : 0;
        const hiddenDown = below ? all.filter((p) => p.bottom > at + view - h + 0.5).length : 0;
        for (const [b, on, n, edge] of [[up, above, hiddenUp, 'has-more-up'], [down, below, hiddenDown, 'has-more-down']]) {
            b.classList.toggle('is-on', on);
            nav.classList.toggle(edge, on);
            b.querySelector('span').textContent = on ? `${n} more` : '';
        }
        nav.style.scrollPaddingTop = nav.style.scrollPaddingBottom = over ? h + 'px' : '';
    }
    // Scroll the menu, never the page, only as far as the element needs to be clear of both edges.
    function bring(el) {
        const view = nav.clientHeight;
        if (!el || view <= 0 || nav.scrollHeight <= view + 1) return;
        const p = place(el), max = nav.scrollHeight - view, at = nav.scrollTop;
        // Very large text can leave less than a button above and below the entry: then it sits in the middle.
        const h = Math.min(height(), Math.max(0, (view - (p.bottom - p.top)) / 2));
        const clearTop = at <= 0 ? 0 : h, clearBottom = at >= max - 0.5 ? 0 : h;
        if (p.top >= at + clearTop - 0.5 && p.bottom <= at + view - clearBottom + 0.5) return;
        const to = p.top < at + clearTop ? p.top - h : p.bottom + h - view;
        nav.scrollTop = Math.max(0, Math.min(max, to));
    }
    function reveal() {
        follow = true;
        bring(nav.querySelector('.nav-item.active:not([hidden])'));
        update();
    }
    function step(way) {
        follow = false;
        const one = entries()[0];
        const by = Math.max(1, nav.clientHeight - (one ? one.getBoundingClientRect().height : 0));
        nav.scrollBy({ top: way * by, behavior: motion(win) });
    }

    const soon = perFrame(win, update);
    const own = () => { follow = false; };
    nav.addEventListener('scroll', soon, { passive: true });
    for (const t of ['wheel', 'touchstart', 'pointerdown']) nav.addEventListener(t, own, { passive: true });
    nav.addEventListener('focusin', (e) => {
        let keyboard = true;
        try { keyboard = e.target.matches(':focus-visible'); } catch (err) { /* no support: treat as keyboard */ }
        if (!keyboard) return;   // moving the menu under a pointer would lose the click
        follow = false;
        bring(e.target);
        update();
    });
    const resized = () => { if (follow) reveal(); else update(); };
    const sizes = new win.ResizeObserver(perFrame(win, resized));
    sizes.observe(nav);
    // What is in it too: a late font or larger text makes an entry or a heading grow, and the menu's own box stays as it was.
    [...nav.children].forEach((el) => sizes.observe(el));
    // An entry that appears or goes (Validate), and the phone menu opening.
    const entriesChanged = new win.MutationObserver(resized);
    entriesChanged.observe(nav, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    let open = sidebar.classList.contains('open');
    const opened = new win.MutationObserver(() => {
        const now = sidebar.classList.contains('open');
        if (now && !open) reveal();
        open = now;
    });
    opened.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    update();

    return {
        reveal,
        update,
        destroy() {
            sizes.disconnect();
            entriesChanged.disconnect();
            opened.disconnect();
            box.replaceWith(nav);
        }
    };
}

export function createScrollAids({ win }) {
    const top = createBackToTop({ win }), menu = createMenuAid({ win });
    return {
        reveal: () => menu.reveal(),   // script.js, after the active entry is set
        destroy() { top.destroy(); menu.destroy(); }
    };
}
