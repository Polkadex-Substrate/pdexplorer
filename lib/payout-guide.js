// "Set up automatic payouts" (/validate/payouts, spec cto-team/design/payouts-197-199-spec.md, section 3): the pure logic.
// Parses the stashes, checks the fee address, builds the model the page draws (lib/payout-guide-view.js) and holds every
// string of the page. The file text itself comes from lib/payout-bot-config.js. Nothing here sends anything anywhere: the one
// chain read (readStashChecks) goes through the api the page already holds. Tested in test/payout-guide-logic.test.js.

import { decodeAddress } from '@polkadot/util-crypto';
import { checkRecipient } from './recipient-network.js';
import { buildBotConfigText, MAX_STASHES } from './payout-bot-config.js';

export { MAX_STASHES };

// The public clone URL the commands use (open question 6 in the spec: confirm before the flag is switched on).
export const PAYOUT_BOT_REPO_URL = 'https://github.com/Polkadex-Substrate/pdexplorer.git';

export const GUIDE = {
    title: 'Set up automatic payouts',
    pageTitle: 'Set up automatic payouts | Polkadex Mainnet Explorer',
    tileSub: 'Build the config for the payout bot. No wallet needed.',
    lead: 'Staking rewards are not paid automatically. Someone has to send a payout for every era, and rewards that stay unpaid for 84 eras (about 84 days) are lost. The payout bot is a small open-source program you run on your own server. It pays out for your validators every era and pays the fees from a separate account. A payout also pays that validator\'s nominators.',
    trust: 'The explorer signs nothing here and never asks for a key, a seed or a password. This page only builds a text file in your browser. The fee account\'s key stays on your server.',
    step1: 'Choose your validator stashes',
    addStashes: 'Add stashes',
    addHint: 'One address per line. Commas and spaces also work.',
    noValidatorStash: 'No validator stash in this wallet. Add the stashes you want paid below.',
    step2: 'Create a separate fee account',
    step2Body: 'Create a new account in your wallet and use it for nothing else. Never use a stash, a controller or an account that holds your funds. Whoever has this key can spend only what is in this account.',
    feeLabel: 'Fee account address (optional)',
    feeHint: 'The public address only. The bot checks that the key on your server matches it.',
    step3: 'Fund it with a small amount',
    step3Body: 'Send it a few PDEX. One payout costs about 0.015 PDEX. The bot stops when the balance falls below minFreeBalance (2 PDEX) and never spends more than maxFeePerDay (1 PDEX) in fees.',
    step4: 'Put the config and the key on your server',
    step4Body: 'Save the fee account\'s secret phrase as one line in a file named fee-account.key, in the same folder as the config, readable only by you (chmod 600). Do this on the server. Do not paste the phrase into any website, this one included.',
    emptyFile: 'Add at least one validator stash to build the file.',
    copy: 'Copy',
    copied: 'Copied',
    copyFailed: 'Could not copy. Select the text and copy it.',
    download: 'Download payout-bot.config.json',
    step5: 'Start the bot',
    step6: 'Check the log, then go live',
    step6Body: 'The file starts in dry run: the bot lists what it would pay and sends nothing. Run docker logs -f polkadex-payout-bot and look for "Dry run: nothing was signed or sent." When the list looks right, set dryRun to false in the config, fill in feeAddress, and restart the bot.',
    footLink: 'How payouts work',
    tooMany: `The file can hold up to ${MAX_STASHES} stashes.`,
    chainDown: 'Could not check these stashes on the chain. The file is still valid.',
    feeInvalid: 'Not a valid Polkadex address.',
    feeIsStash: 'The fee account must not be one of your stashes. Create a separate account.',
    notBondedChip: 'Not bonded',
    notBonded: 'This stash is not bonded, so the chain cannot pay its rewards. The bot will skip it.',
    notValidating: 'Not validating now. The bot still pays rewards from eras when it was elected.'
};

export function dockerCommands(repoUrl = PAYOUT_BOT_REPO_URL) {
    return `git clone ${repoUrl} pdexplorer && cd pdexplorer\n`
        + 'docker build -f payout-bot/Dockerfile -t polkadex-payout-bot .\n'
        + 'docker run -d --name polkadex-payout-bot --restart unless-stopped -v "$HOME/payout-bot:/bot" polkadex-payout-bot --config /bot/payout-bot.config.json';
}
export function nodeCommands(repoUrl = PAYOUT_BOT_REPO_URL) {
    return `git clone ${repoUrl} pdexplorer && cd pdexplorer && npm ci\n`
        + 'node payout-bot/index.js --config "$HOME/payout-bot/payout-bot.config.json"';
}

