// The node of the explorer is starting: a page that could not read shows that it loads by itself, and this says when it
// reads again. Every 5 seconds for a minute, then every 15. In a tab nobody sees it waits until the tab is looked at.
// tries: how often the page has read again already. here(): the reader is still on that page. read(): reads once.
export function readAgainLater(tries, { doc, here, read, setTimer = (f, ms) => setTimeout(f, ms) }) {
    const go = () => { if (here()) read(); };
    setTimer(() => { if (doc.visibilityState === 'hidden') doc.addEventListener('visibilitychange', go, { once: true }); else go(); }, tries < 12 ? 5000 : 15000);
}
