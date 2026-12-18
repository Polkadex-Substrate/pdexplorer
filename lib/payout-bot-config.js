// The payout bot's config file, as the "Set up automatic payouts" guide builds it (spec cto-team/design/payouts-197-199-spec.md,
// section 1). Pure and import-free, so the contract can be read and tested on its own. The bot (#199) reads the same file:
// the layout is fixed by test/fixtures/payout-bot.config.example.json, which both sides test against.
//
// The guide always writes mode "list" and dryRun true. Nothing here can produce another value: going live is a deliberate
// edit of the file on the operator's own server.

export const MAX_STASHES = 256;
export const MAINNET_GENESIS_HASH = '0x3920bcb4960a1eef5580cd5367ff3f430eef052774f78468852f7b9cb39f8a3c';
export const CONFIG_FILE_NAME = 'payout-bot.config.json';

// The object, keys in the contract's order. validators: Polkadex SS58 addresses; feeAddress: a valid Polkadex address or "".
export function buildBotConfig(validators, feeAddress) {
    return {
        configVersion: 1,
        network: 'polkadex-mainnet',
        genesisHash: MAINNET_GENESIS_HASH,
        rpc: ['wss://rpc.polkadex.ee'],
        allowLocalWs: false,
        mode: 'list',
        validators: (validators || []).map(String),
        dryRun: true,
        feeAddress: feeAddress ? String(feeAddress) : '',
        keyFile: './fee-account.key',
        keyPasswordFile: '',
        keyEnv: '',
        minFreeBalance: '2',
        maxFeePerDay: '1',
        maxCallsPerRun: 28,
        checkEveryMinutes: 30,
        statusFile: './payout-bot.status.json',
        healthPort: 0,
        logLevel: 'info'
    };
}

// JSON.stringify(obj, null, 2), rpc collapsed to one line, a trailing newline (spec 1.3).
export function buildBotConfigText(validators, feeAddress) {
    const text = JSON.stringify(buildBotConfig(validators, feeAddress), null, 2)
        .replace(/"rpc": \[([^\]]*)\]/, (m, inner) => `"rpc": [${inner.split(',').map(s => s.trim()).join(', ')}]`);
    return text + '\n';
}
