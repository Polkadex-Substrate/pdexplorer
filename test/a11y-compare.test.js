// The accessibility check of the browser suite (e2e/a11y.spec.js) fails on a new problem, not on a known one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, count } from '../e2e/a11y.mjs';

const violation = (id, nodes) => ({ id, help: `${id} help`, nodes: Array.from({ length: nodes }, (_, i) => ({ target: [`#n${i}`] })) });

test("count: the number of places each rule is broken, in one order", () => {
    assert.deepEqual(count([violation("label", 2), violation("color-contrast", 3)]), { "color-contrast": 3, label: 2 });
    assert.deepEqual(count([]), {});
});
test("nothing is recorded yet: everything is reported and nothing fails", () => {
    const r = compare({ Home: [violation("label", 2)] }, { recorded: false, pages: {} });
    assert.deepEqual(r.fail, []);
    assert.match(r.lines.join("\n"), /Home.*label.*2/); assert.match(r.lines.join("\n"), /#n0/);
    assert.deepEqual(r.next, { recorded: true, pages: { Home: { label: 2 } } });
});
test("once recorded, an old problem passes, one more fails, and so does a new rule", () => {
    const known = { recorded: true, pages: { Home: { label: 2 } } };
    assert.deepEqual(compare({ Home: [violation("label", 2)] }, known).fail, []);
    assert.deepEqual(compare({ Home: [violation("label", 3)] }, known).fail, ["Home: label in 3 places, 2 known"]);
    assert.deepEqual(compare({ Home: [violation("label", 2), violation("button-name", 1)] }, known).fail, ["Home: button-name in 1 place, 0 known"]);
});
test("once recorded, a page that is not in the list may have no problem", () => {
    assert.deepEqual(compare({ Funds: [violation("label", 1)] }, { recorded: true, pages: {} }).fail, ["Funds: label in 1 place, 0 known"]);
    assert.deepEqual(compare({ Funds: [] }, { recorded: true, pages: {} }).fail, []);
});
test("a fixed problem passes and asks for a lower number, so it cannot come back", () => {
    const r = compare({ Home: [violation("label", 1)] }, { recorded: true, pages: { Home: { label: 2, list: 1 } } });
    assert.deepEqual(r.fail, []);
    assert.match(r.lines.join("\n"), /Home: label is down from 2 to 1/); assert.match(r.lines.join("\n"), /Home: list is down from 1 to 0/);
    assert.deepEqual(r.next.pages, { Home: { label: 1 } });
});
