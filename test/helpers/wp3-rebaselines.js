// The approved re-baselines of the WP3 snapshot (test/snapshots/wp3-frozen-text.json), each as its edits reversed, so a
// test can rebuild the snapshot as it was before an approval and prove nothing else moved.
//
// blockNominations (CEO request 2026-11-28, "give an option for validators to stop taking new nominators";
// cto-team/plans/2026-11-28-block-new-nominations.md section 7): the new manage kind `nominations` after Change
// commission, the checkbox "Block new nominations" leaving the commission form for BN-50, the new last sentence of
// FULL_COMMISSION_TEXT, BLOCKED_NOTE removed, the KIND_CALLS entry and the BN strings added, four new manage states.
// test/s12-block-nominations-wordings.test.js proves the reversal gives the snapshot of f1f2231 byte for byte;
// test/s10-approved-wordings.test.js runs its own proof on that rebuilt snapshot.
//
// countdown (CEO request 2026-11-29, "Can you add a countdown timer for it?"; cto-team/plans/2026-11-29-unstaking-countdown.md
// section 9): man-unbonding gained its countdown paragraph. test/countdown-wordings.test.js proves nothing else moved.
// The re-baselines are reversed newest first: beforeBlockNominations takes back the countdown entry before its own.

const swap = (s, now, was) => {
    if (!s.text.includes(now)) throw new Error(`the entry does not hold "${now}"`);
    return { ...s, text: s.text.split(now).join(was) };
};

export const BLOCK_NOMINATIONS = Object.freeze({
    // The tables: removed, changed and added entries.
    removedTables: Object.freeze({ 'manage.BLOCKED_NOTE': 'Blocking new nominations applies at once. Nominators who already nominate you stay.' }),
    changedTables: Object.freeze({
        'manage.FULL_COMMISSION_TEXT': ['To stop new nominations instead, use Stop new nominations.', 'To stop new nominations instead, use Block new nominations.']
    }),
    addedTablePrefixes: Object.freeze(['manage.KIND_CALLS.nominations[', 'manage.NOMINATIONS_TEXT.']),
    // The states: state id to the edits it carries.
    changedStates: Object.freeze({
        'man-idle': ['action'], 'man-offline': ['action'], 'man-unbonding': ['action'], 'man-legacy': ['action'], 'man-proxy': ['action'],
        'man-proxy-delay': ['action'], 'man-ms-pending': ['action'],
        'man-commission': ['form'], 'man-commission-error': ['form'], 'man-commission-100': ['form', 'full']
    }),
    addedStates: Object.freeze(['man-nominations-stop', 'man-nominations-accept', 'man-nominations-already', 'man-nominations-done'])
});

const UNDO = {
    // The menu gains Stop new nominations after Change commission, in the text and in the action list.
    action: (s) => ({ ...swap(s, 'Change commission Stop new nominations ', 'Change commission '), actions: s.actions.filter(a => a !== 'nominations') }),
    // The checkbox goes back where BN-50 now stands, in the text and in the fields.
    form: (s) => {
        const f = s.fields.slice();
        f.splice(f.indexOf('validate-manage-commission') + 1, 0, 'validate-manage-blocked');
        return { ...swap(s, 'Changing commission does not change who can nominate you.', 'Block new nominations'), fields: f };
    },
    full: (s) => swap(s, 'To stop new nominations instead, use Stop new nominations.', 'To stop new nominations instead, use Block new nominations.')
};

// snap: the snapshot as committed now. Returns the snapshot before the block-nominations re-baseline, keys in their
// old order (the removed table entry back before the first manage entry).
export const COUNTDOWN_PARAGRAPH = '100 PDEX: Ready in about 20 days (2026-12-19) ';
export function beforeCountdown(snap) {
    return { tables: snap.tables, states: { ...snap.states, 'man-unbonding': swap(snap.states['man-unbonding'], `Unbonding: 100 PDEX. ${COUNTDOWN_PARAGRAPH}`, 'Unbonding: 100 PDEX. ') } };
}
export function beforeBlockNominations(current) {
    const snap = beforeCountdown(current);
    const B = BLOCK_NOMINATIONS;
    const tables = {};
    let removedBack = false;
    for (const [k, v] of Object.entries(snap.tables)) {
        if (B.addedTablePrefixes.some(p => k.startsWith(p))) continue;
        if (!removedBack && k.startsWith('manage.')) { Object.assign(tables, B.removedTables); removedBack = true; }
        tables[k] = k in B.changedTables ? v.split(B.changedTables[k][0]).join(B.changedTables[k][1]) : v;
    }
    const states = {};
    for (const [id, s] of Object.entries(snap.states)) {
        if (B.addedStates.includes(id)) continue;
        let back = s;
        for (const e of B.changedStates[id] || []) back = UNDO[e](back);
        states[id] = back;
    }
    return { tables, states };
}
