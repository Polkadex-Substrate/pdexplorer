// Payout bot logging (#199): one JSON object per line, { ts, level, event, msg, ...fields }.
//
// Secrets: keys.js registers the fee key's secret and the keystore password with redact() as soon as it reads
// them. Every line is checked for them before it is written and a match is replaced, so even an error message
// from a library that quoted its input cannot put the secret in the log. Nothing in the bot logs a secret on
// purpose; this is the second lock on the same door.

export const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 });

// A stop with an exit code (spec 2.9). `event` is the log event, `msg` the exact words for the operator.
export class BotExit extends Error {
    constructor(code, msg, event = 'refused', fields = {}) {
        super(msg);
        this.code = code;
        this.event = event;
        this.fields = fields;
    }
}

const replacer = (k, v) => (typeof v === 'bigint' ? v.toString() : v);

export function createLogger({ level = 'info', write = (s) => process.stdout.write(s), now = () => new Date() } = {}) {
    let min = LEVELS[level] ?? LEVELS.info;
    const secrets = [];
    const scrub = (text) => {
        let out = String(text);
        for (const s of secrets) if (s && out.includes(s)) out = out.split(s).join('[redacted]');
        return out;
    };
    const line = (lvl) => (event, msg = '', fields = {}) => {
        if (LEVELS[lvl] < min) return;
        const obj = { ts: now().toISOString(), level: lvl, event, msg: String(msg), ...fields };
        write(scrub(JSON.stringify(obj, replacer)) + '\n');
    };
    return {
        debug: line('debug'),
        info: line('info'),
        warn: line('warn'),
        error: line('error'),
        setLevel(l) { if (LEVELS[l] != null) min = LEVELS[l]; },
        // Registers a secret (and its JSON-escaped form) to be blanked out of every line.
        redact(secret) {
            const s = String(secret || '').trim();
            if (s.length < 4) return;
            secrets.push(s);
            const esc = JSON.stringify(s).slice(1, -1);
            if (esc !== s) secrets.push(esc);
        },
        scrub
    };
}