export const stashCountLine = (n) => (n === 1 ? '1 stash in the file.' : `${n} stashes in the file.`);
export const duplicatesLine = (n) => (n <= 0 ? '' : n === 1 ? '1 duplicate removed.' : `${n} duplicates removed.`);
export const invalidLine = (raw) => `Not a valid Polkadex address: ${String(raw).slice(0, 12)}...`;
export const convertedLine = (address) => `Shown in Polkadex format: ${address}.`;

const keyOf = (address) => { try { return Array.from(decodeAddress(address), (b) => b.toString(16).padStart(2, '0')).join(''); } catch (e) { return null; } };

// Wallet stashes first (already ticked by the caller), then the typed text in its order. Entries are { address, source } in
// Polkadex format; a duplicate (same public key, any prefix) is kept once and counted; an invalid entry is reported.
export function parseStashes({ wallet = [], text = '' } = {}) {
    const entries = [], invalid = [], converted = [], seen = new Set();
    let duplicates = 0;
    const take = (raw, source) => {
        const c = checkRecipient(raw);
        let address = null, from = null;
        if (c.ok) address = c.address;
        else if (c.reason === 'other-network') { address = c.reencoded; from = String(raw).trim(); }
        const key = address ? keyOf(address) : null;
        if (!address || !key) { invalid.push({ raw: String(raw).trim(), text: invalidLine(String(raw).trim()) }); return; }
        if (seen.has(key)) { duplicates++; return; }
        seen.add(key);
        entries.push({ address, source });
        if (from) converted.push({ from, address });
    };
    for (const w of wallet || []) take(w, 'wallet');
    for (const t of String(text || '').split(/[\s,]+/)) if (t) take(t, 'typed');
    return { entries, invalid, converted, duplicates, tooMany: entries.length > MAX_STASHES };
}

// The fee address: '' is fine. Returns { address, problem: null | 'invalid' | 'stash', text }; address stays '' with a problem.
export function feeAddressState(value, entries = []) {
    const v = String(value == null ? '' : value).trim();
    if (!v) return { address: '', problem: null, text: '' };
    const c = checkRecipient(v);
    const address = c.ok ? c.address : c.reason === 'other-network' ? c.reencoded : null;
    const key = address ? keyOf(address) : null;
    if (!address || !key) return { address: '', problem: 'invalid', text: GUIDE.feeInvalid };
    if ((entries || []).some(e => keyOf(e.address) === key)) return { address: '', problem: 'stash', text: GUIDE.feeIsStash };
    return c.ok ? { address, problem: null, text: '' } : { address, problem: null, text: '', note: convertedLine(address) };
}

// Everything the page draws, from the ticked wallet stashes, the typed text and the fee field.
export function guideModel({ wallet = [], text = '', fee = '' } = {}) {
    const p = parseStashes({ wallet, text });
    const feeState = feeAddressState(fee, p.entries);
    const ready = p.entries.length > 0 && !p.tooMany;
    return {
        ...p,
        fee: feeState,
        ready,
        fileText: ready ? buildBotConfigText(p.entries.map(e => e.address), feeState.address) : null,
        countLine: ready ? stashCountLine(p.entries.length) : '',
        duplicatesLine: duplicatesLine(p.duplicates)
    };
}

// What one stash's chain check says: an amber chip and sentence, a blue note, or nothing. check: { bonded, validating } | undefined.
export function checkNotes(check) {
    if (!check) return { chip: null, note: null, tone: null };
    if (check.bonded === false) return { chip: GUIDE.notBondedChip, note: GUIDE.notBonded, tone: 'wait' };
    if (check.bonded === true && check.validating === false) return { chip: null, note: GUIDE.notValidating, tone: 'info' };
    return { chip: null, note: null, tone: null };
}

const some = (o) => (o && typeof o.isSome === 'boolean' ? (o.isSome ? o.unwrap() : null) : (o == null ? null : o));
const sizeOf = (x) => { const v = Number(x && typeof x.toNumber === 'function' ? x.toNumber() : x); return Number.isFinite(v) ? v : null; };

// One staking.bonded.multi for the addresses, then the validator entry of each bonded one (the same read as My stashes: the
// stored size of staking.validators). Returns { [address]: { bonded, validating } }, or null when the read failed: a stash is
// never guessed as bonded or not. validating is null when that second read failed.
export async function readStashChecks(api, addresses) {
    try {
        const st = api && api.query && api.query.staking;
        if (!st || !st.bonded || typeof st.bonded.multi !== 'function') return null;
        const list = Array.from(addresses || []);
        const bonded = await st.bonded.multi(list);
        const out = {};
        await Promise.all(list.map(async (a, i) => {
            if (!some(bonded[i])) { out[a] = { bonded: false, validating: null }; return; }
            let validating = null;
            try { if (st.validators && typeof st.validators.size === 'function') { const n = sizeOf(await st.validators.size(a)); validating = n == null ? null : n > 0; } } catch (e) { validating = null; }
            out[a] = { bonded: true, validating };
        }));
        return out;
    } catch (e) { return null; }
}
