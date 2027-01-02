// The breakdown and the nominations speak to the owner: "Your vote stays locked", "You back 5 candidates". On the page of
// an account that is not the reader's own these are the same sentences without "you". My Account never uses this module.
// Pure. Longer phrases stand before the shorter ones they contain. test/other-account-words.test.js reads every source
// text and fails when one with "you" or "your" has no words here.

const WORDS = [
    // what a row is
    ['so you cannot release it today', 'so it cannot be released today'],
    ['cannot be released by you today', 'cannot be released today'],
    ['so you cannot remove this yourself', 'so the owner cannot remove this alone'],
    ['so you cannot remove it yourself', 'so the owner cannot remove it alone'],
    ['You cannot remove it yourself', 'The owner cannot remove it alone'],
    ['removed: by you if', 'removed: by the owner if'],
    ['unnotePreimage: by you if', 'unnotePreimage: by the owner if'],
    ['motion you submitted', 'motion this account submitted'],
    ['while you are a council', 'while this account is a council'],
    ['when you renounce on the Council page, or when you leave', 'when the owner renounces on the Council page, or when the account leaves'],
    ['if you withdraw before the election', 'if the candidate withdraws before the election'],
    ['when you withdraw your candidacy', 'when the owner withdraws the candidacy'],
    ['when you clear your identity', 'when the identity is cleared'],
    ['for your on-chain identity', 'for the on-chain identity'],
    ['when you remove the sub-accounts', 'when the sub-accounts are removed'],
    ['when you remove the proxies', 'when the proxies are removed'],
    ['when you remove them', 'when they are removed'],
    ['when you remove it', 'when it is removed'],
    ['the agent you delegated to', 'the agent it is delegated to'],
    ['until you unstake', 'until it is unstaked'],
    ['from your wallet app', 'from a wallet app'],
    ['Your PDEX is not affected', 'The PDEX is not affected'],
    // votes
    ['PDEX you voted with stays locked', 'PDEX used to vote stays locked'],
    ['if you voted with conviction and your side won', 'if the vote had conviction and its side won'],
    ['Your side won with conviction', 'The side it voted for won, with conviction'],
    ['If your side wins, your vote then stays', 'If that side wins, the vote then stays'],
    ['you back', 'this account backs'],
    ['Locked by your democracy votes', 'Locked by democracy votes'],
    ['your council vote', 'the council vote'],
    ['Your votes are', 'The votes are'],
    ['Your vote stays', 'The vote stays'],
    ['your vote stands', 'the vote stands'],
    // nominations
    ['You are earning no rewards', 'This account earns no staking rewards'],
    ['Your nominations were made', 'The nominations were made'],
    ['None of your', 'None of the'],
    ['Replace the inactive ones', 'The owner can replace the inactive ones'],
    ['Some of your validators', 'Some of these validators'],
    ['so you miss rewards', 'so this account misses rewards'],
    ['Replace it to be safe.', 'The owner can replace it.'],
    ['Replace them to be safe.', 'The owner can replace them.'],
    ['Your nomination stays', 'The nomination stays']
];

export function othersWords(text) {
    return WORDS.reduce((t, [from, to]) => t.replaceAll(from, to), String(text));
}

// A copy of what lockDisplay gives, in these words. A countdown also keeps the mark `who`, because the shared clock writes
// its sentence again every minute (lib/countdown-text.js).
export function othersDisplay(x) {
    if (typeof x === 'string') return othersWords(x);
    if (Array.isArray(x)) return x.map(othersDisplay);
    if (!x || typeof x !== 'object') return x;
    const copy = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, othersDisplay(v)]));
    return 'eta' in x ? { ...copy, who: 'other' } : copy;
}
