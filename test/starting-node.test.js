// lib/starting-node.js: when a page reads again while the node of the explorer is starting.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { readAgainLater } = await import('../lib/starting-node.js').then(m => m, () => ({ readAgainLater: () => {} }));   // new here

// A page with its own timers, its own visibility and the listeners it has.
function world({ hidden = false } = {}) {
    const w = { timers: [], listeners: [], reads: 0, here: true, hidden };
    const doc = { get visibilityState() { return w.hidden ? 'hidden' : 'visible'; },
        addEventListener: (type, f, o) => w.listeners.push({ type, f, once: !!(o && o.once) }), removeEventListener: () => {} };
    w.start = (tries = 0) => readAgainLater(tries, { doc, here: () => w.here, read: () => { w.reads += 1; }, setTimer: (f, ms) => w.timers.push({ f, ms }) });
    w.fire = () => w.timers.shift().f();
    w.look = () => { w.hidden = false; const now = w.listeners; w.listeners = now.filter(l => !l.once); now.forEach(l => l.f()); };
    return w;
}

describe('reading again while the node is starting', () => {
    test('every 5 seconds for a minute, then every 15: one timer and one read each time', () => {
        for (const [tries, ms] of [[0, 5000], [11, 5000], [12, 15000], [500, 15000]]) {
            const w = world();
            w.start(tries);
            assert.deepEqual([w.timers.length, w.timers[0].ms, w.reads], [1, ms, 0], String(tries));
            w.fire();
            assert.deepEqual([w.timers.length, w.reads, w.listeners.length], [0, 1, 0], String(tries));
        }
    });
    test('the reader has left: nothing is read', () => {
        const w = world();
        w.start(); w.here = false; w.fire();
        assert.equal(w.reads, 0);
    });
    test('a tab nobody sees: one read when it is looked at again, and no listener stays', () => {
        const w = world({ hidden: true });
        w.start(); w.fire();
        assert.deepEqual([w.reads, w.listeners.map(l => l.type)], [0, ['visibilitychange']]);
        w.look();
        assert.deepEqual([w.reads, w.listeners.length], [1, 0]);
        w.look();
        assert.equal(w.reads, 1);
    });
    test('the reader has left while the tab was hidden: nothing is read, and no listener stays', () => {
        const w = world({ hidden: true });
        w.start(); w.fire(); w.here = false; w.look();
        assert.deepEqual([w.reads, w.listeners.length], [0, 0]);
    });
});
