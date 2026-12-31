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

// null where the browser lacks the observer: the aids then work on scroll, resize and route change.
const observer = (win, name, fn) => (typeof win[name] === 'function' ? new win[name](fn) : null);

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
    const sizes = observer(win, 'ResizeObserver', soon);
    const seen = new Set();
    function watch() {
        if (!sizes) return;
        for (const el of [body, ...doc.querySelectorAll(OBSTACLES)]) {
            if (!seen.has(el)) { seen.add(el); sizes.observe(el); }
        }
    }
    // The toast zone and the wallet-wait card are added to the body when first needed.
    const added = observer(win, 'MutationObserver', () => { watch(); soon(); });
    if (added) added.observe(body, { childList: true });
    watch();
    update();

    return {
        element: btn,
        update,
        refresh: soon,
        destroy() {
            win.removeEventListener('scroll', soon);
            win.removeEventListener('resize', soon);
            if (sizes) sizes.disconnect();
            if (added) added.disconnect();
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

    // The buttons are sticky children at the two ends of the menu (styles.css, .nav-more): they take no space,
    // and a wheel or a swipe that starts on one scrolls the menu as anywhere else in it.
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
    nav.prepend(up);
    nav.append(down);

    const entries = () => [...nav.querySelectorAll('.nav-item')].filter((a) => !a.hidden);
    const height = () => up.offsetHeight || FALLBACK_H;
    // Where an element sits in the menu's content, whatever is scrolled now.
    function place(el) {
        const r = el.getBoundingClientRect();
        const top = r.top - nav.getBoundingClientRect().top + nav.scrollTop;
        return { top, bottom: top + r.height };
    }
    let follow = true;   // until the person moves the menu, a change of its size keeps the active entry in view
    let last;            // the active entry of the last reveal
    const active = () => nav.querySelector('.nav-item.active:not([hidden])');
    // What would be left beyond `to` at an end lies under the button anyway: that end, so no button is needed there.
    const toEnd = (to, max, h) => (to < max && max - to <= h ? max : to > 0 && to <= h ? 0 : to);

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
        const p = place(el), max = nav.scrollHeight - view, at = nav.scrollTop, button = height();
        // Very large text can leave less than a button above and below the entry: then it sits in the middle.
        const h = Math.min(button, Math.max(0, (view - (p.bottom - p.top)) / 2));
        const clearTop = at <= 0 ? 0 : h, clearBottom = at >= max - 0.5 ? 0 : h;
        let to = at;
        if (p.top < at + clearTop - 0.5 || p.bottom > at + view - clearBottom + 0.5) {
            to = Math.max(0, Math.min(max, p.top < at + clearTop ? p.top - h : p.bottom + h - view));
        }
        const end = toEnd(to, max, button);
        const clear = end === 0 ? p.bottom <= view - button + 0.5 : p.top >= end + button - 0.5;
        if (end !== to && clear) to = end;
        if (to !== at) nav.scrollTop = to;
    }
    function keep() {
        if (follow) bring(active());
        update();
    }
    // A route change to the same entry (a wallet change draws the page again) leaves a menu the person moved.
    function reveal(again) {
        const el = active();
        if (again || el !== last) follow = true;
        last = el;
        keep();
    }
    // One press: the part of the menu between the two buttons less one entry, so no entry goes by unseen.
    function step(way) {
        follow = false;
        const view = nav.clientHeight, at = nav.scrollTop, h = height(), max = nav.scrollHeight - view;
        const all = entries().map(place);
        const one = Math.max(0, ...all.map((p) => p.bottom - p.top));
        let to = at + way * Math.max(1, one, view - 2 * h - one);
        const end = toEnd(to, max, h);
        // To the end only if that passes no entry that was not clear before and is not clear there.
        const passes = way > 0
            ? all.some((p) => p.bottom > at + view - h + 0.5 && p.top < end + h - 0.5)
            : all.some((p) => p.top < at + h - 0.5 && p.bottom > end + view - h + 0.5);
        if (end !== to && !passes) to = end;
        nav.scrollBy({ top: to - at, behavior: motion(win) });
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
    const resized = perFrame(win, keep);
    win.addEventListener('resize', resized, { passive: true });
    const sizes = observer(win, 'ResizeObserver', resized);
    if (sizes) {
        sizes.observe(nav);
        // What is in it too: a late font or larger text makes an entry or a heading grow, and the menu's own box stays as it was.
        [...nav.children].forEach((el) => sizes.observe(el));
    }
    // An entry that appears or goes (Validate), and the phone menu opening.
    const entriesChanged = observer(win, 'MutationObserver', keep);
    if (entriesChanged) entriesChanged.observe(nav, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    let open = sidebar.classList.contains('open');
    const opened = observer(win, 'MutationObserver', () => {
        const now = sidebar.classList.contains('open');
        if (now && !open) reveal(true);
        open = now;
    });
    if (opened) opened.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    update();

    return {
        reveal,
        update,
        destroy() {
            win.removeEventListener('resize', resized);
            for (const o of [sizes, entriesChanged, opened]) if (o) o.disconnect();
            up.remove();
            down.remove();
            nav.classList.remove('has-more-up', 'has-more-down');
            nav.style.scrollPaddingTop = nav.style.scrollPaddingBottom = '';
        }
    };
}

export function createScrollAids({ win }) {
    const top = createBackToTop({ win }), menu = createMenuAid({ win });
    return {
        // script.js, after the active entry is set
        reveal() { menu.reveal(); top.refresh(); },
        destroy() { top.destroy(); menu.destroy(); }
    };
}
