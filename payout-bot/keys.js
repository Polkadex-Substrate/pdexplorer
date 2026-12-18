// Payout bot fee key (#199, spec 2.5). Live mode only: a dry run never calls this.
//
// The key comes from `keyFile` or from the environment variable named by `keyEnv`, nothing else. It is never
// logged, never written to the status file and never part of an error message: every refusal below is a fixed
// sentence, library errors are replaced, and the secret is registered with the logger's redact() the moment it is
// read. The variable named by keyEnv is deleted from the environment after reading.

import { readFileSync, statSync } from 'node:fs';
import { Keyring } from '@polkadot/keyring';
import { cryptoWaitReady, mnemonicValidate } from '@polkadot/util-crypto';
import { hexToU8a } from '@polkadot/util';
import { BotExit } from './log.js';
import { SS58_PREFIX } from './config.js';

export const KEY_TEXT = Object.freeze({
    readable: 'Refusing to run: the key file can be read by other users. Run chmod 600 on it.',
    mismatch: 'Refusing to run: the key does not match feeAddress.',
    staking: 'Refusing to run: the fee account is a staking account. Use a separate account that holds only fee money.',
    unreadable: 'Refusing to run: the key file cannot be read.',
    passwordUnreadable: 'Refusing to run: keyPasswordFile cannot be read.',
    invalid: 'Refusing to run: the key file holds no valid mnemonic, seed or keystore.',
    needsPassword: 'Refusing to run: the key file is a keystore, so keyPasswordFile is required.',
    notKeystore: 'Refusing to run: keyPasswordFile is set but the key file is not a keystore.',
    locked: 'Refusing to run: the keystore could not be unlocked with keyPasswordFile.',
    emptyEnv: 'Refusing to run: the key variable is empty.'
});
const refuse = (msg) => new BotExit(3, msg, 'refused');

// POSIX: a secret file readable by group or others is refused.
function readSecretFile(path, unreadable) {
    let st;
    try { st = statSync(path); } catch (e) { throw refuse(unreadable); }
    if (!st.isFile()) throw refuse(unreadable);
    if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw refuse(KEY_TEXT.readable);
    try { return readFileSync(path, 'utf8'); } catch (e) { throw refuse(unreadable); }
}

/**
 * Loads the fee account's key pair and checks it derives `config.feeAddress`.
 *   env   the environment to read keyEnv from (the variable is deleted from it)
 *   log   the logger, whose redact() learns the secret
 * Returns { pair, address }. Throws BotExit(3).
 */
export async function loadFeeKey(config, { env = process.env, log } = {}) {
    const redact = (s) => { if (log && typeof log.redact === 'function') log.redact(s); };
    let secret;
    let password = null;
    if (config.keyEnv) {
        secret = env[config.keyEnv];
        delete env[config.keyEnv];
        if (!secret || !String(secret).trim()) throw refuse(KEY_TEXT.emptyEnv);
    } else {
        secret = readSecretFile(config.keyFile, KEY_TEXT.unreadable);
        if (config.keyPasswordFile) password = readSecretFile(config.keyPasswordFile, KEY_TEXT.passwordUnreadable).replace(/\r?\n$/, '');
    }
    secret = String(secret).trim();
    redact(secret);
    if (password) redact(password);

    await cryptoWaitReady();
    const keyring = new Keyring({ type: 'sr25519', ss58Format: SS58_PREFIX });
    let pair;
    if (secret.startsWith('{')) {
        if (config.keyEnv || !password) throw refuse(config.keyEnv ? KEY_TEXT.invalid : KEY_TEXT.needsPassword);
        let json;
        try { json = JSON.parse(secret); } catch (e) { throw refuse(KEY_TEXT.invalid); }
        if (json && typeof json.encoded === 'string') redact(json.encoded);
        try { pair = keyring.addFromJson(json); } catch (e) { throw refuse(KEY_TEXT.invalid); }
        try { pair.decodePkcs8(password); } catch (e) { throw refuse(KEY_TEXT.locked); }
    } else {
        if (password != null) throw refuse(KEY_TEXT.notKeystore);
        try {
            if (/^0x[0-9a-fA-F]{64}$/.test(secret)) pair = keyring.addFromSeed(hexToU8a(secret), {}, 'sr25519');
            else if (mnemonicValidate(secret)) pair = keyring.addFromMnemonic(secret, {}, 'sr25519');
        } catch (e) { pair = null; }
        if (!pair) throw refuse(KEY_TEXT.invalid);
    }
    secret = null;
    password = null;
    if (pair.address !== config.feeAddress) throw refuse(KEY_TEXT.mismatch);
    return { pair, address: pair.address };
}

const isSome = (v) => {
    if (v == null) return false;
    if (typeof v === 'object' && 'isSome' in v) return v.isSome === true;
    if (typeof v === 'object' && v.isNone === true) return false;
    return true;
};

// The fee account must not be a stash or a controller, nor one of the listed validators. Read failures are thrown
// as they are (exit 1): a refusal is only given on what the chain said.
export async function checkFeeAccount(api, config) {
    const fee = config.feeAddress;
    if (config.validators.includes(fee)) throw refuse(KEY_TEXT.staking);
    const q = (api && api.query && api.query.staking) || {};
    if (q.bonded && isSome(await q.bonded(fee))) throw refuse(KEY_TEXT.staking);
    if (q.ledger && isSome(await q.ledger(fee))) throw refuse(KEY_TEXT.staking);
}
