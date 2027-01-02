// SQLite data layer for the Polkadex explorer.
//
// Uses Node's built-in node:sqlite. Audit F-147: the import below is a TOP-LEVEL
// import, so on the pinned base image (node:22.11-alpine) the process cannot
// start at all without --experimental-sqlite — it is not a feature flag that
// degrades something, it is the difference between a running backend and a
// container that crash-loops on ERR_UNKNOWN_BUILTIN_MODULE while nginx happily
// keeps serving the SPA. The flag therefore has to be on every entrypoint that
// loads this file: Dockerfile.backend's CMD, package.json's `start`/`server`,
// and the ad-hoc `docker compose exec backend node --experimental-sqlite ...`
// invocations in INSTALL.md and the tools/ scripts. Dropping it from any one of
// them breaks that path only, which is why it reads as "works locally".
// The decision to keep the 22.11 pin rather than chase an unflagged Node is
// written out in full in Dockerfile.backend.
// Replaces the previous whole-file JSON caches: every write is an indexed
// INSERT/UPSERT and every read is an indexed query, so caches can hold full
// historical data without the cost of rewriting/parsing a growing file.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { rpcUnavailableLikePatterns } from './lib/rpc-errors.js';
import { migrateHashKeyedIds, purgeLegacyExtrinsicKeyedTx, countHashKeyedIdCandidates, deleteForkRows as deleteForkRowsImpl } from './lib/id-migration.js';
import fs from 'fs';
import path from 'path';
import { APY_FIELD, APY_DEPRECATED_ALIASES } from './lib/apy.js';
import { queueOneIfAbsent, queueOrRearm } from './lib/scan-queue.js';
import { attributeMotionEvents, EVENT_KINDS } from './lib/collective-motions.js';
import { UNCLAIMED_JOB_POLICY, normalizePolicy, jobView, claimJob, settleJob } from './lib/unclaimed-jobs.js';
import { storedRewardStash } from './lib/reward-events.js';
import { parsePayoutStarted, aggregateUnpaid } from './lib/unpaid-index.js';
import { parseEraPaid, isEraPaid } from './lib/era-ends.js';
// payout-health's parser returns { era }, era-ends' returns the number; both stay, under distinct names.
import { parseEraPaid as parseHealthEraPaid, HEALTH_KEY, HEALTH_WATERMARK_KEY } from './lib/payout-health.js';
import { txKey } from './lib/tx-lookup.js';

let db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER
);
-- Audit F-075: cluster-wide rate-limit counters.
--
-- The in-process Maps that used to hold these multiplied every advertised
-- limit by WORKERS (up to 8), because each worker enforced the full budget
-- against its own share of the traffic. This table is the shared counter for
-- the endpoints where the limit is a SECURITY control rather than a fairness
-- knob — auth, email signup, label writes. Those are single-digit-per-second
-- endpoints, so a row write per request costs nothing that matters.
--
-- The hits column is a JSON array of timestamps: the same sliding window the
-- Maps held, just somewhere all workers can see it. Rows are pruned
-- Rows are reclaimed by the periodic pruneRateLimits() sweep on the indexer
-- worker; nothing prunes on read (an earlier comment here claimed otherwise
-- and was simply wrong — consumeRateLimit only ever rewrites the row it
-- touched, so without the sweep this table grows by one row per (bucket, IP)
-- forever).
--
-- NOTE: no backticks anywhere in this block. SCHEMA is a JS template literal,
-- and a backtick in a SQL comment terminates it — which turns the rest of the
-- schema into JavaScript and fails at parse time, not at runtime.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket     TEXT NOT NULL,
  subject    TEXT NOT NULL,
  hits       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bucket, subject)
);
CREATE TABLE IF NOT EXISTS validators (
  address TEXT PRIMARY KEY,
  name TEXT,
  total_stake REAL,
  commission REAL,
  real_apy REAL,
  avg30day_apy REAL,
  position INTEGER
);
CREATE TABLE IF NOT EXISTS holders (
  address TEXT PRIMARY KEY,
  rank INTEGER,
  name TEXT,
  balance REAL,
  share REAL
);
CREATE TABLE IF NOT EXISTS transactions (
  hash TEXT PRIMARY KEY,
  from_addr TEXT,
  to_addr TEXT,
  block INTEGER,
  method TEXT,
  amount TEXT,
  numeric_amount REAL,
  value TEXT,
  status TEXT,
  timestamp INTEGER,
  event_index INTEGER,
  block_hash TEXT,
  event_derived INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tx_block ON transactions(block DESC);
CREATE INDEX IF NOT EXISTS idx_tx_from ON transactions(from_addr);
CREATE INDEX IF NOT EXISTS idx_tx_to ON transactions(to_addr);
-- Audit F-088 note: idx_tx_timestamp is NOT created here, deliberately.
-- Putting it in SCHEMA looked like the obvious fix — and a review caught that
-- db.js's own comment below (see "do NOT build indexes here") forbids it: a
-- synchronous CREATE INDEX on the live multi-million-row transactions table
-- holds the write lock for minutes, jamming every worker's db.exec(SCHEMA) so
-- none reaches app.listen. That is a site-wide outage at boot, traded for a
-- slow query. It is created lazily instead — see ensureAnalyticsIndexes().
CREATE TABLE IF NOT EXISTS blocks (
  number INTEGER PRIMARY KEY,
  hash TEXT,
  author_address TEXT,
  author_name TEXT,
  extrinsics_count INTEGER,
  events_count INTEGER,
  timestamp INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  hash TEXT PRIMARY KEY,
  tx_hash TEXT,
  block_hash TEXT,
  block INTEGER,
  event_index INTEGER,
  extrinsic_index INTEGER,
  section TEXT,
  method TEXT,
  data TEXT,
  signer_address TEXT,
  signer_name TEXT,
  timestamp INTEGER,
  status TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_block ON events(block DESC);
CREATE INDEX IF NOT EXISTS idx_events_signer ON events(signer_address);
-- Accounts each event names in its data (lib/account-links.js), so an account page also lists events it did not sign.
-- Keyed by the event's rowid, the paging tie-break, so a page of named events is read in key order; the hash
-- confirms the row on read.
CREATE TABLE IF NOT EXISTS event_accounts (
  address TEXT NOT NULL,
  block INTEGER NOT NULL,
  event_rowid INTEGER NOT NULL,
  event_hash TEXT NOT NULL,
  PRIMARY KEY (address, block, event_rowid)
) WITHOUT ROWID;
-- A reorg repair clears the links of one height; created with the table, so it is never a build on a full one.
CREATE INDEX IF NOT EXISTS idx_event_accounts_block ON event_accounts(block);
CREATE TABLE IF NOT EXISTS validator_history (
  era INTEGER,
  address TEXT,
  commission REAL,
  stake REAL,
  apy REAL,
  PRIMARY KEY (era, address)
);
CREATE INDEX IF NOT EXISTS idx_vh_address ON validator_history(address);
CREATE TABLE IF NOT EXISTS validator_triggers (
  address TEXT,
  era INTEGER,
  prev_commission REAL,
  new_commission REAL,
  timestamp INTEGER,
  PRIMARY KEY (address, era)
);
-- One row per completed era: the era's validator reward pool, total era points and, per elected validator,
-- points / exposure total / commission as JSON. Feeds the stake picker's realized APR (lib/stake-apr.js).
-- A completed era never changes, so rows are written once and pruned past HistoryDepth.
CREATE TABLE IF NOT EXISTS era_reward_summary (
  era INTEGER PRIMARY KEY,
  reward REAL,
  total_points INTEGER,
  validators TEXT,
  fetched_at INTEGER
);
CREATE TABLE IF NOT EXISTS staking_rewards (
  id TEXT PRIMARY KEY,
  stash TEXT,
  amount REAL,
  era INTEGER,
  validator TEXT,
  block INTEGER,
  block_hash TEXT,
  event_index INTEGER,
  timestamp INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sr_stash ON staking_rewards(stash, block DESC);
CREATE TABLE IF NOT EXISTS staking_rewards_unclaimed (
  stash TEXT,
  era INTEGER,
  validator TEXT,
  amount REAL,
  PRIMARY KEY (stash, era, validator)
);
CREATE INDEX IF NOT EXISTS idx_sru_stash ON staking_rewards_unclaimed(stash);
-- The unpaid rewards index (story 179, docs/unpaid-rewards-index.md): one row per (address, era, validator,
-- page) the chain still owes, written only by the indexer. amount_planck is the u128 as a decimal string. The
-- primary key serves the per-address read; idx_unpaid_rewards_evp serves a payout (one era, validator and page)
-- and the drop of an era. unpaid_rewards_eras marks each era indexed in full. New tables only: nothing existing
-- is altered, and both start empty, so creating them and their index at boot is instant.
CREATE TABLE IF NOT EXISTS unpaid_rewards (
  address TEXT NOT NULL,
  era INTEGER NOT NULL,
  validator TEXT NOT NULL,
  page INTEGER NOT NULL,
  amount_planck TEXT NOT NULL,
  role TEXT NOT NULL,
  PRIMARY KEY (address, era, validator, page)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_unpaid_rewards_evp ON unpaid_rewards(era, validator, page);
CREATE TABLE IF NOT EXISTS unpaid_rewards_eras (
  era INTEGER PRIMARY KEY,
  indexed_at INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  validators INTEGER,
  at_block INTEGER
);
-- When each era ended (story 196, lib/era-ends.js): the block and time of its staking.EraPaid, one row per era, written
-- only by the indexer (insertEvents as events are stored; backfillEraEnds once for events stored before). The
-- Staking Rewards page shows an unpaid row's era end from here. A new table: nothing existing is altered.
CREATE TABLE IF NOT EXISTS era_ends (
  era INTEGER PRIMARY KEY,
  block INTEGER NOT NULL,
  timestamp INTEGER
);
-- Payouts health (issue 198, lib/payout-health.js): when each validator's era was paid (the block of its last
-- PayoutStarted page, and the era that block belongs to), and the block each era ended at (its EraPaid). Written only
-- by the indexer from the stored events, pruned to the last 31 eras, so both stay small. New tables only.
CREATE TABLE IF NOT EXISTS payout_lag (
  validator TEXT,
  era INTEGER,
  paid_block INTEGER,
  paid_era INTEGER,
  PRIMARY KEY (validator, era)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS era_bounds (
  era INTEGER PRIMARY KEY,
  end_block INTEGER
);
CREATE TABLE IF NOT EXISTS price_history (
  timestamp INTEGER PRIMARY KEY,
  price REAL,
  market_cap REAL,
  volume_24h REAL,
  pct_change_24h REAL,
  source TEXT
);
-- NOTE: the idx_price_source_ts index on (source, timestamp DESC) is
-- created in the migration block in initDb(), NOT here. Existing
-- deployments predate the source column, so creating an index that
-- references it during the SCHEMA-exec step blows up before the
-- ensureColumn migration has a chance to add the column. The migration
-- block adds the column FIRST, then creates the index.
CREATE TABLE IF NOT EXISTS democracy_referenda (
  ref_index INTEGER PRIMARY KEY,
  status TEXT,
  end_block INTEGER,
  ayes REAL,
  nays REAL,
  turnout REAL,
  tally_known INTEGER DEFAULT 0,
  proposal TEXT,
  threshold TEXT,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS discussion_threads (
  id TEXT PRIMARY KEY,
  kind TEXT,
  ref_key TEXT,
  title TEXT,
  status TEXT DEFAULT 'open',
  created_at INTEGER,
  closed_at INTEGER,
  closed_reason TEXT
);
CREATE TABLE IF NOT EXISTS discussion_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT,
  author TEXT,
  author_name TEXT,
  content TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_posts_thread ON discussion_posts(thread_id, created_at);
CREATE TABLE IF NOT EXISTS auth_challenges (
  address TEXT PRIMARY KEY,
  nonce TEXT,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  address TEXT,
  created_at INTEGER,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS treasury_proposals (
  id INTEGER PRIMARY KEY,
  proposer TEXT,
  proposer_name TEXT,
  beneficiary TEXT,
  beneficiary_name TEXT,
  value REAL,
  bond REAL,
  status TEXT,
  proposed_block INTEGER,
  proposed_at INTEGER,
  resolved_block INTEGER,
  resolved_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_treasury_status ON treasury_proposals(status);
CREATE TABLE IF NOT EXISTS council_motions (
  hash TEXT PRIMARY KEY,
  motion_index INTEGER,
  proposer TEXT,
  proposer_name TEXT,
  section TEXT,
  method TEXT,
  threshold INTEGER,
  status TEXT,
  ayes INTEGER,
  nays INTEGER,
  proposed_block INTEGER,
  proposed_at INTEGER,
  resolved_block INTEGER,
  resolved_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_motions_index ON council_motions(motion_index DESC);
-- council_motions above is LEGACY (read once by migrateCouncilMotionsToCollective,
-- never written again): it was keyed by proposal hash, and a re-proposed call
-- has the same hash, so re-proposals overwrote earlier motions. Motions are
-- keyed by the pallet's own identity, (collective, index); the resolving events
-- carry only the hash, so they live in their own table and are attributed to
-- the right motion at read time (lib/collective-motions.js).
CREATE TABLE IF NOT EXISTS collective_motions (
  collective TEXT NOT NULL,
  motion_index INTEGER NOT NULL,
  hash TEXT NOT NULL,
  proposer TEXT,
  proposer_name TEXT,
  section TEXT,
  method TEXT,
  threshold INTEGER,
  proposed_block INTEGER,
  proposed_event_index INTEGER,
  proposed_at INTEGER,
  live_ayes INTEGER,
  live_nays INTEGER,
  left_storage_at INTEGER,
  updated_at INTEGER,
  PRIMARY KEY (collective, motion_index)
);
CREATE INDEX IF NOT EXISTS idx_cmotions_hash ON collective_motions(collective, hash);
CREATE TABLE IF NOT EXISTS collective_motion_events (
  collective TEXT NOT NULL,
  hash TEXT NOT NULL,
  block INTEGER NOT NULL,
  event_index INTEGER NOT NULL DEFAULT -1,
  kind TEXT NOT NULL,
  ayes INTEGER,
  nays INTEGER,
  at INTEGER,
  PRIMARY KEY (collective, hash, block, kind)
);

-- Address labels. v1 = self-labels: the row's address and signer columns
-- are the same (proof of ownership via signature). Schema leaves room for
-- v2 community labels (signer != address; needs separate moderation +
-- voting). Composite PK lets v2 have multiple labels per address while v1
-- enforces one self-label per address because (address,address) collapses.
CREATE TABLE IF NOT EXISTS address_labels (
  address     TEXT NOT NULL,
  signer      TEXT NOT NULL,
  label       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  vetoed_at   INTEGER DEFAULT NULL,
  PRIMARY KEY (address, signer)
);
CREATE INDEX IF NOT EXISTS idx_labels_address ON address_labels(address);

-- Per-label up/down vote. PK guarantees one vote per (label, voter).
-- vote is +1 or -1; clearing a vote = DELETE the row.
CREATE TABLE IF NOT EXISTS address_label_votes (
  label_address TEXT NOT NULL,
  label_signer  TEXT NOT NULL,
  voter         TEXT NOT NULL,
  vote          INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (label_address, label_signer, voter)
);
CREATE INDEX IF NOT EXISTS idx_label_votes_label ON address_label_votes(label_address, label_signer);

-- Per-label abuse report. PK guarantees one report per (label, reporter).
-- Aggregated count drives an auto-hide threshold (see REPORT_HIDE_THRESHOLD
-- in server.js / getVisibleLabels in db.js).
CREATE TABLE IF NOT EXISTS address_label_reports (
  label_address TEXT NOT NULL,
  label_signer  TEXT NOT NULL,
  reporter      TEXT NOT NULL,
  reason        TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (label_address, label_signer, reporter)
);
CREATE INDEX IF NOT EXISTS idx_label_reports_label ON address_label_reports(label_address, label_signer);

-- Per-indexer, per-block retry queue. When a sparse indexer (staking
-- rewards, governance, transactions) fails to scan a single block, the
-- catch block records a row here instead of silently skipping. The
-- indexer's gap-fill phase pops the oldest rows on the next tick,
-- retries them, and clears them on success. The PK guarantees one row
-- per (indexer, block) so duplicate failures just bump the attempts
-- counter via upsert.
CREATE TABLE IF NOT EXISTS scan_failures (
  indexer     TEXT NOT NULL,
  block       INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 1,
  last_error  TEXT,
  first_at    INTEGER NOT NULL,
  last_at     INTEGER NOT NULL,
  PRIMARY KEY (indexer, block)
);
-- Lookup index for the oldest-first retry order used by getScanFailures.
CREATE INDEX IF NOT EXISTS idx_scan_failures_replay
    ON scan_failures(indexer, attempts, last_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- Email alerts: subscriber list + per-event dispatch idempotency.
-- ─────────────────────────────────────────────────────────────────────────────
-- One row per (email, source). source distinguishes home-banner vs democracy
-- vs calendar vs settings signups so we can see where users are converting
-- from. confirmed_at is the double-opt-in gate — only confirmed rows
-- receive emails. unsubscribe_token is independent of confirmation_token so
-- a leaked confirmation link can't also unsubscribe future signups.
-- event_prefs is JSON (see PREF_SHAPE doc in server.js) describing which
-- categories + thresholds the user opted into. wallet_address is non-null
-- when the user authenticated via wallet-signature instead of email-only
-- (or both — wallet auth proves address ownership for account-specific
-- events; email-only signups are still allowed for broadcast events).
CREATE TABLE IF NOT EXISTS email_subscribers (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  email                TEXT    NOT NULL,
  email_lc             TEXT    NOT NULL,
  confirmation_token   TEXT    NOT NULL UNIQUE,
  unsubscribe_token    TEXT    NOT NULL UNIQUE,
  confirmed_at         INTEGER DEFAULT NULL,
  unsubscribed_at      INTEGER DEFAULT NULL,
  event_prefs          TEXT    NOT NULL,        -- JSON
  source               TEXT,                    -- 'banner'|'democracy'|'calendar'|'settings'
  wallet_address       TEXT    DEFAULT NULL,    -- non-null = wallet-signed signup
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
-- One unique row per email-address; case-insensitive via lowercased copy.
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_subscribers_email
    ON email_subscribers(email_lc);
-- Fast lookup for the dispatcher's "send to all confirmed subscribers with
-- governance.newReferendum enabled" path. The 0 = not unsubscribed condition
-- can't go in the index; the dispatcher applies it as a WHERE.
CREATE INDEX IF NOT EXISTS idx_email_subscribers_confirmed
    ON email_subscribers(confirmed_at, unsubscribed_at);

-- Idempotency log: every email send is recorded BEFORE the SMTP call so a
-- crash mid-dispatch (or a duplicate watcher firing) doesn't double-send.
-- PRIMARY KEY (event_kind, event_id, subscriber_id) is the join key the
-- dispatcher checks via LEFT JOIN or INSERT OR IGNORE.
CREATE TABLE IF NOT EXISTS email_dispatches (
  event_kind     TEXT    NOT NULL, -- 'gov.new-ref' | 'gov.new-prop' | 'gov.closing-24h' | ...
  event_id       TEXT    NOT NULL, -- referendum index, proposal index, etc. (string for flexibility)
  subscriber_id  INTEGER NOT NULL,
  dispatched_at  INTEGER NOT NULL,
  provider_id    TEXT,             -- provider's message ID, for bounce tracking
  result         TEXT,              -- 'sent' | 'failed' | 'skipped-prefs'
  PRIMARY KEY (event_kind, event_id, subscriber_id),
  FOREIGN KEY (subscriber_id) REFERENCES email_subscribers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_email_dispatches_subscriber
    ON email_dispatches(subscriber_id, dispatched_at DESC);

-- Validator alerts (Sprint 6): one row per (subscriber, validator stash) a person
-- asked to be mailed about. It hangs off an email_subscribers row (the address, and
-- the global unsubscribe that wins over everything) but has its OWN double opt-in
-- and unsubscribe tokens, so confirming or leaving one validator never touches the
-- general alert list or another validator. The sent log is email_dispatches, keyed
-- (event_kind 'validator.<kind>', event_id '<stash>:<occurrence>', subscriber_id).
CREATE TABLE IF NOT EXISTS validator_alert_follows (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id        INTEGER NOT NULL,
  stash                TEXT    NOT NULL,
  confirmation_token   TEXT    NOT NULL UNIQUE,
  unsubscribe_token    TEXT    NOT NULL UNIQUE,
  confirmed_at         INTEGER DEFAULT NULL,
  unsubscribed_at      INTEGER DEFAULT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE (subscriber_id, stash),
  FOREIGN KEY (subscriber_id) REFERENCES email_subscribers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_validator_alert_follows_stash
    ON validator_alert_follows(stash, confirmed_at, unsubscribed_at);

-- Validator alerts that were reserved in email_dispatches (result 'pending') but not yet
-- handed to the mail provider. One row per (kind, stash:occurrence, subscriber), the same
-- key as the sent log, so a retry reuses the reserved row and never creates a second one.
-- The row carries what the mail needs (detail) and the retry state, so a pending alert
-- does not depend on the stored baseline and survives a restart or a lease handover.
-- The row is deleted when the alert is settled (sent, or a final failure). Small and
-- short-lived; new table only, nothing existing is altered.
CREATE TABLE IF NOT EXISTS validator_alert_pending (
  event_kind       TEXT    NOT NULL,
  event_id         TEXT    NOT NULL,
  subscriber_id    INTEGER NOT NULL,
  stash            TEXT    NOT NULL,
  detail           TEXT    NOT NULL,
  created_at       INTEGER NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER NOT NULL,
  last_result      TEXT,
  PRIMARY KEY (event_kind, event_id, subscriber_id),
  FOREIGN KEY (subscriber_id) REFERENCES email_subscribers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_validator_alert_pending_due
    ON validator_alert_pending(next_attempt_at);

-- O(1) row counters for the high-volume, ever-growing tables. A plain
-- SELECT COUNT(*) on events/transactions is a full-table scan that becomes
-- untenable as the chain (and, post-orderbook, transaction volume) grows.
-- These triggers keep an exact running count maintained by the single writer
-- (the indexer worker). Both tables insert with OR IGNORE, so AFTER INSERT
-- fires only for genuinely new rows — the counter stays exact. The count is
-- seeded once from a real COUNT(*) on startup (see initDb).
CREATE TABLE IF NOT EXISTS table_counts (
  name TEXT PRIMARY KEY,
  n    INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS trg_events_count_ai AFTER INSERT ON events
BEGIN UPDATE table_counts SET n = n + 1 WHERE name = 'events'; END;
CREATE TRIGGER IF NOT EXISTS trg_events_count_ad AFTER DELETE ON events
BEGIN UPDATE table_counts SET n = n - 1 WHERE name = 'events'; END;
CREATE TRIGGER IF NOT EXISTS trg_tx_count_ai AFTER INSERT ON transactions
BEGIN UPDATE table_counts SET n = n + 1 WHERE name = 'transactions'; END;
CREATE TRIGGER IF NOT EXISTS trg_tx_count_ad AFTER DELETE ON transactions
BEGIN UPDATE table_counts SET n = n - 1 WHERE name = 'transactions'; END;
`;

// ---- Additive schema migrations, as DATA (audit F-139) ----------------------
// These used to be a straight-line list of ensureColumn(...) calls inside
// initDb. They are a table now for one reason: SCHEMA_FINGERPRINT below has to
// cover them. A worker that skips the DDL step decides to do so by comparing
// this fingerprint against the one the migrator recorded — so if you add a
// column and the fingerprint does not move, every HTTP worker will happily
// conclude "schema is current", skip the ALTER, and then 500 on every query
// that touches the new column. Add columns HERE, never at the call site.
// Append-only; never DROP a column here (data loss) — use a one-time migration.
const ADDITIVE_MIGRATIONS = [
    ['address_labels', 'vetoed_at', 'INTEGER DEFAULT NULL'],
    // Multi-provider price feed: tag each price_history row with the upstream
    // that produced it ('cmc' | 'ascendex' | ...).
    ['price_history', 'source', 'TEXT DEFAULT NULL'],
    // Discussion board: set (epoch ms) when an author edits their own post.
    // NULL means never edited.
    ['discussion_posts', 'edited_at', 'INTEGER DEFAULT NULL'],
    // Discussion board: the democracy proposal hash a thread is about, the key
    // that links a motion, an external proposal, a public proposal and a
    // referendum about the same call (lib/discussion-lifecycle.js). NULL when
    // unknown or not applicable.
    ['discussion_threads', 'proposal_hash', 'TEXT DEFAULT NULL'],
    // Validator alerts (#198): the opt-in 'payouts-behind' threshold of a follow (3, 7, 14 or 28 eras). NULL is
    // off, so every follow that existed before gets nothing new.
    ['validator_alert_follows', 'payouts_behind_eras', 'INTEGER DEFAULT NULL'],
];

// One-off statements that must run after SCHEMA + the ALTERs, in the same
// "exactly one process does this" step. Existing price_history rows predate the
// `source` column — backfill them as 'cmc' since CMC was the sole provider
// until June 2026. The companion index lets getLatestPriceBySource find the
// most-recent-per-source row in O(log n). Both are idempotent, and both are in
// the fingerprint for the same reason the ALTERs are.
const POST_SCHEMA_SQL = [
    "UPDATE price_history SET source = 'cmc' WHERE source IS NULL",
    'CREATE INDEX IF NOT EXISTS idx_price_source_ts ON price_history(source, timestamp DESC)',
];

// ---- F-139: one process applies the DDL, the rest wait for it ---------------
// The cluster primary forks all WORKERS at once and every one of them used to
// run PRAGMA journal_mode + db.exec(SCHEMA) + every ensureColumn against the
// same file — N processes contending for the SQLite write lock at boot to do
// idempotent work that only needs doing once.
//
// Two previous audit fixes in exactly this spot became incidents, and both are
// the reason for the shape of the code below rather than something tidier:
//   * F-088 — a CREATE INDEX added to SCHEMA held the write lock for minutes on
//     the live transactions table, so no worker's db.exec(SCHEMA) returned and
//     no worker ever reached app.listen. A slow boot here is a site-wide
//     outage, not a slow boot.
//   * F-138 — making ensureColumn throw killed boot on the benign concurrent
//     ALTER race, where the loser's "duplicate column name" error actually
//     means the column EXISTS.
// The invariant that falls out of both: an HTTP worker must never fail to start
// because of the schema step. It waits for the migrator, and if the migrator
// never shows up it does the (idempotent) DDL itself — i.e. degrades to exactly
// the behaviour that shipped before this change. There is no throw on this
// path, deliberately.
const SCHEMA_MARKER_KEY = 'schema:applied';

// Computed, never hand-maintained. A hand-bumped version constant is one
// forgotten edit away from HTTP workers skipping a migration that has not run.
const SCHEMA_FINGERPRINT = createHash('sha256')
    .update(SCHEMA).update('|')
    .update(JSON.stringify(ADDITIVE_MIGRATIONS)).update('|')
    .update(JSON.stringify(POST_SCHEMA_SQL))
    .digest('hex').slice(0, 16);

// How long a non-migrator worker waits for the migrator's marker before giving
// up and applying the DDL itself, and how often it re-checks. The wait only
// costs anything on the boot right after a schema change; on every other boot
// the marker is already there from the previous run and the check is one
// indexed kv read.
const SCHEMA_WAIT_MS = Math.max(0, parseInt(process.env.SCHEMA_WAIT_MS || '', 10) || 20000);
const SCHEMA_POLL_MS = 250;

// Blocking sleep. initDb is synchronous and runs before app.listen, so there is
// no event loop to starve and no request this worker could be serving instead —
// it has nothing to do until the schema exists. Atomics.wait on a throwaway
// SharedArrayBuffer is the only real sync sleep Node offers.
function sleepSync(ms) {
    if (!(ms > 0)) return;
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
    catch (_) { const end = Date.now() + ms; while (Date.now() < end) { /* last resort */ } }
}

// Before the migrator's first run the kv TABLE itself does not exist, so a
// throw from this read means "not ready yet", never "the database is broken".
function schemaIsCurrent() {
    try {
        const m = getKv(SCHEMA_MARKER_KEY);
        return !!(m && m.fingerprint === SCHEMA_FINGERPRINT);
    } catch (_) { return false; }
}

// Everything that mutates the schema, in one place so exactly one caller runs
// it. journal_mode lives here and NOT with the per-connection PRAGMAs in initDb
// because WAL is a property of the FILE, not of the connection: every later
// reader inherits it, and setting it from N connections at once is a needless
// way to collect SQLITE_BUSY at boot.
function applyDdl() {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(SCHEMA);
    for (const [table, column, definition] of ADDITIVE_MIGRATIONS) ensureColumn(table, column, definition);
    for (const sql of POST_SCHEMA_SQL) {
        try { db.exec(sql); }
        catch (e) { console.warn(`[db] post-schema statement failed (${sql.slice(0, 40)}...):`, e.message); }
    }
}

// Records what this process did, for the boot log and for tests — the whole
// point of F-139 is unobservable from the outside otherwise.
let lastSchemaAction = null;
export function schemaInitInfo() {
    return { fingerprint: SCHEMA_FINGERPRINT, action: lastSchemaAction };
}

function ensureSchema({ isMigrator, awaitMigrator, waitMs }) {
    if (isMigrator) {
        applyDdl();
        // Written AFTER the DDL and BEFORE the slow indexer-only work below
        // (hash-keyed id migration, counter seed), so waiting HTTP workers are
        // released as soon as the schema is actually correct rather than after
        // a multi-minute full-table migration they do not care about.
        try { setKv(SCHEMA_MARKER_KEY, { fingerprint: SCHEMA_FINGERPRINT, at: Date.now(), pid: process.pid }); }
        catch (e) { console.warn('[db] could not record the schema marker — other workers will re-apply the DDL:', e.message); }
        return 'applied';
    }
    if (schemaIsCurrent()) return 'skipped';
    // No migrator is coming (single-process mode, or INDEXER_ROLE=off with
    // WORKERS<=1): waiting would just add SCHEMA_WAIT_MS to boot for nothing.
    if (!awaitMigrator) { applyDdl(); return 'applied-solo'; }

    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
        sleepSync(SCHEMA_POLL_MS);
        if (schemaIsCurrent()) return 'waited';
    }
    // Do NOT throw. F-022 makes a failed initDb a process exit, so throwing
    // here would take every HTTP worker down whenever the indexer is slow or
    // crash-looping — turning a degraded indexer into a dead site. Re-applying
    // idempotent DDL is what every worker did before F-139; that is the floor
    // this falls back to, and it is a floor, not a failure.
    console.warn(`[db] schema marker absent after ${waitMs}ms (indexer slow, crashed, or absent) — ` +
        'applying the DDL in this worker instead. Set SCHEMA_WAIT_MS to tune the wait.');
    try {
        applyDdl();
    } catch (e) {
        // Same reasoning as ensureColumn's F-138 branch: the most likely cause
        // of a throw HERE is that we lost a race we did not need to win — the
        // migrator is holding the write lock finishing the very DDL we just
        // tried to apply, and our 5s busy_timeout expired. If the schema is in
        // fact present, that error described the outcome we wanted. Check
        // before deciding, because the OTHER cause (a genuinely broken or
        // unwritable database) must still be fatal: F-022 established that
        // serving HTTP with no usable database is worse than being down.
        const usable = schemaLooksUsable();
        if (!usable) throw new Error(`schema init failed and the database is unusable: ${e.message}`);
        console.warn('[db] fallback DDL errored but the schema is present — another worker won the race, continuing:', e.message);
        return 'applied-fallback-raced';
    }
    return 'applied-fallback';
}

// Cheap "is there a schema at all" probe for the fallback path above. Not a
// correctness check — the fingerprint is that — just enough to tell "someone
// else already built this" apart from "this file is empty or broken".
function schemaLooksUsable() {
    try {
        const stmt = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?");
        return ['kv', 'blocks', 'transactions', 'events'].every(t => !!stmt.get(t));
    } catch (_) { return false; }
}

// Idempotent ALTER TABLE ADD COLUMN — checks PRAGMA table_info first so it
// only runs once per deployment. Used for additive schema changes where the
// table is already populated in existing deployments. SQLite supports
// IF NOT EXISTS on CREATE but not on ALTER, so we have to introspect.
function ensureColumn(table, column, definition) {
    try {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all();
        if (!cols.some(c => c.name === column)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
    } catch (e) {
        // Audit F-138: this was warn-and-continue. A failed ALTER means the
        // process then runs queries against a column that does not exist —
        // every one of them throwing at request time, which surfaces as
        // random 500s rather than as "the migration failed". Same reasoning as
        // F-022's initDb fail-fast: die at boot, where it's diagnosable.
        //
        // EXCEPT for the benign race a review caught: with WORKERS=N, all N
        // workers call initDb at once, and two can both read PRAGMA
        // table_info before either ALTERs. The loser gets "duplicate column
        // name" — which means the column EXISTS, i.e. the outcome we wanted.
        // Throwing there would fail the boot on the very upgrade path this
        // guard is meant to protect. Re-check and continue only if the column
        // is genuinely present now.
        const benign = /duplicate column name/i.test(e.message || '');
        if (benign) {
            try {
                const cols = db.prepare(`PRAGMA table_info(${table})`).all();
                if (cols.some(c => c.name === column)) {
                    console.log(`[db] ensureColumn(${table}.${column}): another worker added it first — continuing`);
                    return;
                }
            } catch (_) { /* fall through to the throw */ }
        }
        throw new Error(`schema migration failed: ensureColumn(${table}.${column}): ${e.message}`);
    }
}

// `seedCounts` has meant "this process is the indexer, i.e. the single writer"
// since F-021. F-139 gives it a second job — the same process is the migrator —
// rather than adding a parallel flag that could ever disagree with it. The name
// stays so every existing call site and comment still reads true.
//
// opts.awaitMigrator — set false when this process is the ONLY process (single
//   worker, or INDEXER_ROLE=off with WORKERS<=1). Nobody else is going to apply
//   the DDL, so waiting for a migrator that does not exist would add
//   SCHEMA_WAIT_MS to boot and change nothing. Defaults to "wait unless I am
//   the migrator", which is the safe reading for an unqualified call.
// opts.schemaWaitMs — test seam; production tunes SCHEMA_WAIT_MS in the env.
// Small positive-integer env reader with a default. Kept local to db.js so the
// pragma block does not depend on server.js's copy.
function readIntEnv(name, fallback) {
    const n = parseInt(process.env[name] || '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

// The cursor a post-purge backfill must resume from. (Audit F-203)
//
// The purge writers below used to set `txBackfillCursor: null` and let
// syncTransactions' first-run branch pick a starting height. That branch says:
//
//     txBackfillCursor = Math.max(TX_MIN_BLOCK - 1, oldestScannedBlock - 1);
//     txBackfillComplete = txBackfillCursor < TX_MIN_BLOCK;
//
// which is CORRECT in general — if transfer coverage already reaches genesis
// there is genuinely nothing left to walk. But it is wrong after a purge. On a
// host that had already finished the F-008 local walk, `oldestScannedBlock` is
// 1, so the cursor becomes 0, `complete` flips true, and
// deriveTransactionsFromLocalEvents never runs. F-196 made the writer and the
// reader agree on key names; this made the agreed-upon value a no-op. The purge
// deleted rows throughout history and only the 20k head recrawl replaced any of
// them, so a visitor saw a Synced transfer list permanently missing everything
// below that window.
//
// The purge is the one caller that knows the walk must happen REGARDLESS of
// existing coverage, so it states a height instead of delegating the decision.
// Walking down from the top of known coverage is right because the purge
// deleted legacy rows at any height, not only old ones. Re-deriving a row that
// still exists is harmless — the writers are keyed by hash and upsert.
// How many legacy-keyed rows the hash-id rewrite may fix on the BOOT path.
// (Audit F-182)
//
// Above this the rewrite is deferred to tools/migrate-hash-ids.mjs, which an
// operator runs in a window they chose. 25k is roughly a second of rewriting on
// the production disk and well under any gateway timeout; production itself has
// zero candidates, so the ordinary path is unaffected either way. Raise it to
// force an inline migration on a large database — the cost is a boot that holds
// the SQLite write lock until the rewrite finishes.
const HASH_ID_INLINE_MAX = Number(process.env.HASH_ID_INLINE_MAX) > 0
    ? Number(process.env.HASH_ID_INLINE_MAX)
    : 25_000;

function postPurgeBackfillCursor(st) {
    const candidates = [st && st.latestScannedBlock, st && st.oldestScannedBlock]
        .map(Number).filter(n => Number.isFinite(n) && n > 0);
    // null only when this row has no coverage recorded at all, in which case
    // there was nothing to purge and first-run's own logic is right anyway.
    return candidates.length ? Math.max(...candidates) : null;
}

export function initDb(dataDir, seedCounts = false, opts = {}) {
    const isMigrator = !!seedCounts;
    const awaitMigrator = opts.awaitMigrator === undefined ? !isMigrator : !!opts.awaitMigrator;
    const waitMs = opts.schemaWaitMs === undefined ? SCHEMA_WAIT_MS : Math.max(0, opts.schemaWaitMs);

    fs.mkdirSync(dataDir, { recursive: true });
    db = new DatabaseSync(path.join(dataDir, 'explorer.db'));

    // ---- Per-CONNECTION performance PRAGMAs ----
    // Everything below is scoped to THIS connection and has to be re-applied by
    // every worker; none of it touches the file, so none of it contends for the
    // write lock. journal_mode is the one exception and has moved into
    // applyDdl() — see the F-139 block above.
    // SQLite's defaults target embedded use. For a multi-GB server-side index
    // that is read-heavy with ONE BULK WRITER (the indexer) plus several
    // occasional ones (HTTP workers writing sessions, posts, votes,
    // subscriptions and rate-limit counters — F-089 corrected the old
    // "single writer" claim here, which was never true), these knobs matter:
    //   (journal_mode=WAL — unlimited concurrent readers alongside the
    //     indexer's writes — is set in applyDdl() instead: it is a file-level
    //     property that every later connection inherits, so it belongs with the
    //     once-per-database work, not here. See F-139.)
    //   * busy_timeout — absorbs transient lock waits during checkpointing
    //     without surfacing SQLITE_BUSY to the API layer.
    //   * cache_size=-65536 — 64 MB page cache (negative units = KB). The
    //     default 2 MB is fine for a tiny DB; once the index grows past
    //     ~1 GB every uncached query falls back to disk and latencies jump.
    //   * mmap_size — memory-map up to 256 MB of the DB so hot pages
    //     bypass the read() syscall path. Particularly effective for the
    //     wide range scans /blocks, /events, /transactions do.
    //   * synchronous=NORMAL — WAL-safe (still durable across power loss
    //     except for the last transaction); fewer fsyncs than FULL means
    //     the indexer's bulk-insert transactions finish noticeably faster.
    //   * temp_store=MEMORY — sort/GROUP BY/temp B-trees live in RAM
    //     instead of spilling to a temp file on disk.
    //   * wal_autocheckpoint=1000 — fold the WAL back into the main file
    //     every ~1000 pages (~4 MB at the default page size) so the WAL
    //     doesn't grow unbounded between explicit checkpoints. The online
    //     `sqlite3 .backup` we run from cron is also a checkpoint trigger.
    // Audit F-089 (round 2). This was a flat 5s for every connection, and the
    // surrounding comment claimed a "single writer" invariant that is not true:
    // HTTP workers write too — auth sessions, discussion posts, label votes,
    // email subscriptions, and since F-075 the rate-limit counters. So the
    // shape is one BULK writer (the indexer, holding the lock for the duration
    // of a backfill insert) plus several OCCASIONAL writers competing with it.
    //
    // 5s is tuned for the bulk writer's own checkpointing. For an HTTP worker
    // it is a user-visible failure: a login or a vote arriving during an
    // indexer runTx gets SQLITE_BUSY and a 500, for no reason except that it
    // asked at the wrong moment. These writes are tiny and rare — waiting is
    // exactly the right behaviour.
    //
    // The indexer keeps the short timeout on purpose: it is the one that should
    // notice contention rather than queue behind it, and F-181 now retries its
    // transient failures instead of exiting.
    const busyMs = seedCounts
        ? readIntEnv('SQLITE_BUSY_TIMEOUT_INDEXER_MS', 5000)
        : readIntEnv('SQLITE_BUSY_TIMEOUT_HTTP_MS', 30000);
    db.exec(`PRAGMA busy_timeout = ${busyMs}`);
    // Page cache + mmap window are env-tunable (see .env.example → "SQLite
    // storage tuning" and INSTALL.md → "SQLite RAM budget").
    //
    // Audit F-093: BOTH pragmas below are per connection, and every worker
    // opens its own connection — so the sizing formula operators need is
    //
    //     total ≈ (SQLITE_CACHE_MB + SQLITE_MMAP_MB) × WORKERS
    //
    // not `cache × WORKERS`. The docs used to count only the cache and then
    // recommended a 4 GB mmap, which is a 36 GB ask on an 8-worker box. This
    // code cannot enforce a budget it cannot see (it does not know the host's
    // RAM, and a hard cap here would silently ignore a deliberate operator
    // setting), so the defaults stay conservative and the budget arithmetic
    // lives with the knobs. If you change either default, change both docs.
    const cacheMb = Math.max(2, parseInt(process.env.SQLITE_CACHE_MB || '128', 10) || 128);
    const mmapMb = Math.max(0, parseInt(process.env.SQLITE_MMAP_MB || '1024', 10));
    db.exec(`PRAGMA cache_size = ${-(cacheMb * 1024)}`); // negative = KiB
    db.exec(`PRAGMA mmap_size = ${mmapMb * 1024 * 1024}`);
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA temp_store = MEMORY');
    db.exec('PRAGMA wal_autocheckpoint = 1000');

    // ---- Schema + additive migrations (audit F-139) ----
    // `CREATE TABLE IF NOT EXISTS` doesn't touch existing tables, so when we add
    // a column to a table that's already in the wild we have to apply the change
    // ourselves — that is what ADDITIVE_MIGRATIONS is for. Who runs it, and what
    // everyone else does meanwhile, is the whole of F-139; see the block above.
    lastSchemaAction = ensureSchema({ isMigrator, awaitMigrator, waitMs });
    console.log(`[db] schema ${lastSchemaAction} (fingerprint ${SCHEMA_FINGERPRINT}` +
        `${isMigrator ? ', migrator' : ''})`);

    // The JSON→SQLite import is a WRITE path, and it is now migrator-only for
    // the same reason the DDL is (F-139, db.js:450-453 in the audit). It used to
    // run in every worker: on a fresh install with the legacy *_cache.json files
    // still present, N workers would each read the same files and INSERT the
    // same rows concurrently, against the single-writer invariant WAL mode is
    // configured around. The indexer worker always exists wherever indexing is
    // wanted, so nothing is lost; a deliberately read-only instance
    // (INDEXER_ROLE=off) correctly declines to write.
    if (isMigrator) {
        try { migrateFromJson(dataDir); }
        catch (e) { console.warn('JSON -> SQLite migration skipped:', e.message); }
    }

    // ---- F-021: hash-keyed transaction / reward ids ----
    // Destructive-by-design (it deletes fork duplicates and fork-inconsistent
    // rows), so unlike the ensureColumn calls above it lives in
    // lib/id-migration.js with its own tests against a real database.
    // Idempotent by construction; the kv flag skips the full-table scans on
    // later boots.
    //
    // INDEXER WORKER ONLY (`seedCounts` is true exactly for that worker).
    // Review of this batch caught the alternative failing in a refork loop:
    // all N cluster workers call initDb at once, the rewrite holds the write
    // lock for the duration of a full-table pass, and every other worker's
    // 5s busy_timeout expires → SQLITE_BUSY → the throw below → exit(1) →
    // refork churn until the winner commits. HTTP workers never write these
    // tables, and reads of legacy ids during the window are harmless.
    if (seedCounts) {
        try {
            const done = getKv('migration:hash-keyed-ids');
            if (!done || !done.completedAt) {
                // Audit F-182: SIZE-GATE the rewrite. This is the same trade
                // the analytics indexes make (F-088/F-138): work that is
                // instant on a small database and an outage on a large one
                // does not belong on the boot path unconditionally.
                //
                // The rewrite is one BEGIN IMMEDIATE per table, so it holds the
                // write lock for the whole pass before the indexer may start.
                // On a fresh install that is zero rows and invisible. On a
                // database with real legacy history it is a stall nobody chose,
                // at the least convenient moment, with no way to decline.
                //
                // COUNT first (read-only, no write lock). Under the ceiling:
                // migrate inline exactly as before, so fresh installs and the
                // ordinary case are unchanged. Over it: DO NOT migrate. Record
                // why, say so loudly, and hand the operator a command they can
                // run in a window they picked. The indexer still starts — a
                // deferred migration is a degraded index, not a dead site, and
                // refusing to boot would turn a maintenance task into an outage.
                const pending = countHashKeyedIdCandidates(db);
                if (pending.total > HASH_ID_INLINE_MAX) {
                    const state = {
                        deferred: true, pending, ceiling: HASH_ID_INLINE_MAX, at: Date.now(),
                        command: 'docker compose exec backend node --experimental-sqlite tools/migrate-hash-ids.mjs'
                    };
                    setKv('migration:hash-keyed-ids:deferred', state);
                    console.warn(
                        `[migration] hash-keyed id rewrite DEFERRED: ${pending.total} row(s) ` +
                        `(${pending.transactions} tx, ${pending.stakingRewards} rewards) exceed the ` +
                        `${HASH_ID_INLINE_MAX}-row inline ceiling. Running it here would hold the write ` +
                        'lock through boot. Run it in a maintenance window:\n' +
                        `    ${state.command}\n` +
                        '  Until then ids stay legacy-keyed: reward and transfer rows written before the ' +
                        'F-021 change keep block-number ids, so a reorg at those heights is not detected. ' +
                        'Raise HASH_ID_INLINE_MAX to migrate at boot anyway. Status: /api/diag/schema.');
                } else {
                // F-182: chunked + resumable. The cursor lives in kv so an
                // interrupted run (a restart, a deploy mid-migration) picks up
                // where it stopped instead of re-walking from genesis. Each
                // chunk is its own short transaction, so the write lock is
                // never held for more than one slice — which is what makes it
                // safe to keep this inline rather than demanding an operator
                // step before the indexer may start.
                const progress = {
                    get: (k) => (getKv('migration:hash-keyed-ids:progress') || {})[k],
                    set: (k, v) => setKv('migration:hash-keyed-ids:progress', {
                        ...(getKv('migration:hash-keyed-ids:progress') || {}), [k]: v
                    })
                };
                const r = migrateHashKeyedIds(db, {
                    progress,
                    // F-187: a fork delete leaves the height emptier than it
                    // started — the orphan row is gone and the canonical one
                    // was never fetched. Queue those heights so the chain_index
                    // failure pass re-crawls them; without this the migration
                    // silently converts fork rows into permanent holes below
                    // the reorg sweep's first-run watermark.
                    onForkDelete: (heights) => {
                        for (const h of heights) {
                            try {
                                recordScanFailure('chain_index', h,
                                    'fork-inconsistent rows removed by the hash-id migration; canonical data needs re-fetching (F-187)');
                            } catch (_) { /* one height failing must not stop the migration */ }
                        }
                        console.log(`[migration] queued ${heights.length} height(s) for re-crawl after fork cleanup (F-187)`);
                    }
                });
                setKv('migration:hash-keyed-ids', { ...r, completedAt: Date.now() });
                // A previously-deferred database that has since shrunk (or had
                // the ceiling raised) is no longer deferred. Leaving the marker
                // would keep /api/diag/schema reporting work that is done.
                try { setKv('migration:hash-keyed-ids:deferred', null); } catch (_) { }
                console.log(`[migration] hash-keyed ids: ${r.txRewritten} tx rewritten, ${r.txDuplicatesDeleted} tx duplicates removed, ` +
                    `${r.rewardRewritten} rewards rewritten, ${r.rewardDuplicatesDeleted} reward duplicates removed; ` +
                    `fork-inconsistent rows deleted: ${r.forkEventsDeleted} events, ${r.forkTxDeleted} tx, ${r.forkRewardsDeleted} rewards ` +
                    `(${r.chunks} chunk${r.chunks === 1 ? '' : 's'})`);
                // The walk finished; drop the resume cursor so a future
                // migration does not inherit a stale one.
                setKv('migration:hash-keyed-ids:progress', {});
                }
            }
        } catch (e) {
            // Do NOT swallow into a warning: new-format writers against an
            // unmigrated table create the duplicate state F-021 describes.
            // Fail the boot; F-022 established that dying loudly beats limping.
            throw new Error(`hash-keyed id migration failed: ${e.message}`);
        }
    }

    // Audit F-049 (round 2): drop pre-v3, extrinsic-hash-keyed transaction rows.
    //
    // Its own kv flag, deliberately. The migration above is guarded by
    // `migration:hash-keyed-ids`, which every existing database — production
    // included — has already set, so a step added inside it would never run.
    //
    // After the purge the scanner version is cleared, which is the half that
    // makes this safe rather than merely tidy: the delete removes real transfers
    // that the event-derived writer has not necessarily re-indexed yet, and
    // resetting the version makes syncFinancialTransactions treat the next tick
    // as a first run and re-crawl. Without it the purge would trade a
    // double-counted transfer for a missing one, which is the worse of the two.
    // Bumped when the POST-PURGE bookkeeping changes in a way a database
    // migrated by an older build needs replayed. v1 was implicit and wrote the
    // wrong sync-state key names (F-196); v2 writes txBackfillCursor /
    // txBackfillComplete, which syncTransactions actually reads.
    const TX_PURGE_RESET_VERSION = 2;

    // Audit F-196 catch-up.
    //
    // The purge is one-shot behind `migration:purge-legacy-tx-rows`. The build
    // that shipped it reset `backfillCursor` / `backfillComplete` — names
    // syncTransactions does not read — so on any host where it ALREADY ran and
    // deleted rows, the re-derivation never happened AND the flag is now set,
    // which means fixing the field names does nothing: the block below is
    // skipped forever and the deleted heights stay missing.
    //
    // A fix that only helps hosts which have not yet upgraded is not a fix. So
    // the flag carries a version, and a flag written without one is known to
    // have come from the buggy build. If it also recorded a non-zero delete,
    // the reset it should have done is performed now, once.
    //
    // Deliberately NOT re-running the purge: the rows are already gone, and

    // re-running a destructive migration to repair the bookkeeping around it
    // would be a much worse trade. Only the backfill reset is replayed.
    if (seedCounts) {
        try {
            const prior = getKv('migration:purge-legacy-tx-rows');
            if (prior && !prior.resetVersion && Number(prior.deleted) > 0) {
                const st = getSyncState('transactions') || {};
                // F-203: an explicit height, not null. See postPurgeBackfillCursor.
                setSyncState('transactions', {
                    ...st,
                    scannerVersion: null,
                    txBackfillCursor: postPurgeBackfillCursor(st),
                    txBackfillComplete: false
                });
                setKv('migration:purge-legacy-tx-rows', { ...prior, resetVersion: TX_PURGE_RESET_VERSION, repairedAt: Date.now() });
                console.log(`[migration] F-196 catch-up: a previous build purged ${prior.deleted} legacy tx row(s) ` +
                    'but reset the wrong sync-state keys, so the re-derivation never ran. Backfill restarted now.');
            } else if (prior && !prior.resetVersion) {
                // Ran, deleted nothing — no history to re-derive. Just stamp it
                // so this check stops firing.
                setKv('migration:purge-legacy-tx-rows', { ...prior, resetVersion: TX_PURGE_RESET_VERSION });
            }
        } catch (e) {
            console.warn('[migration] F-196 catch-up skipped:', e && e.message ? e.message : e);
        }
    }

    if (seedCounts && !getKv('migration:purge-legacy-tx-rows')) {
        try {
            const rawCeiling = Number(process.env.TX_PURGE_MAX_FRACTION);
            const p = purgeLegacyExtrinsicKeyedTx(db, {
                maxFraction: Number.isFinite(rawCeiling) && rawCeiling > 0 && rawCeiling <= 1
                    ? rawCeiling : 0.25
            });
            if (p.refused) {
                // Not fatal, and not silent: leave the flag unset so a fixed
                // database retries on the next boot.
                console.warn(`[migration] legacy tx purge REFUSED (F-049): ${p.refused}`);
            } else {
                setKv('migration:purge-legacy-tx-rows', { ...p, resetVersion: TX_PURGE_RESET_VERSION, completedAt: Date.now() });
                if (p.deleted > 0) {
                    // Reset the BACKFILL as well as the scanner version.
                    //
                    // Clearing scannerVersion alone only re-crawls
                    // TX_INITIAL_SCAN_BLOCKS from head. On a database where the
                    // backfill was already complete, nothing re-derives
                    // anything below that window — so any deleted legacy row
                    // whose height has no event-derived twin (the F-006 case,
                    // or a range the chain_index queue abandoned) was simply
                    // gone. Trading a double-counted transfer for a missing one
                    // is the worse half of the deal.
                    //
                    // Audit F-196: the first version of this wrote
                    // `backfillCursor` / `backfillComplete`. syncFinancialTransactions
                    // reads `txBackfillCursor` / `txBackfillComplete` — the
                    // `tx`-prefixed names, because this sync-state row also
                    // carries the chain_index-style fields. So the reset wrote
                    // two keys nobody reads and the backfill was never actually
                    // restarted: the purge deleted rows and the re-derivation
                    // that was supposed to replace them did not run. My test
                    // asserted the same wrong names, so it passed.
                    //
                    // The names are asserted against the READER now — see
                    // test/id-migration.test.js, which greps them out of
                    // syncTransactions() rather than restating them.
                    const st = getSyncState('transactions') || {};
                    // F-203: an explicit height, not null — otherwise first-run
                    // sees oldestScannedBlock === 1 and marks the walk complete
                    // before it runs. See postPurgeBackfillCursor.
                    setSyncState('transactions', {
                        ...st,
                        scannerVersion: null,
                        txBackfillCursor: postPurgeBackfillCursor(st),
                        txBackfillComplete: false
                    });
                    console.log(`[migration] legacy tx purge (F-049): removed ${p.deleted} extrinsic-hash-keyed row(s) of ${p.total}; ` +
                        'cleared scannerVersion so the derivation re-crawls them as event-keyed rows');
                } else {
                    console.log('[migration] legacy tx purge (F-049): nothing to remove');
                }
            }
        } catch (e) {
            // Non-fatal by design, unlike the migration above. A double-counted
            // transfer is a wrong number on a page; refusing to boot over it
            // would take the whole explorer down for a display bug.
            console.warn(`[migration] legacy tx purge failed (F-049), will retry next boot: ${e.message}`);
        }
    }

    // Seed the O(1) row counters once (writer/indexer worker only, to avoid N
    // workers each running the same expensive COUNT(*) at startup). This is the
    // only place a full COUNT(*) on events/transactions runs; thereafter the
    // triggers keep the numbers exact. Runs before the indexer loops start, so
    // no inserts can slip in between the COUNT and the first trigger fire.
    if (seedCounts) {
        // IMPORTANT: do NOT build indexes here. On a large existing DB a
        // synchronous CREATE INDEX holds the SQLite write lock for minutes (and
        // can spike memory enough to OOM the container). That jams every worker's
        // db.exec(SCHEMA) DDL on the write lock, so no worker ever reaches
        // app.listen — i.e. it takes the whole site down at boot. The analytics
        // timestamp indexes are built out-of-band instead, via the one-off
        // `migrate-add-indexes.mjs` script (safe to run against a live DB).
        // The count seed below is read-only (a COUNT scan holds no write lock),
        // so it can't block the other workers.
        // Audit F-088, done safely: create the analytics timestamp indexes ONLY
        // when the table is small enough that CREATE INDEX is instant. That is
        // exactly the case the finding describes — a FRESH install, which
        // otherwise full-scans millions of rows for every timestamp range query
        // until an operator remembers migrate-add-indexes.mjs. On a large
        // existing DB this is skipped and the out-of-band script remains the
        // only safe route (see the warning above).
        // Audit F-138 round 3: "post-schema indexes still warn-and-continue".
        //
        // Warn-and-continue is the RIGHT behaviour here and is kept: a missing
        // analytics index makes timestamp queries slow, it does not make them
        // wrong, and refusing to boot over a performance problem takes the
        // whole site down to fix something that only affects one page. That is
        // the opposite trade from ensureColumn, where a missing COLUMN means
        // queries throw, which is why that one throws.
        //
        // What was actually wrong is that the warning went nowhere. It is one
        // line in a container log at boot, on a path that only fires when the
        // DB is large — so the operator who needs to see it is the one least
        // likely to be reading logs at that moment, and there was no way to ask
        // the running system "are my indexes there?" short of opening sqlite3.
        // The state is now RECORDED, and /api/diag/schema reports it.
        //
        // Two other defects fixed here:
        //   * the try wrapped the whole LOOP, so an exception checking
        //     transactions skipped the blocks index entirely — one failure
        //     silently halved the work. Now per-index.
        //   * a genuinely unexpected exception (corrupt sqlite_master, a typo
        //     in the DDL) was reported identically to the expected "table too
        //     big" skip. They need different responses from a human, so they
        //     are now different states.
        const FRESH_INDEX_MAX_ROWS = 200000;
        const indexState = { checkedAt: Date.now(), indexes: {} };
        // What stays slow while an index is missing, for the warning below.
        const SLOW_WITHOUT = { idx_events_signer_block: 'a page of account events sorts every event the account signed' };
        for (const [table, idx, col] of [
            ['transactions', 'idx_tx_timestamp', 'timestamp'],
            ['blocks', 'idx_blocks_timestamp', 'timestamp'],
            ['events', 'idx_events_signer_block', 'signer_address, block']
        ]) {
            try {
                const exists = db.prepare(
                    "SELECT 1 FROM sqlite_master WHERE type='index' AND name = ?").get(idx);
                if (exists) { indexState.indexes[idx] = { state: 'present', table }; continue; }
                // Counted up to the limit only: a full COUNT(*) of a large table would be the slow boot this avoids.
                const n = db.prepare(`SELECT COUNT(*) AS c FROM (SELECT 1 FROM ${table} LIMIT ${FRESH_INDEX_MAX_ROWS + 1})`).get().c;
                if (n <= FRESH_INDEX_MAX_ROWS) {
                    db.exec(`CREATE INDEX IF NOT EXISTS ${idx} ON ${table}(${col})`);
                    console.log(`[db] created ${idx} (${n} rows — fresh install, instant)`);
                    indexState.indexes[idx] = { state: 'created', table, rows: n };
                } else {
                    console.warn(`[db] ${idx} is MISSING and ${table} has over ${FRESH_INDEX_MAX_ROWS} rows — too large to build at boot. ` +
                        'Run `node --experimental-sqlite migrate-add-indexes.mjs` out-of-band; ' +
                        `${SLOW_WITHOUT[idx] || 'timestamp range queries are full scans'} until you do.`);
                    indexState.indexes[idx] = {
                        state: 'missing_too_large', table, rows: `>${FRESH_INDEX_MAX_ROWS}`,
                        remedy: 'node --experimental-sqlite migrate-add-indexes.mjs'
                    };
                }
            } catch (e) {
                // Unexpected — NOT the size skip. Keep booting (same reasoning
                // as above) but say so distinctly, and keep going to the next
                // index rather than abandoning the rest.
                console.warn(`[db] analytics index check FAILED for ${idx}:`, e.message);
                indexState.indexes[idx] = { state: 'error', table, error: String(e && e.message || e) };
            }
        }
        indexState.degraded = Object.values(indexState.indexes)
            .some(v => v.state === 'missing_too_large' || v.state === 'error');
        // Recording must not itself be able to kill boot.
        try { setKv('schema:index_state', indexState); } catch (e) {
            console.warn('[db] could not record schema index state:', e.message);
        }

        for (const t of ['events', 'transactions']) seedTableCounter(t);
    }

    // Gather index/table statistics so the query planner makes good choices
    // after the DB grows. Cheap to run, only meaningful on startup.
    //
    // Migrator-only (F-139): PRAGMA optimize can decide to run ANALYZE, which
    // WRITES sqlite_stat1. The statistics live in the shared file, so one
    // process computing them serves every reader; N workers doing it at boot
    // buys nothing and puts N processes on the write lock at the worst moment.
    if (isMigrator) {
        try { db.exec('PRAGMA optimize'); } catch (_) { /* ignore on first boot */ }
    }

    return db;
}

// ---- F-140: seed the O(1) row counters, and mean it ------------------------
// This used to be one best-effort attempt whose failure was a console.warn. A
// single loss — SQLITE_BUSY behind a checkpoint, a transient I/O error — left
// table_counts permanently EMPTY for the life of that database, because nothing
// ever tried again: the seed only runs at boot, and the next boot's `if (!has)`
// check would have to win the same race. Every /api/transactions page then paid
// a full COUNT(*) over millions of rows, synchronously, forever.
//
// Retry, then VERIFY the row is actually there — the INSERT succeeding is not
// the same claim as the row existing, and the verification is what makes the
// failure log below trustworthy. Deliberately does not throw: a missing counter
// is a performance problem, and killing the indexer's boot over it (F-022 makes
// an initDb throw a process exit) would trade a slow page for no indexing.
// Exported so test/db-schema-init.test.js can drive the failure path directly:
// the retry is invisible from initDb's outside, and "we retry" is precisely the
// property F-140 asks for, so it has to be reachable to be assertable.
export function seedTableCounter(name, attempts = 5) {
    for (let i = 1; i <= attempts; i++) {
        try {
            if (db.prepare('SELECT 1 FROM table_counts WHERE name = ?').get(name)) return true;
            const c = db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get().c;
            db.prepare('INSERT OR IGNORE INTO table_counts(name, n) VALUES(?, ?)').run(name, c);
            if (db.prepare('SELECT 1 FROM table_counts WHERE name = ?').get(name)) {
                console.log(`[db] seeded ${name} row counter = ${c}`);
                return true;
            }
        } catch (e) {
            console.warn(`[db] count seed for ${name} failed (attempt ${i}/${attempts}):`, e.message);
        }
        if (i < attempts) sleepSync(250 * i);
    }
    console.error(`[db] table_counts row for '${name}' is STILL missing after ${attempts} attempts (audit F-140). ` +
        'Row counts will be served from a cached full scan until the next restart seeds it.');
    return false;
}

// The fallback used when table_counts has no row for a table. It must not be a
// bare COUNT(*): node:sqlite is SYNCHRONOUS, so a full scan of a multi-million
// row table blocks that worker's event loop — every other request it is serving
// stalls with it — and the old code did exactly that on EVERY call, because
// nothing about the miss was remembered. An HTTP worker cannot repair the miss
// itself (only the indexer writes), so the honest thing is to pay for the scan
// at most once per TTL and serve the remembered number in between. The number
// goes slightly stale; the alternative was a self-inflicted stall per request.
const COUNTER_FALLBACK_TTL_MS = 5 * 60 * 1000;
const counterFallbackCache = new Map(); // table -> { value, at }
function countRowsCached(name) {
    return cachedCount(name, () => {
        console.warn(`[db] table_counts has no '${name}' row — falling back to a full COUNT(*) ` +
            `(cached for ${COUNTER_FALLBACK_TTL_MS / 1000}s; audit F-140).`);
        return db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get().c;
    });
}
function cachedCount(key, scan) {
    const hit = counterFallbackCache.get(key);
    if (hit && (Date.now() - hit.at) < COUNTER_FALLBACK_TTL_MS) return hit.value;
    const value = scan();
    counterFallbackCache.set(key, { value, at: Date.now() });
    return value;
}

// Run a function inside a transaction so bulk writes commit in one fsync.
function runTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (e) { try { db.exec('ROLLBACK'); } catch (_) { } throw e; }
}

// --- key/value store (singletons + sync watermarks) ---
export function getKv(key) {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
    if (!row) return null;
    try { return JSON.parse(row.value); } catch (e) { return null; }
}
export function setKv(key, value) {
    db.prepare('INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES(?,?,?)')
        .run(key, JSON.stringify(value), Date.now());
}
export function getSyncState(name) { return getKv('sync:' + name) || {}; }
export function setSyncState(name, obj) { setKv('sync:' + name, obj); }

// --- validators ---
export function replaceValidators(list, meta) {
    runTx(() => {
        db.prepare('DELETE FROM validators').run();
        const stmt = db.prepare('INSERT OR REPLACE INTO validators(address,name,total_stake,commission,real_apy,avg30day_apy,position) VALUES(?,?,?,?,?,?,?)');
        // F-044: `?? 0` turned a MISSING apy into 0, which renders as "0.00%" —
        // a validator that looks like it pays nothing. estimatedApy() returns
        // null precisely so absent data stays absent; store it that way.
        list.forEach((v, i) => stmt.run(
            v.address, v.name ?? null, v.totalStake ?? 0, v.commission ?? 0,
            v[APY_FIELD] ?? v.realApy ?? null, v[APY_FIELD] ?? v.avg30DayApy ?? null, i));
    });
    // stakeDataOk: false when the indexer's zero-stake guard fired (every
    // active validator read 0 total stake). Absent on rows written before the
    // guard existed, which reads back as true.
    setSyncState('validators', { totalCount: meta.totalCount, lastSync: meta.lastSync, status: meta.status, stakeDataOk: meta.stakeDataOk !== false });
}
// Rewrite the stored display name of one validator / holder row (identity
// events refresh these without waiting for the next full sync). Returns the
// number of rows changed: 0 when the account has no row or the name is the same.
export function updateValidatorName(address, name) {
    return Number(db.prepare('UPDATE validators SET name = ? WHERE address = ? AND (name IS NOT ?)').run(name, address, name).changes);
}
export function updateHolderName(address, name) {
    return Number(db.prepare('UPDATE holders SET name = ? WHERE address = ? AND (name IS NOT ?)').run(name, address, name).changes);
}
// Healing of names stored as NULL after a failed identity read (lib/identity-heal.js). All of them
// touch only rows whose name is still NULL, and are bounded by a block window the caller keeps small
// (HEAL_WINDOW_BLOCKS): blocks by primary-key range, events by idx_events_block, which is always
// present. The events statement must not depend on idx_events_signer_block (optional, may be missing
// in production) and must not fall back to idx_events_signer (an unbounded read of a busy signer), so
// the block index is named; test/identity-heal-s8.test.js pins the plan on a database without it.
export const HEAL_EVENT_SIGNER_SQL = `UPDATE events INDEXED BY idx_events_block SET signer_name = ?
    WHERE block >= ? AND block <= ? AND signer_address = ? AND signer_name IS NULL`;
export function healBlockAuthorNames(address, name, fromBlock, toBlock) {
    return Number(db.prepare('UPDATE blocks SET author_name = ? WHERE number >= ? AND number <= ? AND author_address = ? AND author_name IS NULL')
        .run(name, fromBlock, toBlock, address).changes);
}
export function healEventSignerNames(address, name, fromBlock, toBlock) {
    return Number(db.prepare(HEAL_EVENT_SIGNER_SQL).run(name, fromBlock, toBlock, address).changes);
}
// The highest stored block number (primary key, one seek), or null when there are none.
export function getMaxBlockNumber() {
    const r = db.prepare('SELECT MAX(number) AS n FROM blocks').get();
    return r && r.n != null ? Number(r.n) : null;
}
export function getUnnamedDiscussionAuthors(limit = 50) {
    return db.prepare('SELECT DISTINCT author FROM discussion_posts WHERE author_name IS NULL AND author IS NOT NULL LIMIT ?').all(limit).map(r => r.author);
}
export function healDiscussionAuthorNames(address, name) {
    return Number(db.prepare('UPDATE discussion_posts SET author_name = ? WHERE author = ? AND author_name IS NULL').run(name, address).changes);
}
export function getValidators() {
    // Audit F-044, found by checking the LIVE endpoint rather than the tests.
    //
    // The indexer was updated to build its payload with apyFields(), which emits
    // the honest `estimatedApyAtCurrentCommission` plus the three deprecated
    // aliases. But this table has only two APY columns, so the write truncated
    // four keys to two and the read handed callers exactly the two dishonest
    // names the finding is about. The fix had been applied at the layer that
    // builds the object and not at the layer that persists and returns it —
    // which is the same shape as the finding itself, one level down.
    //
    // The stored value is one number (both columns are written from the same
    // expression), so re-deriving every name from it is exact rather than a
    // guess. The alias list stays in lib/apy.js so dropping a name is still one
    // edit. NOT a schema change: adding a column would mean a migration on a
    // multi-million-row table to store a third copy of a number we already have.
    const rows = db.prepare("SELECT address, COALESCE(name, 'Unknown') AS name, total_stake AS totalStake, commission, real_apy AS storedApy FROM validators ORDER BY position ASC").all();
    const validators = rows.map(({ storedApy, ...rest }) => {
        const value = storedApy == null ? null : Number(storedApy);
        const out = { ...rest, [APY_FIELD]: value };
        for (const alias of APY_DEPRECATED_ALIASES) out[alias] = value;
        return out;
    });
    const s = getSyncState('validators');
    // Audit F-084 (round 2): `error: s.error` used to be here.
    //
    // That is the INDEXER's raw exception text — whatever syncValidators caught
    // while talking to the node — and this shape is served by /api/validators
    // under cacheMedium. So an internal error message was going out on a 200
    // and being held at the edge for 30 seconds. It is the same leak as the 500
    // path, minus the status code that would make anyone look for it.
    //
    // The operator still gets it: syncData writes s.error into the sync-state
    // KV row, which /api/diag/* (token-gated) and the logs expose. `status`
    // already tells a public caller what they can act on — Synced, Repairing,
    // Degraded, Error — without naming our infrastructure.
    return { validators, totalCount: s.totalCount ?? validators.length, lastSync: s.lastSync ?? 0, status: s.status ?? 'Initializing', stakeDataOk: s.stakeDataOk !== false };
}

// Per-era commission history for EVERY validator, for the list view.
//
// Reported by a nominator: "every validator changes rewards amount to 1 percent
// the day after you nominate them" — and the validators list, which is what you
// pick from, showed only the CURRENT commission. So a validator that has held
// 1% for forty eras looked exactly like one that dropped to 1% yesterday.
//
// Deliberately NOT denormalised into the `validators` table. That table is
// DELETE-and-rebuild on every sync (replaceValidators), so a cached volatility
// column would be one more thing to keep in step with a source of truth that is
// right here — and this is the shape of bug the audit kept finding (F-045,
// F-109: two copies of one fact drift). validator_history is validators × eras
// tracked, i.e. hundreds to low thousands of rows on this chain, and
// /api/validators is cached for 60s at the edge, so grouping at read time costs
// nothing worth optimising.
//
// Returns a plain object keyed by address: { [address]: [{ era, commission }] }
// ordered oldest-first, ready for lib/commission-history.js.
export function getCommissionHistoryByValidator() {
    // `stake` is selected because it is the ONLY way to tell an era the
    // validator was actually elected in from one it was not.
    //
    // staking.erasValidatorPrefs is a ValueQuery double map — no Option — so
    // querying it for an era in which the validator was NOT in the active set
    // returns the DEFAULT ValidatorPrefs, and getCommissionPercent reads that
    // as 0%. The history scan loops the CURRENT validator set over the last N
    // eras, so every validator that joined the set recently has a run of
    // {commission: 0, stake: 0} rows for the eras before it joined.
    //
    // Reading those as real history turns "this validator was not elected yet"
    // into "this validator raised its commission from 0% to 1%" — a fabricated
    // accusation against a named operator on a page they cannot reply on, which
    // is precisely what lib/commission-history.js is written to avoid.
    // computeValidatorScorecard already filters `Number(h.stake) > 0` for the
    // same reason; the filtering happens in the caller so this function stays a
    // plain read.
    //
    // No ORDER BY: summarizeCommissionHistory sorts by era itself, and asking
    // SQLite for (address, era) order forced a temp B-tree on top of a
    // non-covering index scan for nothing.
    const rows = db.prepare(
        'SELECT address, era, commission, stake FROM validator_history'
    ).all();
    const out = Object.create(null);
    for (const r of rows) {
        if (!r || !r.address) continue;
        (out[r.address] || (out[r.address] = [])).push({
            era: Number(r.era),
            commission: Number(r.commission),
            stake: Number(r.stake)
        });
    }
    return out;
}

// --- era reward summaries (stake picker APR) ---
export function upsertEraRewardSummary(summary) {
    if (!summary || !Number.isInteger(Number(summary.era))) return;
    db.prepare('INSERT OR REPLACE INTO era_reward_summary(era,reward,total_points,validators,fetched_at) VALUES(?,?,?,?,?)')
        .run(Number(summary.era), Number(summary.reward) || 0, Number(summary.totalPoints) || 0,
            JSON.stringify(summary.validators || {}), Date.now());
}
// Also read on the request path by the validator page (server.js nominatorApySummaries, memoised); a range on the
// INTEGER PRIMARY KEY, pinned by test/nominator-apy-routes.test.js.
export const ERA_REWARD_SUMMARIES_SQL = 'SELECT era, reward, total_points AS totalPoints, validators FROM era_reward_summary WHERE era >= ? ORDER BY era ASC';
export function getEraRewardSummaries(fromEra = 0) {
    return db.prepare(ERA_REWARD_SUMMARIES_SQL)
        .all(Number(fromEra) || 0)
        .map(r => {
            let validators = {};
            try { validators = JSON.parse(r.validators || '{}') || {}; } catch (e) { validators = {}; }
            return { era: Number(r.era), reward: Number(r.reward), totalPoints: Number(r.totalPoints), validators };
        });
}
export function pruneEraRewardSummaries(belowEra) {
    db.prepare('DELETE FROM era_reward_summary WHERE era < ?').run(Number(belowEra) || 0);
}

// --- holders ---
export function replaceHolders(list, meta) {
    runTx(() => {
        db.prepare('DELETE FROM holders').run();
        const stmt = db.prepare('INSERT OR REPLACE INTO holders(address,rank,name,balance,share) VALUES(?,?,?,?,?)');
        list.forEach(h => stmt.run(h.address, h.rank ?? null, h.name ?? null, h.balance ?? 0, h.share ?? 0));
    });
    setSyncState('holders', { totalCount: meta.totalCount, lastSync: meta.lastSync, status: meta.status });
}
export function getHolders() {
    const holders = db.prepare("SELECT address, rank, COALESCE(name, 'Unknown') AS name, balance, share FROM holders ORDER BY rank ASC").all();
    const s = getSyncState('holders');
    return { holders, totalCount: s.totalCount ?? holders.length, lastSync: s.lastSync ?? 0, status: s.status ?? 'Initializing' };
}
export function getHolderRank(address) {
    // Audit F-053: the holders table is a top-500 snapshot, and this returned
    // 0 for everyone outside it — which the account page then printed as
    // "rank 0", i.e. better than rank 1. Unknown is null, not zero.
    const row = db.prepare('SELECT rank FROM holders WHERE address = ?').get(address);
    return row ? row.rank : null;
}

// --- transactions ---
const TX_COLS = 'hash, from_addr AS "from", to_addr AS "to", block, method, amount, numeric_amount AS numericAmount, value, status, timestamp, event_index AS eventIndex, block_hash AS blockHash, event_derived AS eventDerived';
export function insertTransactions(list) {
    if (!list || !list.length) return 0;
    let added = 0;
    runTx(() => {
        const stmt = db.prepare('INSERT OR IGNORE INTO transactions(hash,from_addr,to_addr,block,method,amount,numeric_amount,value,status,timestamp,event_index,block_hash,event_derived) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const t of list) {
            if (!t || !t.hash) continue;
            const r = stmt.run(t.hash, t.from ?? null, t.to ?? null, t.block ?? null, t.method ?? null,
                t.amount ?? null, t.numericAmount ?? 0, t.value ?? null, t.status ?? null, t.timestamp ?? null,
                t.eventIndex ?? null, t.blockHash ?? null, t.eventDerived ? 1 : 0);
            added += r.changes;
        }
    });
    return added;
}
// Treasury payouts are rows here for the account pages; the chain-wide list and charts stay balances.Transfer.
const TRANSFERS_ONLY = "method IS NOT 'treasury.Awarded'";
// Each row also carries its event's extrinsicIndex and txHash (events.hash = block_hash-event_index), one primary key
// seek per row, joined after the list is cut. hash stays the row id.
export const RECENT_TRANSACTIONS_SQL = `SELECT p.*, e.extrinsic_index AS extrinsicIndex, e.tx_hash AS txHash
        FROM (SELECT ${TX_COLS} FROM transactions WHERE ${TRANSFERS_ONLY} ORDER BY block DESC, timestamp DESC LIMIT ?) p
        LEFT JOIN events e ON e.hash = p.blockHash || '-' || p.eventIndex
        ORDER BY p.block DESC, p.timestamp DESC`;
export function getRecentTransactions(limit) {
    return db.prepare(RECENT_TRANSACTIONS_SQL).all(limit);
}
// The same two fields for transfer rows read from the chain (/api/transactions/older): null when the event is not stored.
export function withEventExtrinsic(rows) {
    const stmt = db.prepare('SELECT extrinsic_index AS extrinsicIndex, tx_hash AS txHash FROM events WHERE hash = ?');
    return rows.map(r => ({ ...r, ...(stmt.get(`${r.blockHash}-${r.eventIndex}`) || { extrinsicIndex: null, txHash: null }) }));
}
// Keyset paging, newest first: before = { block, rowId } resumes strictly below that row; rowid breaks ties in a block.
// Phrased as a block range, so an index with block right after its equality columns seeks straight to the cursor.
const PAGE_ORDER = 'ORDER BY block DESC, rowid DESC LIMIT ?';
function olderThan(before, block = 'block', rowid = 'rowid') {
    return before
        ? { sql: ` AND ${block} <= ? AND (${block} < ? OR ${rowid} < ?)`, args: [before.block, before.block, before.rowId] }
        : { sql: '', args: [] };
}
// Audit F-080: rows written before the writer normalised (and any imported
// by the old backfill) may carry a different SS58 prefix for the same
// AccountId. Callers pass the normalised form plus the raw one they were
// given, so an account's history is complete during and after the
// transition. Both are indexed columns, so the OR stays cheap.
function txAddressMatch(address, altAddress) {
    return altAddress && altAddress !== address
        ? { sql: '(from_addr IN (?, ?) OR to_addr IN (?, ?))', args: [address, altAddress, address, altAddress] }
        : { sql: '(from_addr = ? OR to_addr = ?)', args: [address, address] };
}
// Each row also carries its event's extrinsicIndex and txHash (events.hash = block_hash-event_index), joined after the page is cut.
export function getTransactionsByAddress(address, limit, altAddress = null, before = null) {
    const match = txAddressMatch(address, altAddress), page = olderThan(before);
    return db.prepare(`SELECT p.*, e.extrinsic_index AS extrinsicIndex, e.tx_hash AS txHash
        FROM (SELECT ${TX_COLS}, rowid AS rowId FROM transactions WHERE ${match.sql}${page.sql} ${PAGE_ORDER}) p
        LEFT JOIN events e ON e.hash = p.blockHash || '-' || p.eventIndex
        ORDER BY p.block DESC, p.rowId DESC`).all(...match.args, ...page.args, limit);
}
export function countTransactionsByAddress(address, altAddress = null) {
    const match = txAddressMatch(address, altAddress);
    return db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE ${match.sql}`).get(...match.args).n;
}
export function countTransactions() {
    // O(1) via the trigger-maintained counter. The miss path is a CACHED scan,
    // not a bare COUNT(*) per call — see countRowsCached (audit F-140).
    const row = db.prepare("SELECT n FROM table_counts WHERE name = 'transactions'").get();
    return row && row.n != null ? row.n : countRowsCached('transactions');
}
// How many rows getRecentTransactions could list: the counter less the treasury payouts, whose number is one scan
// cached for COUNTER_FALLBACK_TTL_MS (a payout is rare, so the total is at most that long out by the newest ones).
export function countRecentTransactions() {
    const others = cachedCount('transactions:not-listed', () => db.prepare(`SELECT COUNT(*) AS c FROM transactions WHERE NOT (${TRANSFERS_ONLY})`).get().c);
    return Math.max(0, countTransactions() - others);
}

// --- blocks ---
export function insertBlocks(list) {
    if (!list || !list.length) return;
    runTx(() => {
        // A block scanned while the identity read failed carries no author name (null, not 'Unknown'):
        // a REPLACE then keeps the name already stored, and the healing pass (lib/identity-heal.js)
        // fills the rest. The old row is read inside the same statement, before it is replaced. The stored
        // name is kept only for the SAME author: a re-scan (reorg repair) with another author stores NULL.
        const stmt = db.prepare('INSERT OR REPLACE INTO blocks(number,hash,author_address,author_name,extrinsics_count,events_count,timestamp) VALUES(?,?,?,COALESCE(?, (SELECT author_name FROM blocks WHERE number = ? AND author_address = ?)),?,?,?)');
        for (const b of list) stmt.run(b.number, b.hash ?? null, b.authorAddress ?? null, b.authorName ?? null, b.number, b.authorAddress ?? null, b.extrinsicsCount ?? 0, b.eventsCount ?? 0, b.timestamp ?? null);
    });
}
export function getRecentBlocks(limit) {
    return db.prepare("SELECT number, hash, author_address AS authorAddress, COALESCE(author_name, 'Unknown') AS authorName, extrinsics_count AS extrinsicsCount, events_count AS eventsCount, timestamp FROM blocks ORDER BY number DESC LIMIT ?").all(limit);
}
export function hasBlock(number) {
    return !!db.prepare('SELECT 1 FROM blocks WHERE number = ?').get(number);
}
export function countBlocks() {
    return db.prepare('SELECT COUNT(*) AS c FROM blocks').get().c;
}

// Audit F-141 — DELETED: `getBlocksMinMax()`. Its doc comment claimed the
// chain indexer used it to decide backfill-vs-catch-up; it did not, and had
// not for as long as syncChainIndex has existed. That indexer tracks its own
// watermarks in sync-state (`oldestScannedBlock` / `latestScannedBlock`),
// which is the whole point — a MIN/MAX over `blocks` describes rows that
// happen to be present, not heights that have been SCANNED, so the two
// disagree exactly when there are gaps, i.e. precisely when it matters.
// The comment being confidently wrong is why this is deleted and not kept:
// the next reader would have reached for it as the coverage source and
// silently reported a hole-ridden range as complete.

// Return ranges of missing block numbers WITHIN the indexed range. Uses
// SQLite's LEAD() window function (available since 3.25) to find every
// pair of adjacent rows whose `number` differs by more than one and reports
// the implied gap. Ordered newest-first so the gap-fill pass works on the
// freshest missing blocks first (most useful to users browsing recent
// activity), then walks back over time.
// ─── Network analytics aggregates ──────────────────────────────────────────
// Daily time-series of the on-chain activity we already index. Returned as
// an object of named series; each series is an array of { day, value } where
// `day` is an ISO date string ('YYYY-MM-DD') in UTC. The window is bounded
// by `sinceTs` so a 30-day chart doesn't have to scan the whole blocks table.
//
// Grouping math: ((timestamp / 86_400_000) | 0) gives the UTC day number
// since epoch. We expand back to a date string in JS rather than via SQLite
// strftime because chain timestamps are millis (strftime wants seconds) and
// converting once at the boundary is clearer than doing it in every query.
export function getDailyAnalytics(sinceTs) {
    const since = Number(sinceTs) || 0;
    const dayToISO = (n) => new Date(n * 86400000).toISOString().substring(0, 10);

    const txRows = db.prepare(`
        SELECT CAST(timestamp / 86400000 AS INTEGER) AS day,
               COUNT(*) AS txCount,
               COALESCE(SUM(numeric_amount), 0) AS txVolume
        FROM transactions
        WHERE timestamp >= ? AND ${TRANSFERS_ONLY}
        GROUP BY day
        ORDER BY day ASC
    `).all(since);

    const blockRows = db.prepare(`
        SELECT CAST(timestamp / 86400000 AS INTEGER) AS day,
               COUNT(*) AS blockCount,
               AVG(extrinsics_count) AS avgExtrinsics,
               AVG(events_count) AS avgEvents
        FROM blocks
        WHERE timestamp >= ?
        GROUP BY day
        ORDER BY day ASC
    `).all(since);

    // Active addresses per UTC day. UNION (not UNION ALL) de-duplicates
    // address×day pairs, so an account that sent AND received on the same
    // day is counted once. SQLite's UNION builds the intermediate set in
    // memory; fine for 30-day windows of typical chain volume.
    const addrRows = db.prepare(`
        SELECT day, COUNT(DISTINCT addr) AS activeAddresses FROM (
            SELECT CAST(timestamp / 86400000 AS INTEGER) AS day, from_addr AS addr
            FROM transactions WHERE timestamp >= ? AND from_addr IS NOT NULL AND from_addr <> 'System' AND ${TRANSFERS_ONLY}
            UNION
            SELECT CAST(timestamp / 86400000 AS INTEGER) AS day, to_addr AS addr
            FROM transactions WHERE timestamp >= ? AND to_addr IS NOT NULL AND to_addr <> '' AND ${TRANSFERS_ONLY}
        )
        GROUP BY day
        ORDER BY day ASC
    `).all(since, since);

    // Cumulative treasury PDEX awarded (across all eras present in the
    // governance index). Falls back to an empty series if the treasury
    // crawler hasn't populated `resolved_block` yet on any rows.
    const treasuryRows = db.prepare(`
        SELECT CAST(resolved_at / 86400000 AS INTEGER) AS day,
               SUM(CAST(value AS REAL)) AS awardedPdex
        FROM treasury_proposals
        WHERE status = 'awarded' AND resolved_at >= ?
        GROUP BY day
        ORDER BY day ASC
    `).all(since);

    return {
        txCount:         txRows.map(r => ({ day: dayToISO(r.day), value: Number(r.txCount) || 0 })),
        txVolume:        txRows.map(r => ({ day: dayToISO(r.day), value: Number(r.txVolume) || 0 })),
        blocks:          blockRows.map(r => ({ day: dayToISO(r.day), value: Number(r.blockCount) || 0 })),
        avgExtrinsics:   blockRows.map(r => ({ day: dayToISO(r.day), value: Number(r.avgExtrinsics) || 0 })),
        activeAddresses: addrRows.map(r => ({ day: dayToISO(r.day), value: Number(r.activeAddresses) || 0 })),
        treasuryAwarded: treasuryRows.map(r => ({ day: dayToISO(r.day), value: Number(r.awardedPdex) || 0 }))
    };
}

// Find gaps in the indexed block range. The LEAD() window walks the blocks
// table in primary-key order, so an unbounded call is O(rows) — fine during a
// one-off audit, but far too expensive to run every indexer tick once the
// table has millions of rows. Pass `sinceBlock` to bound the scan to a recent
// window (WHERE number >= sinceBlock uses the PK index): steady-state holes only
// ever appear near the head, so that's all we need to scan most of the time.
// Audit F-047 (round 2). `untilBlock` is new, and it is what makes the "full"
// scan bounded.
//
// The LEAD window walks `blocks` in primary-key order, so an UNBOUNDED call is
// O(rows) — on a 12.8M-row table that is seconds of synchronous work, and
// node:sqlite is synchronous, so it blocks the event loop for its whole
// duration. Round 1 throttled it to hourly and capped the RESULT count, which
// the round-2 audit correctly called out as not a fix: hourly still blocks, and
// LIMIT bounds the rows returned, not the rows scanned.
//
// With both bounds the caller can sweep the whole history across many ticks in
// windows, so no single call is O(table) in ANY worker configuration —
// including WORKERS<=1, where the indexer is also the HTTP server and a
// multi-second stall is user-visible as a gateway timeout.
//
// SEAM SNAPPING. Bounding the window reintroduces F-005's blind spot at every
// window edge, which a test caught before this shipped. LEAD only sees a hole
// BETWEEN two rows that are both inside the window, so a hole straddling a seam
// is invisible to BOTH neighbours:
//
//   stored: … 4998 4999 | ✗✗✗ 5000-5009 ✗✗✗ | 5010 5011 …
//   window [5001,7500]  → contains 5010, but 4999 is below it → no predecessor
//   window [2501,5000]  → contains 4999, but 5010 is above it → no successor
//
// A seam is an arbitrary arithmetic boundary, so a hole landing on one would go
// unrepaired forever while `knownGapBlocks` reported zero — silent, permanent,
// and worse than the slow scan this replaced.
//
// The fix is to widen each raw window out to the nearest STORED row on each
// side. A gap's predecessor is by definition the row immediately below its
// start and its successor the row immediately above its end, so including one
// row beyond each edge makes every straddling hole fully interior to the
// window. Both lookups are O(log n) seeks on the `number` primary key, and the
// widening only ever spans a hole — which contains no rows to scan.
export function getBlockGaps(limit = 50, sinceBlock = null, untilBlock = null) {
    // Snap OUTWARD to real rows before building the range predicate.
    if (sinceBlock != null) {
        const below = db.prepare('SELECT MAX(number) AS n FROM blocks WHERE number < ?').get(sinceBlock);
        if (below && below.n != null) sinceBlock = below.n;
    }
    if (untilBlock != null) {
        const above = db.prepare('SELECT MIN(number) AS n FROM blocks WHERE number > ?').get(untilBlock);
        if (above && above.n != null) untilBlock = above.n;
    }
    const conds = [];
    const args = [];
    if (sinceBlock != null) { conds.push('number >= ?'); args.push(sinceBlock); }
    if (untilBlock != null) { conds.push('number <= ?'); args.push(untilBlock); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = db.prepare(`
        SELECT (number + 1) AS gapStart,
               (next_num - 1) AS gapEnd,
               (next_num - number - 1) AS gapSize
        FROM (
            SELECT number, LEAD(number) OVER (ORDER BY number) AS next_num
            FROM blocks
            ${where}
        )
        WHERE next_num IS NOT NULL AND next_num - number > 1
        ORDER BY number DESC
        LIMIT ?
    `);
    return stmt.all(...args, limit);
}

// Audit F-005: getBlockGaps() uses LEAD, so it can only see a hole BETWEEN two
// stored rows. If the newest or oldest blocks of the claimed range are missing
// entirely there is no "next row" to compare against and the hole is invisible
// — the exact blind spot that lets a post-outage suffix hole go unnoticed.
//
// This reports the two edge cases explicitly, given the watermarks the indexer
// claims to have covered. Both queries are MIN/MAX on the primary key, so this
// is cheap enough to call on a normal tick (unlike the LEAD window scan).
// F-007: the stored (number, hash) pairs for a height range, so the reorg
// sweep can compare them against the chain's canonical hashes. Range reads on
// the PK — cheap at any table size.
export function getBlockHashesRange(fromNumber, toNumber) {
    return db.prepare('SELECT number, hash FROM blocks WHERE number >= ? AND number <= ?')
        .all(fromNumber, toNumber);
}

// F-007 repair: delete every row at this height that does not carry the
// canonical hash. Implementation + tests in lib/id-migration.js. The links of
// the deleted events go with them.
export function deleteForkRows(blockNumber, canonicalHash) {
    const out = deleteForkRowsImpl(db, blockNumber, canonicalHash), n = Number(blockNumber);
    if (!out.skipped) out.links = db.prepare('DELETE FROM event_accounts WHERE block = ? AND event_hash NOT IN (SELECT hash FROM events WHERE block = ?)').run(n, n).changes;
    return out;
}

// F-008: transfer events (balances.Transfer, and treasury.Awarded payouts) for
// a block range, feeding the transactions backfill. Same row shape the operator
// backfill script reads, so lib/tx-from-event.js's buildTxRowFromEventRow consumes both.
export function getTransferEventRowsRange(fromBlock, toBlock) {
    return db.prepare(`
        SELECT block, event_index AS eventIndex, section, method, data, timestamp, block_hash AS blockHash, status
          FROM events
         WHERE ((section = 'balances' AND method = 'Transfer') OR (section = 'treasury' AND method = 'Awarded'))
           AND block >= ? AND block <= ?
    `).all(fromBlock, toBlock);
}

export function getEdgeGaps(oldestClaimed, latestClaimed) {
    const row = db.prepare('SELECT MIN(number) AS lo, MAX(number) AS hi FROM blocks').get();
    const out = [];
    if (!row || row.lo == null) return out;      // empty table: nothing to compare
    const lo = Number(row.lo), hi = Number(row.hi);
    if (oldestClaimed != null && Number(oldestClaimed) > 0 && lo > Number(oldestClaimed)) {
        out.push({ kind: 'prefix', gapStart: Number(oldestClaimed), gapEnd: lo - 1, gapSize: lo - Number(oldestClaimed) });
    }
    if (latestClaimed != null && hi < Number(latestClaimed)) {
        out.push({ kind: 'suffix', gapStart: hi + 1, gapEnd: Number(latestClaimed), gapSize: Number(latestClaimed) - hi });
    }
    return out;
}

// --- events ---
function mapEventRow(r) {
    let data = null;
    try { data = JSON.parse(r.data); } catch (e) { }
    return { ...r, data };
}
// A signer name stored as NULL means "the identity read failed when this was indexed"; it reads as
// Unknown until the healing pass (lib/identity-heal.js) names it.
const eventCols = (p = '') => `${p}hash, ${p}tx_hash AS txHash, ${p}block_hash AS blockHash, ${p}block, ${p}event_index AS eventIndex, ${p}extrinsic_index AS extrinsicIndex, ${p}section, ${p}method, ${p}data, ${p}signer_address AS signerAddress, COALESCE(${p}signer_name, 'Unknown') AS signerName, ${p}timestamp, ${p}status`;
const EVENT_COLS = eventCols();
const EVENT_COLS_E = eventCols('e.');   // the same columns from events joined as e
// Link rows for the accounts an event names (e.accounts, set by lib/account-links.js); returns how many were new.
function linkEvent(stmt, e, rowid) {
    let added = 0;
    if (e.block != null && rowid != null) for (const a of e.accounts || []) added += stmt.run(a, e.block, rowid, e.hash).changes;
    return added;
}
// --- every transaction by its hash (lib/tx-lookup.js) ---
// Made only when TX_LOOKUP is switched on, so it is not in SCHEMA. Without a second index: a row is found by its hash, and
// rows of a replaced block do no harm, because each is compared with the events when it is read.
let keepTxBlocks = false;
const TX_PUT_SQL = 'INSERT OR IGNORE INTO tx_blocks(tx, block) VALUES(?,?)';
// Only blocks with more than the time stamp are looked into. CROSS JOIN keeps that order: first the blocks, then their events.
export const TX_FILL_SQL = `SELECT DISTINCT e.tx_hash AS hash, e.block FROM blocks b CROSS JOIN events e ON e.block = b.number
    WHERE b.number BETWEEN ? AND ? AND b.extrinsics_count IS NOT 1 AND e.extrinsic_index > 0 AND e.tx_hash != ''`;
export function hasTxBlocks() { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tx_blocks'").get(); }
export function startTxBlocks() {
    db.exec('CREATE TABLE IF NOT EXISTS tx_blocks(tx INTEGER NOT NULL, block INTEGER NOT NULL, PRIMARY KEY(tx, block)) WITHOUT ROWID');
    keepTxBlocks = true;
}
export function stopTxBlocks() { keepTxBlocks = false; }
// For insertEvents: writes one transaction. A table dropped while the explorer runs never costs a block its events.
function txBlockWriter() {
    const safe = (f) => { try { return f(); } catch (err) { if (!/no such table/.test(err.message)) throw err; keepTxBlocks = false; return null; } };
    const put = keepTxBlocks ? safe(() => db.prepare(TX_PUT_SQL)) : null;
    return (e) => { if (put && keepTxBlocks && e.txHash && e.extrinsicIndex > 0 && e.block != null) safe(() => put.run(txKey(e.txHash), e.block)); };
}
// The read stands outside the write lock.
export function fillTxBlocks(from, to) {
    const rows = db.prepare(TX_FILL_SQL).all(from, to);
    if (rows.length) runTx(() => { const put = db.prepare(TX_PUT_SQL); for (const r of rows) put.run(txKey(r.hash), r.block); });
    return rows.length;
}
// The blocks whose stored events carry this very hash, newest first.
export function getTxBlocks(hash, limit = 8) {
    if (!hasTxBlocks()) return [];
    const same = db.prepare('SELECT 1 FROM events WHERE block = ? AND tx_hash = ? LIMIT 1'), found = [];
    for (const { block } of db.prepare('SELECT block FROM tx_blocks WHERE tx = ? ORDER BY block DESC').iterate(txKey(hash))) {
        if (same.get(block, hash)) found.push(block);
        if (found.length >= limit) break;
    }
    return found;
}

const LINK_SQL = 'INSERT OR IGNORE INTO event_accounts(address,block,event_rowid,event_hash) VALUES(?,?,?,?)';
export function insertEvents(list) {
    if (!list || !list.length) return;
    runTx(() => {
        const stmt = db.prepare('INSERT OR IGNORE INTO events(hash,tx_hash,block_hash,block,event_index,extrinsic_index,section,method,data,signer_address,signer_name,timestamp,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
        const link = db.prepare(LINK_SQL), stored = db.prepare('SELECT rowid FROM events WHERE hash = ?');
        const putTx = txBlockWriter();
        let eraEnd = null;
        for (const e of list) {
            if (!e || !e.hash) continue;
            // #196: an era's end is recorded on the same path; the latest write wins, so a reorg's canonical rescan
            // replaces a fork's row.
            if (isEraPaid(e) && e.block != null) {
                const era = parseEraPaid(e.data);
                if (era != null) (eraEnd || (eraEnd = db.prepare(ERA_END_REPLACE_SQL))).run(era, e.block, e.timestamp ?? null);
            }
            const r = stmt.run(e.hash, e.txHash ?? null, e.blockHash ?? null, e.block ?? null, e.eventIndex ?? null,
                e.extrinsicIndex ?? null, e.section ?? null, e.method ?? null, JSON.stringify(e.data ?? null),
                e.signerAddress ?? null, e.signerName ?? null, e.timestamp ?? null, e.status ?? null);
            putTx(e);
            // An event already stored keeps its rowid, so its links are keyed by that one.
            if (e.accounts?.length) linkEvent(link, e, r.changes ? r.lastInsertRowid : stored.get(e.hash)?.rowid);
        }
    });
}
// Links for events already stored (the account-links backfill, rows with rowId); returns how many were new.
export function insertEventAccounts(list) {
    if (!list || !list.length) return 0;
    return runTx(() => {
        const link = db.prepare(LINK_SQL);
        return list.reduce((added, e) => added + (e && e.hash ? linkEvent(link, e, e.rowId) : 0), 0);
    });
}
// One block as the chain index holds it, for lib/stored-events.js to judge: the block row, whether the chain index has an
// open failure for the height, and every event row stored at it, whatever block hash it carries.
export function getStoredBlockEvents(number) {
    return {
        block: db.prepare('SELECT hash, events_count AS eventsCount, timestamp FROM blocks WHERE number = ?').get(number) || null,
        failed: !!db.prepare("SELECT 1 FROM scan_failures WHERE indexer = 'chain_index' AND block = ?").get(number),
        rows: db.prepare(`SELECT ${EVENT_COLS} FROM events WHERE block = ? ORDER BY event_index`).all(number)
    };
}
// Every stored event in a block range, with its rowid, for the account-links backfill.
export function getEventRowsRange(fromBlock, toBlock) {
    return db.prepare(`SELECT ${EVENT_COLS}, rowid AS rowId FROM events WHERE block >= ? AND block <= ?`).all(fromBlock, toBlock);
}
// Oldest and newest stored event block, { lo, hi } (nulls when empty); one subquery each so both are index seeks.
export function getEventBlockSpan() {
    return db.prepare('SELECT (SELECT MIN(block) FROM events) AS lo, (SELECT MAX(block) FROM events) AS hi').get();
}
// routine: false leaves out system.ExtrinsicSuccess, the result every extrinsic that worked reports. IS NOT, so a row with
// no section or method is still listed. Nothing indexes the method, and on a full history the index may not be built at boot,
// so the read is bounded instead: it walks idx_events_block from the newest row, stops at the limit, and never looks past the
// newest EVENT_SCAN_ROWS rows. Fewer than limit come back when those rows hold fewer.
export const EVENT_SCAN_ROWS = 50000;
export const RECENT_EVENTS_SQL = `SELECT * FROM (SELECT ${EVENT_COLS} FROM events INDEXED BY idx_events_block ORDER BY block DESC, event_index DESC LIMIT ?)
    WHERE section IS NOT 'system' OR method IS NOT 'ExtrinsicSuccess' LIMIT ?`;
export function getRecentEvents(limit, { routine = true, scanRows = EVENT_SCAN_ROWS } = {}) {
    const rows = routine ? db.prepare(`SELECT ${EVENT_COLS} FROM events ORDER BY block DESC, event_index DESC LIMIT ?`).all(limit)
        : db.prepare(RECENT_EVENTS_SQL).all(scanRows, limit);
    return rows.map(mapEventRow);
}
// An account's events: the ones it signed, plus the ones naming it (event_accounts). Each branch reads one page in
// index order and the outer query merges them; UNION drops an event both branches return, so a linker regression
// cannot list it twice (lib/account-links.js never links the signer).
export function accountEventsQuery(address, limit, before = null) {
    const signed = olderThan(before), named = olderThan(before, 'l.block', 'l.event_rowid');
    return {
        sql: `SELECT * FROM (SELECT ${EVENT_COLS}, rowid AS rowId FROM events WHERE signer_address = ?${signed.sql} ${PAGE_ORDER})
            UNION
            SELECT * FROM (SELECT ${EVENT_COLS_E}, e.rowid AS rowId
                FROM event_accounts l JOIN events e ON e.rowid = l.event_rowid AND e.hash = l.event_hash
                WHERE l.address = ?${named.sql} ORDER BY l.block DESC, l.event_rowid DESC LIMIT ?)
            ORDER BY block DESC, rowId DESC LIMIT ?`,
        args: [address, ...signed.args, limit, address, ...named.args, limit, limit]
    };
}
export function getEventsByAddress(address, limit, before = null) {
    const q = accountEventsQuery(address, limit, before);
    return db.prepare(q.sql).all(...q.args).map(mapEventRow);
}
// Recent offline reports and slashes naming a validator (lib/nomination-status-chain.js): imOnline.SomeOffline links
// only the offline validators (lib/account-links.js rule 4), SlashReported and Slashed link the staker. One seek on the
// event_accounts primary key (address, block), newest first.
export function getValidatorIncidents(address, sinceBlock = 0, limit = 20) {
    return db.prepare(`SELECT l.block AS block, e.section || '.' || e.method AS kind
        FROM event_accounts l JOIN events e ON e.rowid = l.event_rowid AND e.hash = l.event_hash
        WHERE l.address = ? AND l.block >= ?
          AND ((e.section = 'imOnline' AND e.method = 'SomeOffline') OR (e.section = 'staking' AND e.method IN ('SlashReported', 'Slashed')))
        ORDER BY l.block DESC, l.event_rowid DESC LIMIT ?`).all(address, sinceBlock, limit).map(r => ({ block: r.block, kind: r.kind }));
}
// Proxy events that may make an account a proxy of another (lib/proxied-stashes.js): proxy.ProxyAdded naming it as
// the delegatee and proxy.PureCreated naming it as the spawner, linked (event_accounts) or signed by it (an Any proxy
// adding itself another type through proxy.proxy). Each branch looks at the account's newest PROXY_SCAN_ROWS rows
// only (the 5,000-row window: an older proxy event of a very busy account is not seen), so a busy account costs a
// bounded read; newest first, at most limit. The signer branch is seeked by idx_events_signer_block (events(signer_address,
// block)), created idempotently by the migrator process's index check in initDb for a fresh or small table and by migrate-add-indexes.mjs
// for a large one (test/validator-rollout-s7.test.js pins the plan).
const PROXY_SCAN_ROWS = 5000;
// The signer branch needs idx_events_signer_block. The production table is large and the index is built out-of-band
// (migrate-add-indexes.mjs), so it is checked once per database handle (cached for the process) and, when missing, the
// branch is skipped and the answer is partial. The request path never builds the index.
let signerIndexCheck = null; // { handle, present }
function hasSignerIndex() {
    if (signerIndexCheck && signerIndexCheck.handle === db) return signerIndexCheck.present;
    const present = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_events_signer_block'").get();
    signerIndexCheck = { handle: db, present };
    if (!present) console.warn('[db] idx_events_signer_block is MISSING: /api/proxied-stashes skips its signer branch and answers partial. ' +
        'Run `node --experimental-sqlite migrate-add-indexes.mjs` (a person, off-peak: building it on a large table takes time).');
    return present;
}
export function getProxyEventsChecked(address, limit = 200) {
    const kinds = "section = 'proxy' AND method IN ('ProxyAdded', 'PureCreated')";
    const linked = `SELECT ${EVENT_COLS_E}, e.rowid AS rowId FROM (SELECT block, event_rowid, event_hash FROM event_accounts WHERE address = ? ORDER BY block DESC, event_rowid DESC LIMIT ${PROXY_SCAN_ROWS}) l
                JOIN events e ON e.rowid = l.event_rowid AND e.hash = l.event_hash WHERE e.${kinds}`;
    if (!hasSignerIndex()) {
        const rows = db.prepare(`SELECT * FROM (${linked}) ORDER BY block DESC, rowId DESC LIMIT ?`).all(address, limit).map(mapEventRow);
        // A standing limit of this server (the index is only added by an operator), not a failed read: limited, not partial.
        return { rows, partial: false, limited: true, reason: 'SIGNER_INDEX_MISSING' };
    }
    const rows = db.prepare(`SELECT * FROM (
            ${linked}
            UNION
            SELECT ${EVENT_COLS}, rowid AS rowId FROM (SELECT rowid, * FROM events WHERE signer_address = ? ORDER BY block DESC, rowid DESC LIMIT ${PROXY_SCAN_ROWS}) WHERE ${kinds}
        ) ORDER BY block DESC, rowId DESC LIMIT ?`).all(address, address, limit).map(mapEventRow);
    return { rows, partial: false };
}
export function getProxyEventsFor(address, limit = 200) {
    return getProxyEventsChecked(address, limit).rows;
}
// Two index counts: this sum assumes the two sets are disjoint, i.e. that the signer is never linked.
export function countEventsByAddress(address) {
    return db.prepare('SELECT (SELECT COUNT(*) FROM events WHERE signer_address = ?) + (SELECT COUNT(*) FROM event_accounts WHERE address = ?) AS n')
        .get(address, address).n;
}
export function countEvents() {
    // O(1) via the trigger-maintained counter (see table_counts). The miss path
    // is a CACHED scan, not a bare COUNT(*) per call — see countRowsCached
    // (audit F-140).
    const row = db.prepare("SELECT n FROM table_counts WHERE name = 'events'").get();
    return row && row.n != null ? row.n : countRowsCached('events');
}

// --- validator history & triggers ---
export function upsertValidatorHistory(rows) {
    if (!rows || !rows.length) return;
    runTx(() => {
        const stmt = db.prepare('INSERT OR REPLACE INTO validator_history(era,address,commission,stake,apy) VALUES(?,?,?,?,?)');
        for (const r of rows) stmt.run(r.era, r.address, r.commission ?? 0, r.stake ?? 0, r.apy ?? 0);
    });
}
export function getValidatorHistory(address) {
    return db.prepare('SELECT era, commission, stake, apy FROM validator_history WHERE address = ? ORDER BY era DESC').all(address);
}
// Audit F-141 — DELETED: `countValidatorHistoryEras(address)`. No caller in
// server.js, email.js, the .mjs tools or the tests. Anything that wanted the
// era count already had the rows: every consumer calls getValidatorHistory()
// and reads `.length`, so a second round-trip to COUNT(*) was strictly worse.
// Kept deleted rather than "just an export" because a plausible-looking
// counter invites exactly that redundant query in a request path.
// Audit F-115. This used to DELETE every trigger for the address and re-insert
// from whatever the caller had just computed — and the caller computes from the
// last 30 eras only, while `validator_history` is UPSERTed and keeps everything.
// So a validator who spiked commission 40 eras ago had that permanently erased
// on the next sync: the evidence was still in validator_history, and the table
// meant to summarise it had quietly dropped it.
//
// Now it MERGES. Triggers are keyed (address, era) and derived deterministically
// from history, so re-deriving the same era produces the same row and a merge is
// idempotent — while an era outside the current window is simply left alone.
//
// The name is kept because callers pass a full recomputation, but the semantics
// are "record these", not "these are now the only ones".
export function mergeValidatorTriggers(address, triggers) {
    if (!triggers || !triggers.length) return;
    runTx(() => {
        const stmt = db.prepare('INSERT OR REPLACE INTO validator_triggers(address,era,prev_commission,new_commission,timestamp) VALUES(?,?,?,?,?)');
        for (const t of triggers) stmt.run(address, t.era, t.prevCommission ?? 0, t.newCommission ?? 0, t.timestamp ?? Date.now());
    });
}

// Wipe-and-write. Retained ONLY for a caller that has genuinely recomputed from
// the complete stored history and needs to drop triggers that no longer hold
// (e.g. after a history correction). Using this with a windowed history is the
// F-115 bug.
export function replaceValidatorTriggers(address, triggers) {
    runTx(() => {
        db.prepare('DELETE FROM validator_triggers WHERE address = ?').run(address);
        const stmt = db.prepare('INSERT OR REPLACE INTO validator_triggers(address,era,prev_commission,new_commission,timestamp) VALUES(?,?,?,?,?)');
        for (const t of (triggers || [])) stmt.run(address, t.era, t.prevCommission ?? 0, t.newCommission ?? 0, t.timestamp ?? Date.now());
    });
}
export function getValidatorTriggers(address) {
    return db.prepare('SELECT era, prev_commission AS prevCommission, new_commission AS newCommission, timestamp FROM validator_triggers WHERE address = ? ORDER BY era DESC').all(address);
}

// --- staking rewards (claimed payouts) ---
export function insertStakingRewards(list) {
    if (!list || !list.length) return 0;
    let added = 0;
    runTx(() => {
        const stmt = db.prepare('INSERT OR IGNORE INTO staking_rewards(id,stash,amount,era,validator,block,block_hash,event_index,timestamp) VALUES(?,?,?,?,?,?,?,?,?)');
        for (const r of list) {
            if (!r || !r.id) continue;
            const res = stmt.run(r.id, r.stash, r.amount ?? 0, r.era ?? null, r.validator ?? null, r.block ?? null, r.blockHash ?? null, r.eventIndex ?? null, r.timestamp ?? null);
            added += res.changes;
        }
    });
    return added;
}
export function getStakingRewards(stash) {
    return db.prepare('SELECT id, stash, amount, era, validator, block, block_hash AS blockHash, event_index AS eventIndex, timestamp FROM staking_rewards WHERE stash = ? ORDER BY block DESC, event_index DESC').all(stash);
}
export function countStakingRewards() {
    return db.prepare('SELECT COUNT(*) AS c FROM staking_rewards').get().c;
}
export function countStakingRewardStashes() {
    return db.prepare('SELECT COUNT(DISTINCT stash) AS c FROM staking_rewards').get().c;
}
export function getClaimedRewardKeys(stash) {
    return db.prepare('SELECT DISTINCT era, validator FROM staking_rewards WHERE stash = ?').all(stash);
}

// --- staking rewards (unclaimed / unpaid, computed on demand) ---
export const UNCLAIMED_STASH_DELETE_SQL = 'DELETE FROM staking_rewards_unclaimed WHERE stash = ?';
export function replaceUnclaimed(stash, rows) {
    runTx(() => {
        db.prepare(UNCLAIMED_STASH_DELETE_SQL).run(stash);
        const stmt = db.prepare('INSERT OR REPLACE INTO staking_rewards_unclaimed(stash,era,validator,amount) VALUES(?,?,?,?)');
        for (const r of (rows || [])) stmt.run(stash, r.era, r.validator ?? '', r.amount ?? 0);
    });
    setKv('unclaimed_at:' + stash, Date.now());
}
export function getUnclaimed(stash) {
    return db.prepare('SELECT era, validator, amount FROM staking_rewards_unclaimed WHERE stash = ? ORDER BY era DESC').all(stash);
}
export function getUnclaimedComputedAt(stash) {
    const v = getKv('unclaimed_at:' + stash);
    return typeof v === 'number' ? v : 0;
}

// R2 review (the recompute race). A recompute of the unpaid list runs in a web worker and reads chain state
// for seconds; the forward pass (the indexer process) may delete a pair the chain just paid meanwhile. A
// per-stash counter in kv (`unclaimed_gen:<stash>`) is bumped by every forward-pass note and reorg mark for
// the stash, inside the same transaction as the delete or mark. The recompute reads it BEFORE it reads chain
// state (creating the row at 0 if absent) and checks it again inside its write transaction: if it moved,
// the recompute's view may predate a payment, so it writes nothing and leaves the cache stale (the route then
// says rewards.unpaid is pending and the next read recomputes). It lives in the database because the two
// sides are different processes. One small row per stash that has a cache: only a recompute creates it, the
// forward pass only updates an existing row. Primary-key lookups only.
export const UNCLAIMED_GEN_INIT_SQL = "INSERT OR IGNORE INTO kv(key, value, updated_at) VALUES(?, '0', ?)";
export const UNCLAIMED_GEN_READ_SQL = 'SELECT value FROM kv WHERE key = ?';
export const UNCLAIMED_GEN_BUMP_SQL = 'UPDATE kv SET value = CAST(value AS INTEGER) + 1, updated_at = ? WHERE key = ?';
const genKey = (stash) => 'unclaimed_gen:' + String(stash);
function readGen(stash) {
    const row = db.prepare(UNCLAIMED_GEN_READ_SQL).get(genKey(stash));
    const n = row ? Number(row.value) : NaN;
    return Number.isFinite(n) ? n : null;
}
export function beginUnclaimedRecompute(stash) {
    db.prepare(UNCLAIMED_GEN_INIT_SQL).run(genKey(stash), Date.now());
    return readGen(stash);
}
// The recompute's write: rows and the fresh stamp in one transaction, only when the counter has not moved
// since beginUnclaimedRecompute. Otherwise nothing is written back and the cache is marked stale.
// `startedAt`: when this run claimed its lease. A list stamped after that was written by a newer run (this one
// was abandoned and finished late): nothing is written and that stamp is left as it is.
export function replaceUnclaimedIfUnchanged(stash, rows, gen, startedAt) {
    return runTx(() => {
        const started = Number(startedAt);
        if (startedAt != null && Number.isFinite(started)) {
            const stamp = getUnclaimedComputedAt(stash);
            if (stamp > started) return { written: false, newer: true };
        }
        const now = readGen(stash);
        if (gen === null || gen === undefined || now !== gen) {
            db.prepare('INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES(?,?,?)').run('unclaimed_at:' + stash, '0', Date.now());
            return { written: false };
        }
        db.prepare(UNCLAIMED_STASH_DELETE_SQL).run(stash);
        const stmt = db.prepare('INSERT OR REPLACE INTO staking_rewards_unclaimed(stash,era,validator,amount) VALUES(?,?,?,?)');
        for (const r of (rows || [])) stmt.run(stash, r.era, r.validator ?? '', r.amount ?? 0);
        db.prepare('INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES(?,?,?)').run('unclaimed_at:' + stash, JSON.stringify(Date.now()), Date.now());
        return { written: true };
    });
}

// R2: the forward pass's reward notes (lib/reward-events.js). A pair the chain just paid leaves the unclaimed
// cache at once; a stash whose reward could not be attributed to one pair has its cache marked stale (the
// next read recomputes it), but only when it caches a row of that era (any row when the era is unknown) and
// only by updating its existing kv row: a stash nobody looked at gets no row. Primary-key lookups only.
// `reorged` (the reorg repair): stashes a discarded fork rewarded. The fork may have deleted their last
// cached row, so there is no EXISTS here: any stash with a cache stamp is marked stale, still only by updating
// its existing kv row. Every stash named here also has its recompute counter bumped (above).
export const UNCLAIMED_PAIR_DELETE_SQL = 'DELETE FROM staking_rewards_unclaimed WHERE stash = ? AND era = ? AND validator = ?';
export const UNCLAIMED_STALE_SQL = "UPDATE kv SET value = '0', updated_at = ? WHERE key = ? AND EXISTS (SELECT 1 FROM staking_rewards_unclaimed WHERE stash = ? AND (? IS NULL OR era = ?))";
export const UNCLAIMED_REORG_STALE_SQL = "UPDATE kv SET value = '0', updated_at = ? WHERE key = ?";
export function noteRewardedPairs({ pairs = [], stale = [], reorged = [] } = {}) {
    const out = { deleted: 0, marked: 0 };
    if (!(pairs && pairs.length) && !(stale && stale.length) && !(reorged && reorged.length)) return out;
    runTx(() => {
        const now = Date.now();
        const touched = new Set();
        const del = db.prepare(UNCLAIMED_PAIR_DELETE_SQL);
        for (const p of pairs || []) {
            if (!p || p.stash == null || p.validator == null || !Number.isFinite(Number(p.era))) continue;
            out.deleted += del.run(String(p.stash), Number(p.era), String(p.validator)).changes;
            touched.add(String(p.stash));
        }
        const mark = db.prepare(UNCLAIMED_STALE_SQL);
        for (const s of stale || []) {
            if (!s || s.stash == null) continue;
            const era = s.era == null || !Number.isFinite(Number(s.era)) ? null : Number(s.era);
            out.marked += mark.run(now, 'unclaimed_at:' + String(s.stash), String(s.stash), era, era).changes;
            touched.add(String(s.stash));
        }
        const reorgMark = db.prepare(UNCLAIMED_REORG_STALE_SQL);
        for (const stash of reorged || []) {
            if (stash == null) continue;
            out.marked += reorgMark.run(now, 'unclaimed_at:' + String(stash)).changes;
            touched.add(String(stash));
        }
        const bump = db.prepare(UNCLAIMED_GEN_BUMP_SQL);
        for (const stash of touched) bump.run(now, genKey(stash));
    });
    return out;
}
// The staking rewards a discarded fork stored for one height (same fork test as lib/id-migration.js
// deleteForkRows), read BEFORE the repair deletes them. By the block index.
export const FORK_REWARD_EVENTS_SQL = "SELECT data FROM events WHERE block = ? AND (block_hash IS NULL OR block_hash = '' OR block_hash != ?) AND section = 'staking' AND method IN ('Rewarded', 'Reward')";
export function getForkRewardEventData(block, canonicalHash) {
    return db.prepare(FORK_REWARD_EVENTS_SQL).all(Number(block), String(canonicalHash || '')).map(r => { try { return JSON.parse(r.data); } catch (e) { return null; } });
}

// The unpaid-list recompute's lease per stash (lib/unclaimed-jobs.js; live bug 5 Dec 2026). One kv row per stash
// a page has asked about (`unclaimed_job:<stash>`), claimed and settled inside one transaction so every web worker
// sees the same lease; read with a primary-key lookup. The deadline and backoff are read against the clock, so no
// timer, no restart and no crashed worker can leave a stash "computing".
let unclaimedJobPolicy = normalizePolicy(UNCLAIMED_JOB_POLICY);
export function setUnclaimedJobPolicy(p) { unclaimedJobPolicy = normalizePolicy(p || {}); return { ...unclaimedJobPolicy }; }
const jobKey = (stash) => 'unclaimed_job:' + String(stash);
function readJob(stash) {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(jobKey(stash));
    if (!row) return null;
    try { const v = JSON.parse(row.value); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}
function writeJob(stash, value, now) {
    db.prepare('INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES(?,?,?)').run(jobKey(stash), JSON.stringify(value), now);
}
export function unclaimedJobView(stash) {
    return jobView(readJob(stash), Date.now(), unclaimedJobPolicy);
}
// { token, startedAt, expired, view } for the caller's run, or null while another run holds the lease or the stash waits out its backoff.
export function claimUnclaimedJob(stash) {
    return runTx(() => {
        const now = Date.now();
        const token = `${process.pid}:${now}:${Math.random().toString(36).slice(2, 10)}`;
        const c = claimJob(readJob(stash), now, token, unclaimedJobPolicy);
        if (!c) return null;
        writeJob(stash, c.row, now);
        return { token, startedAt: now, expired: c.view.expired, view: c.view };
    });
}
// --- the unpaid rewards index (story #179, docs/unpaid-rewards-index.md) ---
// Written by the indexer only (lib/unpaid-index.js runUnpaidIndexCycle); read by every worker. Every write is one
// transaction keyed by the primary key, so a restart resumes from the era markers and the watermark without double
// rows, and replaying payout evidence only deletes.
//   kv 'unpaid_index:watermark' = { indexedEra, targetEra, windowStart, appliedBlock, backfillComplete,
//                                  everComplete, legacyEras, legacyRelisted, updatedAt }
export const UNPAID_WATERMARK_KEY = 'unpaid_index:watermark';
// How old the last cycle may be before the served list is "may be behind".
export const UNPAID_INDEX_POLICY = Object.freeze({ staleMs: 10 * 60 * 1000 });
let unpaidIndexPolicy = { ...UNPAID_INDEX_POLICY };
export function setUnpaidIndexPolicy(p = {}) {
    const ms = Number(p && p.staleMs);
    unpaidIndexPolicy = { staleMs: Number.isFinite(ms) && ms > 0 ? ms : UNPAID_INDEX_POLICY.staleMs };
    return { ...unpaidIndexPolicy };
}
export function getUnpaidWatermark() { return getKv(UNPAID_WATERMARK_KEY); }
// Merges `fields` into the stored watermark (one transaction).
export function setUnpaidWatermark(fields) {
    return runTx(() => {
        const next = { ...(getKv(UNPAID_WATERMARK_KEY) || {}), ...(fields || {}) };
        setKv(UNPAID_WATERMARK_KEY, next);
        return next;
    });
}
export function getUnpaidIndexedEras() {
    return db.prepare('SELECT era FROM unpaid_rewards_eras ORDER BY era').all().map(r => Number(r.era));
}
// One era's rows replace whatever the era held, and its marker is written, in one transaction. Rows with the same
// key are summed (planck), never doubled.
export function replaceUnpaidEra(era, rows, meta = {}) {
    const e = Number(era);
    const merged = new Map();
    for (const r of rows || []) {
        if (!r || r.address == null || r.validator == null) continue;
        const page = Number(r.page) || 0;
        const k = `${r.address}|${r.validator}|${page}`;
        const cur = merged.get(k) || { address: String(r.address), validator: String(r.validator), page, role: r.role || 'nominator', amount: 0n };
        cur.amount += BigInt(String(r.amount != null ? r.amount : 0));
        merged.set(k, cur);
    }
    return runTx(() => {
        db.prepare('DELETE FROM unpaid_rewards WHERE era = ?').run(e);
        const ins = db.prepare('INSERT INTO unpaid_rewards(address, era, validator, page, amount_planck, role) VALUES(?,?,?,?,?,?)');
        let n = 0;
        for (const r of merged.values()) { if (r.amount <= 0n) continue; ins.run(r.address, e, r.validator, r.page, r.amount.toString(), r.role); n++; }
        db.prepare('INSERT OR REPLACE INTO unpaid_rewards_eras(era, indexed_at, row_count, validators, at_block) VALUES(?,?,?,?,?)')
            .run(e, Date.now(), n, meta.validators == null ? null : Number(meta.validators), meta.atBlock == null ? null : Number(meta.atBlock));
        return { rows: n };
    });
}
// The markers of `eras` (their rows stay until the era is read again and replaced), so the next cycles read them
// again. #188: the eras the #179 code marked with no rows for having only legacy exposure. Returns how many.
export function unmarkUnpaidEras(eras) {
    const list = (eras || []).map(Number).filter(Number.isFinite);
    if (!list.length) return 0;
    return runTx(() => {
        const unmark = db.prepare('DELETE FROM unpaid_rewards_eras WHERE era = ?');
        let n = 0;
        for (const e of list) n += unmark.run(e).changes;
        return n;
    });
}
// Eras below `era` (out of the history depth): rows and markers.
export function dropUnpaidErasBefore(era) {
    const e = Number(era);
    if (!Number.isFinite(e)) return { eras: [], rows: 0 };
    return runTx(() => {
        const eras = db.prepare('SELECT era FROM unpaid_rewards_eras WHERE era < ? ORDER BY era').all(e).map(r => Number(r.era));
        const rows = db.prepare('DELETE FROM unpaid_rewards WHERE era < ?').run(e).changes;
        db.prepare('DELETE FROM unpaid_rewards_eras WHERE era < ?').run(e);
        return { eras, rows };
    });
}
// Payout evidence: every staking.PayoutStarted the chain index stored in (fromExclusive, toInclusive] removes the
// rows of exactly its (era, validator, page); the watermark's appliedBlock moves to toInclusive in the same
// transaction. By the events block index.
export const UNPAID_EVIDENCE_SQL = "SELECT block, data FROM events WHERE block > ? AND block <= ? AND section = 'staking' AND method = 'PayoutStarted'";
export const UNPAID_PAGE_DELETE_SQL = 'DELETE FROM unpaid_rewards WHERE era = ? AND validator = ? AND page = ?';
export function applyUnpaidEvidence(fromExclusive, toInclusive, { normalize = null } = {}) {
    const from = Number(fromExclusive), to = Number(toInclusive);
    return runTx(() => {
        const out = { pages: 0, removed: 0, unreadable: 0 };
        const del = db.prepare(UNPAID_PAGE_DELETE_SQL);
        for (const ev of db.prepare(UNPAID_EVIDENCE_SQL).all(from, to)) {
            let data = null;
            try { data = JSON.parse(ev.data); } catch (e) { data = null; }
            const p = parsePayoutStarted(data, normalize);
            if (!p) { out.unreadable++; continue; }
            out.pages++;
            out.removed += del.run(p.era, p.validator, p.page).changes;
        }
        setKv(UNPAID_WATERMARK_KEY, { ...(getKv(UNPAID_WATERMARK_KEY) || {}), appliedBlock: to });
        return out;
    });
}
// The reorg repair, before it deletes a discarded block's rows at `height`. appliedBlock is lowered to height - 1
// when it is at or past the height (the canonical block's payouts are applied when it is rescanned), and the eras
// whose PayoutStarted the discarded block held always lose their marker, at any height: an earlier repair of a
// lower height may have rewound the watermark below this one after its payout was applied, so the era is read
// again next cycle (a row the fork removed comes back) and the watermark is no longer complete. forkOnly: do
// nothing unless the height holds rows of another hash (the consistency check of a height whose block row is
// canonical).
export const UNPAID_FORK_EVENTS_SQL = "SELECT section, method, data FROM events WHERE block = ? AND (block_hash IS NULL OR block_hash = '' OR block_hash != ?)";
export function noteUnpaidReorg(height, canonicalHash, { normalize = null, forkOnly = false } = {}) {
    const h = Number(height);
    return runTx(() => {
        const out = { eras: [], rewound: false };
        const wm = getKv(UNPAID_WATERMARK_KEY);
        if (!wm || wm.appliedBlock == null || !Number.isFinite(h)) return out;
        const fork = db.prepare(UNPAID_FORK_EVENTS_SQL).all(h, String(canonicalHash || ''));
        if (forkOnly && !fork.length) return out;
        const eras = new Set();
        for (const ev of fork) {
            if (ev.section !== 'staking' || ev.method !== 'PayoutStarted') continue;
            let data = null;
            try { data = JSON.parse(ev.data); } catch (e) { data = null; }
            const p = parsePayoutStarted(data, normalize);
            if (p) eras.add(p.era);
        }
        const unmark = db.prepare('DELETE FROM unpaid_rewards_eras WHERE era = ?');
        for (const e of eras) unmark.run(e);
        const applied = Number(wm.appliedBlock);
        const next = { ...wm, appliedBlock: Number.isFinite(applied) ? Math.min(applied, h - 1) : h - 1 };
        if (eras.size) next.backfillComplete = false;
        setKv(UNPAID_WATERMARK_KEY, next);
        out.eras = [...eras].sort((a, b) => a - b);
        out.rewound = !(next.appliedBlock >= applied);
        return out;
    });
}
// --- payouts health (#198, lib/payout-health.js runPayoutHealthCycle) ---
// Written by the indexer only. kv HEALTH_WATERMARK_KEY = { appliedBlock, caughtUp, unpaidSig, countedAt, recountPending }; kv HEALTH_KEY is the
// one row a request reads. The evidence read is the events block index over (from, to], at most 5,000 blocks a cycle.
export const PAYOUT_HEALTH_EVENTS_SQL = "SELECT block, event_index, method, data FROM events INDEXED BY idx_events_block WHERE block > ? AND block <= ? AND section = 'staking' AND method IN ('PayoutStarted', 'EraPaid') ORDER BY block, event_index";
export function getPayoutHealthWatermark() { return getKv(HEALTH_WATERMARK_KEY); }
export function setPayoutHealthWatermark(fields) {
    return runTx(() => {
        const next = { ...(getKv(HEALTH_WATERMARK_KEY) || {}), ...(fields || {}) };
        setKv(HEALTH_WATERMARK_KEY, next);
        return next;
    });
}
export function getPayoutHealth() { return getKv(HEALTH_KEY); }
export function setPayoutHealth(row) { setKv(HEALTH_KEY, row); }
// EraPaid rows become era ends; a PayoutStarted gets the era its block belongs to (1 plus the highest era that ended at
// or below it; null when none is known) and keeps the highest block per (validator, era), so an era with several
// pages is paid when its last page is. Upserts only: a second pass over the same range changes nothing. The
// watermark's appliedBlock moves to `to` in the same transaction.
export function applyPayoutHealthEvents(fromExclusive, toInclusive, { normalize = null } = {}) {
    const from = Number(fromExclusive), to = Number(toInclusive);
    return runTx(() => {
        // paidBy: each validator with a PayoutStarted in the range and its highest block (the targeted recount of the cycle).
        const out = { payouts: 0, eraEnds: 0, unreadable: 0, paidBy: {} };
        const bound = db.prepare('INSERT OR REPLACE INTO era_bounds(era, end_block) VALUES(?, ?)');
        const eraAt = db.prepare('SELECT MAX(era) AS era FROM era_bounds WHERE end_block <= ?');
        const lag = db.prepare(`INSERT INTO payout_lag(validator, era, paid_block, paid_era) VALUES(?, ?, ?, ?)
            ON CONFLICT(validator, era) DO UPDATE SET paid_block = excluded.paid_block, paid_era = excluded.paid_era
            WHERE excluded.paid_block >= payout_lag.paid_block`);
        for (const ev of db.prepare(PAYOUT_HEALTH_EVENTS_SQL).all(from, to)) {
            let data = null;
            try { data = JSON.parse(ev.data); } catch (e) { data = null; }
            if (ev.method === 'EraPaid') {
                const p = parseHealthEraPaid(data);
                if (!p) { out.unreadable++; continue; }
                bound.run(p.era, Number(ev.block));
                out.eraEnds++;
                continue;
            }
            const p = parsePayoutStarted(data, normalize);
            if (!p) { out.unreadable++; continue; }
            const ended = eraAt.get(Number(ev.block));
            const paidEra = ended && ended.era != null ? Number(ended.era) + 1 : null;
            lag.run(p.validator, p.era, Number(ev.block), paidEra);
            out.payouts++;
            if (!(out.paidBy[p.validator] >= Number(ev.block))) out.paidBy[p.validator] = Number(ev.block);
        }
        setKv(HEALTH_WATERMARK_KEY, { ...(getKv(HEALTH_WATERMARK_KEY) || {}), appliedBlock: to });
        return out;
    });
}
// Both tables below `era` (activeEra - 31).
export function prunePayoutHealth(era) {
    const e = Number(era);
    if (!Number.isFinite(e)) return;
    runTx(() => {
        db.prepare('DELETE FROM payout_lag WHERE era < ?').run(e);
        db.prepare('DELETE FROM era_bounds WHERE era < ?').run(e);
    });
}
// The reorg repair at height h: rows from blocks at or above h go, and appliedBlock is rewound to h - 1 when it is at
// or past h, so the canonical blocks are read again.
export function notePayoutHealthReorg(height) {
    const h = Number(height);
    if (!Number.isFinite(h)) return;
    runTx(() => {
        db.prepare('DELETE FROM payout_lag WHERE paid_block >= ?').run(h);
        db.prepare('DELETE FROM era_bounds WHERE end_block >= ?').run(h);
        const wm = getKv(HEALTH_WATERMARK_KEY);
        if (wm && wm.appliedBlock != null && Number(wm.appliedBlock) >= h) setKv(HEALTH_WATERMARK_KEY, { ...wm, appliedBlock: h - 1 });
    });
}
export function getPayoutLagRows(fromEra, toEra) {
    return db.prepare('SELECT validator, era, paid_block AS paidBlock, paid_era AS paidEra FROM payout_lag WHERE era >= ? AND era <= ? ORDER BY validator, era')
        .all(Number(fromEra), Number(toEra)).map(r => ({ validator: r.validator, era: Number(r.era), paidBlock: Number(r.paidBlock), paidEra: r.paidEra == null ? null : Number(r.paidEra) }));
}
export function getEraBounds() {
    return db.prepare('SELECT era, end_block AS endBlock FROM era_bounds ORDER BY era').all().map(r => ({ era: Number(r.era), endBlock: Number(r.endBlock) }));
}
// Unpaid eras per validator from the unpaid rewards index (its rows hold only completed eras of the history depth).
export function countUnpaidByValidator() {
    return db.prepare('SELECT validator, COUNT(DISTINCT era) AS u, MIN(era) AS o FROM unpaid_rewards GROUP BY validator').all()
        .map(r => ({ validator: r.validator, u: Number(r.u), o: Number(r.o) }));
}
// The targeted recount of the health cycle (lib/payout-health.js): the unpaid eras of one validator after its payout.
// One equality seek on idx_unpaid_rewards_evp (era = ? AND validator = ?) per era of [fromEra, toEra], at most the last
// VALIDATOR_UNPAID_BOUNDS.maxEras of it, answered from the index alone. Never a range over era with a validator filter.
export const VALIDATOR_UNPAID_ERA_SQL = 'SELECT 1 AS hit FROM unpaid_rewards WHERE era = ? AND validator = ? LIMIT 1';
export function countValidatorUnpaid(validator, fromEra, toEra) {
    const v = String(validator);
    const to = Math.floor(Number(toEra));
    let from = Math.floor(Number(fromEra));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return { u: 0, o: null };
    from = Math.max(from, to - VALIDATOR_UNPAID_BOUNDS.maxEras + 1);
    const stmt = db.prepare(VALIDATOR_UNPAID_ERA_SQL);
    let u = 0, o = null;
    for (let era = from; era <= to; era++) {
        if (!stmt.get(era, v)) continue;
        u++;
        if (o == null) o = era;
    }
    return { u, o };
}
// #206 the unpaid pages of one validator (lib/validator-payout-api.js, GET /api/validator/:address/unpaid-payouts). Both
// statements are equality seeks on idx_unpaid_rewards_evp (era, validator, page); the page counts are answered from
// the index alone. Never a range over era with a validator filter: that walks every validator's rows.
export const VALIDATOR_UNPAID_PAGES_SQL = 'SELECT page, COUNT(*) AS stakers FROM unpaid_rewards WHERE era = ? AND validator = ? GROUP BY page';
export const VALIDATOR_UNPAID_AMOUNTS_SQL = 'SELECT amount_planck AS amountPlanck FROM unpaid_rewards WHERE era = ? AND validator = ? AND page = ?';
export const VALIDATOR_UNPAID_BOUNDS = Object.freeze({ maxEras: 85, maxEntries: 512, maxRows: 20_000 });
// One page statement per era of [fromEra, toEra] (at most the last maxEras of it), oldest first. entries: the (era, page)
// pairs with their staker counts, whole eras only, oldest first, at most maxEntries: when the cut would fall inside an
// era, that era and every later one are left out (truncated), so no era is listed with only some of its pages and the
// modal never marks an era paid while pages of it remain. Only an oldest era alone over maxEntries is cut inside
// itself. eras and pages always count the whole. The amounts of those entries are read and summed in planck
// only when their rows number at most maxRows in total and nothing was cut, else every amount is null (summed false).
export function getValidatorUnpaidPages(validator, fromEra, toEra, { maxEntries = VALIDATOR_UNPAID_BOUNDS.maxEntries, maxRows = VALIDATOR_UNPAID_BOUNDS.maxRows } = {}) {
    const v = String(validator);
    const to = Math.floor(Number(toEra));
    let from = Math.floor(Number(fromEra));
    const out = { entries: [], eras: 0, pages: 0, truncated: false, summed: false, totalPlanck: null };
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return { ...out, summed: true, totalPlanck: '0' };
    from = Math.max(from, to - VALIDATOR_UNPAID_BOUNDS.maxEras + 1);
    const pageStmt = db.prepare(VALIDATOR_UNPAID_PAGES_SQL);
    for (let era = from; era <= to; era++) {
        const rows = pageStmt.all(era, v);
        if (!rows.length) continue;
        out.eras++;
        const list = rows.map(x => ({ page: Number(x.page), stakers: Number(x.stakers) })).sort((a, b) => a.page - b.page);
        out.pages += list.length;
        if (out.truncated) continue;
        if (out.entries.length + list.length > maxEntries) {
            out.truncated = true;
            if (out.entries.length) continue;
        }
        for (const r of list.slice(0, maxEntries - out.entries.length)) out.entries.push({ era, page: r.page, stakers: r.stakers, amountPlanck: null });
    }
    const rowsToRead = out.entries.reduce((n, e) => n + e.stakers, 0);
    if (out.truncated || rowsToRead > maxRows) return out;
    const amountStmt = db.prepare(VALIDATOR_UNPAID_AMOUNTS_SQL);
    let total = 0n;
    for (const e of out.entries) {
        let sum = 0n;
        for (const r of amountStmt.all(e.era, v, e.page)) sum += BigInt(String(r.amountPlanck));
        e.amountPlanck = sum.toString();
        total += sum;
    }
    return { ...out, summed: true, totalPlanck: total.toString() };
}
export function getUnpaidRows(address) {
    return db.prepare('SELECT era, validator, page, amount_planck AS amountPlanck, role FROM unpaid_rewards WHERE address = ? ORDER BY era DESC, validator, page').all(String(address));
}
// What the routes serve for one address (no chain read). mode 'index': the index has completed a backfill once,
// so the list is the table's; 'fallback': it has not yet, so eras it holds come from the table and the others
// from the on-demand path. behind: an era of the window is not indexed, or the last cycle is older than the bound.
export function unpaidRewardsView(address, { now = Date.now() } = {}) {
    const state = unpaidIndexState({ now });
    const indexedEras = getUnpaidIndexedEras();
    const rows = aggregateUnpaid(getUnpaidRows(address));
    return { ...state, rows, indexedEras };
}
// The index's own state from its watermark alone (a kv read, no table read): what unpaidRewardsView and the #206
// validator route report as behind and reason.
export function unpaidIndexState({ now = Date.now() } = {}) {
    const wm = getKv(UNPAID_WATERMARK_KEY);
    if (!wm) return { mode: 'fallback', watermark: null, complete: false, stale: true, behind: true, reason: 'indexing' };
    const complete = !!wm.backfillComplete;
    const stale = !(Number(wm.updatedAt) > now - unpaidIndexPolicy.staleMs);
    const mode = wm.everComplete ? 'index' : 'fallback';
    const behind = !complete || stale;
    return { mode, watermark: wm, complete, stale, behind, reason: behind ? (mode === 'index' ? 'behind' : 'indexing') : null };
}

// When each era ended (#196, lib/era-ends.js). insertEvents records every staking.EraPaid it stores (the forward
// path: new blocks, gap fills and reorg rescans). backfillEraEnds fills the eras whose EraPaid was stored before
// era_ends existed: one bounded read per tick, newest first, by block range on idx_events_block (events has no
// section/method index, so a section/method query would scan the whole table). It stops once era_ends holds every
// era from oldestEra (the unpaid window's start) up to the newest era it holds, or at its block floor: the oldest
// stored event, or spanBlocks below the newest stored block when the walk began. Indexer only; the API only reads.
export const ERA_END_REPLACE_SQL = 'INSERT OR REPLACE INTO era_ends(era, block, timestamp) VALUES(?,?,?)';
export const ERA_END_IGNORE_SQL = 'INSERT OR IGNORE INTO era_ends(era, block, timestamp) VALUES(?,?,?)';
export const ERA_ENDS_BACKFILL_SQL = "SELECT block, data, timestamp FROM events INDEXED BY idx_events_block WHERE block >= ? AND block <= ? AND section = 'staking' AND method = 'EraPaid'";
export const ERA_ENDS_STATE = 'era_ends_backfill';
// HistoryDepth (84) eras of about 14,400 blocks, with a few eras to spare.
export const ERA_ENDS_SPAN_BLOCKS = 88 * 14_400;
// The end of each given era that is known, in ms: Map(era -> timestamp). One statement for the whole set.
export function getEraEnds(eras) {
    const list = [...new Set((eras || []).map(Number).filter(Number.isInteger))];
    const out = new Map();
    if (!list.length) return out;
    for (const r of db.prepare('SELECT era, timestamp FROM era_ends WHERE era IN (SELECT value FROM json_each(?)) AND timestamp IS NOT NULL').all(JSON.stringify(list))) {
        out.set(Number(r.era), Number(r.timestamp));
    }
    return out;
}
// True when era_ends holds every era from `oldest` up to the newest era it holds (a primary-key range count).
function eraEndsReach(oldest) {
    const r = db.prepare('SELECT COUNT(*) AS n, MIN(era) AS lo, MAX(era) AS hi FROM era_ends WHERE era >= ?').get(oldest);
    return !!r && Number(r.lo) === oldest && Number(r.n) === Number(r.hi) - oldest + 1;
}
export function backfillEraEnds({ oldestEra = null, chunk = 2000, spanBlocks = ERA_ENDS_SPAN_BLOCKS } = {}) {
    const st = getSyncState(ERA_ENDS_STATE);
    if (st.complete) return { ...st, scanned: null };
    const oldest = Number(oldestEra);
    if (oldestEra == null || !Number.isInteger(oldest)) return { ...st, complete: false, waiting: true, scanned: null };
    const save = (next) => { setSyncState(ERA_ENDS_STATE, next); return next; };
    if (eraEndsReach(oldest)) return { ...save({ ...st, complete: true, reason: 'oldest', oldestEra: oldest, lastSync: Date.now() }), scanned: null };
    let { cursor, floor } = st;
    if (cursor == null || floor == null) {
        const span = getEventBlockSpan();
        if (span.hi == null) return { ...st, complete: false, waiting: true, scanned: null };
        cursor = Number(span.hi);
        floor = Math.max(Number(span.lo), cursor - Math.max(1, Number(spanBlocks) || ERA_ENDS_SPAN_BLOCKS) + 1);
    }
    const to = cursor, from = Math.max(floor, to - Math.max(1, Number(chunk) || 1) + 1);
    const found = runTx(() => {
        const ins = db.prepare(ERA_END_IGNORE_SQL);
        let n = 0;
        for (const ev of db.prepare(ERA_ENDS_BACKFILL_SQL).all(from, to)) {
            const era = parseEraPaid(ev.data);
            if (era != null) n += ins.run(era, ev.block, ev.timestamp ?? null).changes;
        }
        return n;
    });
    const reached = eraEndsReach(oldest);
    const complete = reached || from <= floor;
    const next = save({ ...st, cursor: from - 1, floor, top: st.top ?? to, oldestEra: oldest, found: (st.found || 0) + found,
        complete, reason: complete ? (reached ? 'oldest' : 'floor') : null, lastSync: Date.now() });
    return { ...next, scanned: { from, to } };
}

// The run's end. false when its lease was abandoned and claimed again since (nothing written).
export function settleUnclaimedJob(stash, token, outcome) {
    return runTx(() => {
        const now = Date.now();
        const next = settleJob(readJob(stash), token, outcome, now, unclaimedJobPolicy);
        if (!next) return false;
        writeJob(stash, next, now);
        return true;
    });
}

// The rewards indexer's permanent failures (scan_failures rows past the retry budget), highest attempts first: with
// `count` the indexer's own permanent count, these are exactly its permanent rows (a retrying row has fewer
// attempts), so no caller needs SCAN_MAX_ATTEMPTS.
export function listTopScanFailures(indexer, count) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    if (!n) return [];
    return db.prepare('SELECT block, attempts, last_error AS lastError, first_at AS firstAt, last_at AS lastAt FROM scan_failures WHERE indexer = ? ORDER BY attempts DESC, block ASC LIMIT ?')
        .all(String(indexer), n);
}
// What the chain index holds for one height: indexed only when it has the block row, every one of its events
// (events_count), and no failure of its own there. `stashes`: whom its staking Rewarded events paid.
export function rewardStashesAtBlock(block) {
    const n = Number(block);
    const b = db.prepare('SELECT hash, events_count AS eventsCount FROM blocks WHERE number = ?').get(n);
    if (!b || !b.hash) return { indexed: false, stashes: [] };
    const failed = db.prepare("SELECT 1 FROM scan_failures WHERE indexer = 'chain_index' AND block = ?").get(n);
    const have = db.prepare('SELECT COUNT(*) AS c FROM events WHERE block = ? AND block_hash = ?').get(n, b.hash);
    // A block stored with no events (events_count 0) is one whose events were never stored, not one that paid nobody.
    const n0 = Number(b.eventsCount);
    const indexed = !failed && b.eventsCount != null && n0 > 0 && Number(have && have.c) === n0;
    const stashes = db.prepare("SELECT data FROM events WHERE block = ? AND block_hash = ? AND section = 'staking' AND method IN ('Rewarded', 'Reward')").all(n, b.hash)
        .map(r => { try { return storedRewardStash(JSON.parse(r.data)); } catch (e) { return null; } });
    // A Rewarded event whose stash cannot be read could be anyone's.
    return { indexed: indexed && stashes.every(s => s != null), stashes: stashes.filter(s => s != null) };
}
// The lowest outstanding failure of an indexer at or above a height (the freshness window, lib/freshness.js).
export const LOWEST_SCAN_FAILURE_FROM_SQL = 'SELECT MIN(block) AS lo FROM scan_failures WHERE indexer = ? AND block >= ?';
export function getLowestScanFailureFrom(indexer, from) {
    const row = db.prepare(LOWEST_SCAN_FAILURE_FROM_SQL).get(String(indexer), Number(from));
    const lo = row && row.lo != null ? Number(row.lo) : NaN;
    return Number.isFinite(lo) ? lo : null;
}

// --- price history ---
// Multi-provider: each row carries a `source` tag ('cmc' | 'ascendex' |
// 'coingecko-backfill' | ...) so /api/price-latest can expose the most-recent
// quote per provider and the chart can optionally filter. INSERT OR IGNORE
// preserves whichever row landed first when two providers race to the same
// millisecond (vanishingly rare in practice; the safety net is cheap).
export function insertPrice(point) {
    db.prepare('INSERT OR IGNORE INTO price_history(timestamp,price,market_cap,volume_24h,pct_change_24h,source) VALUES(?,?,?,?,?,?)')
        .run(
            point.timestamp,
            point.price ?? null,
            point.marketCap ?? null,
            point.volume24h ?? null,
            point.pctChange24h ?? null,
            point.source ?? null
        );
}
// Audit F-153: with more than one provider enabled, each writes its own row
// per poll (deliberately offset by a few ms so the timestamp PK doesn't
// collide — see PRICE_PROVIDER_TS_OFFSET). Plotting every row makes the chart
// SAWTOOTH between providers' slightly different quotes, which reads as
// volatility that never happened. Collapse to one point per poll window,
// preferring the row whose source ranks highest, so the series is a single
// coherent line. Historical backfill rows (one source, far apart) are
// unaffected.
//
// The ranking is explicit rather than "newest wins": newest-wins would flip
// between providers tick to tick, which is the same sawtooth by another route.
const PRICE_SOURCE_RANK = { coingecko: 4, cmc: 3, ascendex: 2, 'ascendex-backfill': 1, 'defillama-backfill': 1 };
const PRICE_MERGE_WINDOW_MS = 60 * 1000;

export function getPriceHistory(sinceTs, interval = 'raw') {
    const rows = db.prepare('SELECT timestamp, price, market_cap AS marketCap, volume_24h AS volume24h, pct_change_24h AS pctChange24h, source FROM price_history WHERE timestamp >= ? ORDER BY timestamp ASC').all(sinceTs ?? 0);
    const out = [];
    for (const row of rows) {
        const prev = out[out.length - 1];
        if (prev && Math.abs(Number(row.timestamp) - Number(prev.timestamp)) <= PRICE_MERGE_WINDOW_MS) {
            const rankPrev = PRICE_SOURCE_RANK[prev.source] || 0;
            const rankRow = PRICE_SOURCE_RANK[row.source] || 0;
            if (rankRow > rankPrev) out[out.length - 1] = row;
            continue;   // same poll window — one point, not two
        }
        out.push(row);
    }
    if (interval === 'day') {
        // Keep the final merged-provider observation of each UTC day. Preserve its
        // real timestamp and source; do not manufacture averages or missing dates.
        const days = new Map();
        for (const row of out) days.set(Math.floor(Number(row.timestamp) / 86400000), row);
        return [...days.values()];
    }
    return out;
}
export function getLatestPrice() {
    return db.prepare('SELECT timestamp, price, market_cap AS marketCap, volume_24h AS volume24h, pct_change_24h AS pctChange24h, source FROM price_history ORDER BY timestamp DESC LIMIT 1').get() || null;
}
// Most-recent row from a specific provider — used by the dashboard to show
// CMC's and AscendEX's prices side-by-side once both are healthy.
export function getLatestPriceBySource(source) {
    return db.prepare('SELECT timestamp, price, market_cap AS marketCap, volume_24h AS volume24h, pct_change_24h AS pctChange24h, source FROM price_history WHERE source = ? ORDER BY timestamp DESC LIMIT 1').get(source) || null;
}
// Audit F-141 — DELETED: `countPricePoints()`, the whole-table variant. The
// live caller (server.js, price-provider health) uses countPricePointsBySource
// below, and that distinction is the point: a single all-sources total cannot
// answer "is CMC still writing?", so a green whole-table count would have read
// as healthy while one provider had been silently dead for weeks. The names
// differ by four characters; leaving the useless one exported next to the
// useful one is a foot-gun, not a convenience.
export function countPricePointsBySource(source) {
    return db.prepare('SELECT COUNT(*) AS c FROM price_history WHERE source = ?').get(source).c;
}

// --- democracy referenda ---
export function upsertDemocracyReferendum(r) {
    db.prepare('INSERT OR REPLACE INTO democracy_referenda(ref_index,status,end_block,ayes,nays,turnout,tally_known,proposal,threshold,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(r.refIndex, r.status ?? null, r.endBlock ?? null, r.ayes ?? null, r.nays ?? null, r.turnout ?? null, r.tallyKnown ? 1 : 0, r.proposal ?? null, r.threshold ?? null, Date.now());
}
export function getDemocracyReferenda() {
    return db.prepare('SELECT ref_index AS refIndex, status, end_block AS endBlock, ayes, nays, turnout, tally_known AS tallyKnown, proposal, threshold FROM democracy_referenda ORDER BY ref_index DESC').all();
}
// Page directly in SQLite. Avoid loading every discussion and its post counts.
export function referendumTitles(limit,offset,index=null) {
    const projection = `SELECT r.ref_index AS referendumIndex,t.title
        FROM democracy_referenda r LEFT JOIN discussion_threads t
        ON t.id = 'referendum-' || r.ref_index AND t.kind = 'referendum'`;
    if (index !== null) return {items:db.prepare(projection+' WHERE r.ref_index=?').all(index).map(r=>({...r}))};
    const total=db.prepare('SELECT COUNT(*) AS n FROM democracy_referenda').get().n;
    const items=db.prepare(projection+' ORDER BY r.ref_index DESC LIMIT ? OFFSET ?').all(limit,offset).map(r=>({...r}));
    return {total,items};
}
export function getDemocracyReferendum(index) {
    return db.prepare('SELECT ref_index AS refIndex, status, end_block AS endBlock, ayes, nays, turnout, tally_known AS tallyKnown, proposal, threshold FROM democracy_referenda WHERE ref_index = ?').get(Number(index)) || null;
}
// A referendum's enactment at one block, as the event indexer saw it: the
// scheduler dispatching (current democracy) or democracy.Executed (older).
// Uses the block index; false when that block's events are not indexed.
export function hasGovEnactmentEvent(block) {
    return !!db.prepare(`SELECT 1 FROM events WHERE block = ? AND ((section = 'democracy' AND method = 'Executed')
        OR (section = 'scheduler' AND method = 'Dispatched')) LIMIT 1`).get(Number(block));
}
// The same events with their payload, so a caller can tell WHICH task ran:
// any scheduler.Dispatched at that block proves nothing about one referendum.
export function getGovEnactmentEvents(block) {
    return db.prepare(`SELECT section, method, data FROM events WHERE block = ? AND ((section = 'democracy' AND method = 'Executed')
        OR (section = 'scheduler' AND method = 'Dispatched'))`).all(Number(block)).map(r => {
        let data = null;
        try { data = JSON.parse(r.data); } catch (_) { /* keep null */ }
        return { section: r.section, method: r.method, data };
    });
}
export function countDemocracyReferenda() {
    return db.prepare('SELECT COUNT(*) AS c FROM democracy_referenda').get().c;
}

// --- discussion threads + posts ---
function mapThread(r) {
    if (!r) return null;
    return {
        id: r.id, kind: r.kind, refKey: r.ref_key, title: r.title, status: r.status,
        createdAt: r.created_at, closedAt: r.closed_at, closedReason: r.closed_reason,
        proposalHash: r.proposal_hash ?? null,
        postCount: db.prepare('SELECT COUNT(*) AS c FROM discussion_posts WHERE thread_id = ?').get(r.id).c
    };
}
export function createThreadIfMissing(t) {
    const exists = db.prepare('SELECT 1 FROM discussion_threads WHERE id = ?').get(t.id);
    if (exists) return false;
    db.prepare('INSERT INTO discussion_threads(id,kind,ref_key,title,status,created_at) VALUES(?,?,?,?,?,?)')
        .run(t.id, t.kind ?? null, t.refKey ?? null, t.title ?? null, 'open', Date.now());
    return true;
}
export function getThreads(kind) {
    const rows = kind
        ? db.prepare('SELECT * FROM discussion_threads WHERE kind = ? ORDER BY created_at DESC').all(kind)
        : db.prepare('SELECT * FROM discussion_threads ORDER BY created_at DESC').all();
    return rows.map(mapThread);
}
export function getThread(id) {
    return mapThread(db.prepare('SELECT * FROM discussion_threads WHERE id = ?').get(id));
}
export function getOpenThreadIds(kind) {
    return db.prepare("SELECT id FROM discussion_threads WHERE kind = ? AND status = 'open'").all(kind).map(r => r.id);
}
export function closeThread(id, reason) {
    db.prepare("UPDATE discussion_threads SET status = 'closed', closed_at = ?, closed_reason = ? WHERE id = ? AND status != 'closed'")
        .run(Date.now(), reason ?? null, id);
}
// Undo an automatic close (lib/discussion-threads.js decides when). Returns
// true when a row changed.
export function reopenThread(id) {
    const r = db.prepare("UPDATE discussion_threads SET status = 'open', closed_at = NULL, closed_reason = NULL WHERE id = ? AND status = 'closed'").run(id);
    return Number(r.changes) > 0;
}
// Set once: an index or call hash names one call for good. Returns true when
// a row changed.
export function setThreadProposalHash(id, hash) {
    if (!hash) return false;
    const r = db.prepare('UPDATE discussion_threads SET proposal_hash = ? WHERE id = ? AND proposal_hash IS NULL').run(String(hash).toLowerCase(), id);
    return Number(r.changes) > 0;
}
export function setThreadTitle(id, title) {
    if (!title) return false;
    const r = db.prepare('UPDATE discussion_threads SET title = ? WHERE id = ? AND (title IS NULL OR title != ?)').run(title, id, title);
    return Number(r.changes) > 0;
}
export function getThreadsByProposalHash(hash) {
    if (!hash) return [];
    return db.prepare('SELECT * FROM discussion_threads WHERE proposal_hash = ? ORDER BY created_at ASC LIMIT 50').all(String(hash).toLowerCase()).map(mapThread);
}
// Council motion threads about an external-proposal call whose proposal hash
// is not known yet (the motion concluded before the hash was recorded): the
// backfill in server.js recovers it from the block that proposed the motion.
// A motion whose call was never decoded (section NULL) is included too: the
// backfill reads its call and isExternalProposeCall decides.
export function getMotionThreadsMissingProposalHash() {
    return db.prepare(`SELECT t.id, t.ref_key AS hash, m.collective, MAX(m.proposed_block) AS proposedBlock,
            (SELECT MIN(e.block) FROM collective_motion_events e WHERE e.collective = m.collective AND e.hash = t.ref_key) AS resolvedBlock
        FROM discussion_threads t JOIN collective_motions m ON m.hash = t.ref_key
        WHERE t.kind = 'motion' AND t.proposal_hash IS NULL
            AND ((m.section = 'democracy' AND m.method LIKE 'externalPropose%') OR m.section IS NULL)
        GROUP BY t.id, t.ref_key, m.collective`).all();
}
// How many council motion threads have no proposal hash yet. The democracy
// tick only rebuilds proposals from stored threads (server.js) when this is
// above zero.
export function countMotionThreadsWithoutProposalHash() {
    return Number(db.prepare("SELECT COUNT(*) AS c FROM discussion_threads WHERE kind = 'motion' AND proposal_hash IS NULL").get().c);
}
// Referendum and external threads that hold a proposal hash, open or closed:
// what a motion can be linked to once the chain no longer serves the proposal
// (lib/discussion-threads.js fallbackItemsFromThreads).
export function getDemocracyThreadsWithProposalHash() {
    return db.prepare("SELECT id, kind, ref_key AS refKey, status, proposal_hash AS proposalHash FROM discussion_threads WHERE kind IN ('referendum','external') AND proposal_hash IS NOT NULL ORDER BY created_at DESC").all();
}
// Every ref_key of one kind, open or closed - what the chain must already know
// about for a read of it to count as current.
export function getThreadRefKeys(kind) {
    return db.prepare('SELECT ref_key FROM discussion_threads WHERE kind = ?').all(kind).map(r => r.ref_key);
}
export function createPost(p) {
    const r = db.prepare('INSERT INTO discussion_posts(thread_id,author,author_name,content,created_at) VALUES(?,?,?,?,?)')
        .run(p.threadId, p.author, p.authorName ?? null, p.content, Date.now());
    return Number(r.lastInsertRowid);
}
export function getPosts(threadId) {
    return db.prepare("SELECT id, thread_id AS threadId, author, COALESCE(author_name, 'Unknown') AS authorName, content, created_at AS createdAt, edited_at AS editedAt FROM discussion_posts WHERE thread_id = ? ORDER BY created_at ASC").all(threadId);
}
export function getPost(id) {
    return db.prepare("SELECT id, thread_id AS threadId, author, COALESCE(author_name, 'Unknown') AS authorName, content, created_at AS createdAt, edited_at AS editedAt FROM discussion_posts WHERE id = ?").get(id) || null;
}
export function updatePostContent(id, content, editedAt) {
    db.prepare('UPDATE discussion_posts SET content = ?, edited_at = ? WHERE id = ?').run(content, editedAt, id);
}
export function countThreads() {
    return db.prepare('SELECT COUNT(*) AS c FROM discussion_threads').get().c;
}

// --- wallet-signature auth ---
export function setChallenge(address, nonce) {
    db.prepare('INSERT OR REPLACE INTO auth_challenges(address,nonce,created_at) VALUES(?,?,?)').run(address, nonce, Date.now());
}
export function getChallenge(address) {
    const r = db.prepare('SELECT address, nonce, created_at AS createdAt FROM auth_challenges WHERE address = ?').get(address);
    return r || null;
}
export function deleteChallenge(address) {
    db.prepare('DELETE FROM auth_challenges WHERE address = ?').run(address);
}
export function createSession(token, address, ttlMs) {
    const now = Date.now();
    db.prepare('INSERT OR REPLACE INTO auth_sessions(token,address,created_at,expires_at) VALUES(?,?,?,?)')
        .run(token, address, now, now + ttlMs);
}
export function getSession(token) {
    const s = db.prepare('SELECT token, address, expires_at AS expiresAt FROM auth_sessions WHERE token = ?').get(token);
    if (!s) return null;
    if (s.expiresAt < Date.now()) { db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token); return null; }
    return s;
}
export function deleteSession(token) {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
}

// --- treasury proposals (full history, crawled from chain events) ---
// Status ranks ensure a partial update never downgrades a resolved proposal
// (e.g. a backfilled "proposed" event must not overwrite an "awarded" status).
// Audit F-052 adds `resolved`: "this left live chain storage, so it is no
// longer open, but we have not yet seen the event that says how it ended."
// It sits ABOVE approved (so the reconcile pass can close an approved-but-
// vanished row) and BELOW the real outcomes (so the history crawler can still
// upgrade it to awarded/rejected when it reaches that block).
const TREASURY_STATUS_RANK = { proposed: 0, approved: 1, resolved: 2, awarded: 3, rejected: 3 };
export function upsertTreasuryProposal(p) {
    if (p == null || p.id == null) return;
    const ex = db.prepare('SELECT proposer,proposer_name,beneficiary,beneficiary_name,value,bond,status,proposed_block,proposed_at,resolved_block,resolved_at FROM treasury_proposals WHERE id = ?').get(p.id);
    const keep = (v, old) => (v !== undefined && v !== null) ? v : (ex ? old : null);
    let status = ex ? ex.status : null;
    if (p.status) {
        const newRank = TREASURY_STATUS_RANK[p.status] ?? 0;
        const oldRank = status ? (TREASURY_STATUS_RANK[status] ?? 0) : -1;
        if (newRank >= oldRank) status = p.status;
    }
    db.prepare(`INSERT OR REPLACE INTO treasury_proposals
        (id,proposer,proposer_name,beneficiary,beneficiary_name,value,bond,status,proposed_block,proposed_at,resolved_block,resolved_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        p.id,
        keep(p.proposer, ex && ex.proposer),
        keep(p.proposerName, ex && ex.proposer_name),
        keep(p.beneficiary, ex && ex.beneficiary),
        keep(p.beneficiaryName, ex && ex.beneficiary_name),
        keep(p.value, ex && ex.value),
        keep(p.bond, ex && ex.bond),
        status,
        keep(p.proposedBlock, ex && ex.proposed_block),
        keep(p.proposedAt, ex && ex.proposed_at),
        keep(p.resolvedBlock, ex && ex.resolved_block),
        keep(p.resolvedAt, ex && ex.resolved_at),
        Date.now()
    );
}
export function getTreasuryProposals() {
    return db.prepare(`SELECT id, proposer, proposer_name AS proposerName, beneficiary, beneficiary_name AS beneficiaryName,
        value, bond, status, proposed_block AS proposedBlock, proposed_at AS proposedAt,
        resolved_block AS resolvedBlock, resolved_at AS resolvedAt
        FROM treasury_proposals ORDER BY id DESC`).all();
}
// ─── Audit F-075: cluster-wide rate limiting ────────────────────────────────
//
// Read-modify-write under BEGIN IMMEDIATE so two workers racing the same key
// cannot both see "under the limit" and both allow. Without the transaction
// this table would still multiply the limit — just by less, and
// nondeterministically, which is harder to reason about than the honest
// per-process version it replaces.
//
// `decide` receives the stored timestamp list and returns
// { allowed, kept, ... } — see lib/rate-limit.js checkWindow. Keeping the
// arithmetic outside means the window logic stays testable without a database.
export function consumeRateLimit(bucket, subject, decide) {
    // A review caught two defects in the first version of this, both in the
    // failure path — the path that only runs when things are already going
    // wrong, and therefore the one least likely to be exercised before it
    // matters.
    //
    // (1) `BEGIN IMMEDIATE` is itself the statement most likely to throw here:
    //     it is what waits on the write lock, so a busy indexer past
    //     busy_timeout fails RIGHT THERE, with no transaction open. The old
    //     catch then ran a bare `ROLLBACK`, which throws "cannot rollback - no
    //     transaction is active", escapes the catch, and never reaches the
    //     fail-open return. authRateGate has no try/catch of its own, so
    //     /api/auth/challenge and /api/auth/verify would have returned 500 —
    //     the rate limiter causing the outage it exists to prevent, which is
    //     exactly what the comment claimed it would not do.
    //
    // (2) The row was written even when the request was REFUSED. An attacker
    //     already over the limit could therefore keep forcing write
    //     transactions against a single-writer SQLite file at any rate they
    //     chose, contending with the indexer. A limiter must get cheaper under
    //     abuse, not more expensive.
    let began = false;
    try {
        db.exec('BEGIN IMMEDIATE');
        began = true;
        const row = db.prepare('SELECT hits FROM rate_limits WHERE bucket = ? AND subject = ?')
            .get(bucket, subject);
        let hits = [];
        if (row && row.hits) {
            try { hits = JSON.parse(row.hits) || []; } catch (_) { hits = []; }
        }
        const result = decide(hits);

        // Only write when the state actually changed — i.e. when the hit was
        // allowed and recorded. A refusal leaves the stored window untouched.
        if (result.allowed) {
            db.prepare(`
                INSERT INTO rate_limits (bucket, subject, hits, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(bucket, subject) DO UPDATE SET hits = excluded.hits, updated_at = excluded.updated_at
            `).run(bucket, subject, JSON.stringify(result.kept), Date.now());
        }
        db.exec('COMMIT');
        began = false;
        return result;
    } catch (e) {
        // Roll back ONLY if we actually started a transaction.
        if (began) {
            try { db.exec('ROLLBACK'); } catch (_) { /* already unwound */ }
        }
        // FAIL OPEN. Reached now, which it was not before.
        console.warn('[rate-limit] falling open for', bucket, e.message);
        return { allowed: true, remaining: 0, retryAfterMs: 0, kept: [] };
    }
}

// Drop buckets nobody has touched recently. Cheap, and only the indexer runs it.
export function pruneRateLimits(olderThanMs = 24 * 60 * 60 * 1000) {
    try {
        return db.prepare('DELETE FROM rate_limits WHERE updated_at < ?')
            .run(Date.now() - olderThanMs).changes;
    } catch (_) { return 0; }
}

export function countTreasuryProposals() {
    return db.prepare('SELECT COUNT(*) AS c FROM treasury_proposals').get().c;
}

// ─── Audit F-052: close out rows that quietly left chain storage ────────────
//
// Treasury proposals and council motions are DELETED from chain storage when
// they resolve. The live sync therefore sees only open items, and the history
// crawler is what normally supplies the resolving event. If that event is ever
// missed — a scan gap, an RPC failure during the block that resolved it, a
// runtime that emitted a variant we do not decode — the row keeps the last
// status anyone wrote, which is `proposed`. And because the status ranks refuse
// to downgrade, nothing later can move it. The item then shows as OPEN on
// /calendar, /treasury and /council permanently: a motion the council closed
// two years ago, still listed as awaiting votes.
//
// The live sync knows the full open set every tick, so absence from it is
// itself evidence. We record that evidence honestly as `resolved` — meaning
// "definitely not open any more, outcome unknown" — rather than guessing
// awarded/rejected. The history crawler can still upgrade it later.
//
// CALLER CONTRACT, and the reason this is a separate function rather than
// inlined in the sync: only call this with a set you know is complete. An
// empty array from a FAILED query would mark every open item resolved in one
// tick, which is a far worse lie than the one being fixed. The callers pass
// a trusted flag; see syncTreasury / syncCouncil.
// `trusted` is REQUIRED, not advisory. The first version of this pair
// documented the contract in prose and left the caller free to ignore it —
// which the council caller then did, because its live-set build is wrapped in a
// log-and-continue catch. A safety precondition that only exists in a comment
// is not a precondition. Refuse to act without it.
export function resolveMissingTreasuryProposals(liveIds, { trusted = false } = {}) {
    if (!trusted) {
        console.warn('resolveMissingTreasuryProposals called without trusted:true — refusing (F-052).');
        return 0;
    }
    if (!Array.isArray(liveIds)) return 0;
    const open = db.prepare(
        "SELECT id FROM treasury_proposals WHERE status IN ('proposed','approved')"
    ).all();
    const live = new Set(liveIds.map(Number));
    const gone = open.filter(r => !live.has(Number(r.id)));
    if (gone.length === 0) return 0;
    const upd = db.prepare(
        "UPDATE treasury_proposals SET status = 'resolved', updated_at = ? WHERE id = ?"
    );
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
        for (const r of gone) upd.run(now, r.id);
        db.exec('COMMIT');
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
    return gone.length;
}

// F-052 for collectives: `liveIndices` is the COMPLETE set of motion indices
// open on chain right now (the caller must prove that — hence trusted:true).
// A stored motion that is still 'proposed' (no resolving event attributed to
// it) but is no longer open left storage without us seeing how; mark it so it
// stops showing as open. `asOfBlock` is the block the live set was read at: a
// motion proposed after it cannot be judged against that set (the crawler can
// write a brand-new motion between the live read and this call).
export function resolveMissingCollectiveMotions(collective, liveIndices, { trusted = false, asOfBlock = null } = {}) {
    if (!trusted) {
        console.warn('resolveMissingCollectiveMotions called without trusted:true — refusing (F-052).');
        return 0;
    }
    if (!Array.isArray(liveIndices)) return 0;
    const live = new Set(liveIndices.map(Number));
    const stillOpen = getCollectiveMotions(collective).filter(m => m.status === 'proposed');
    const gone = stillOpen.filter(m => !live.has(Number(m.motionIndex))
        && (asOfBlock === null || m.proposedBlock == null || Number(m.proposedBlock) <= Number(asOfBlock)));
    if (gone.length === 0) return 0;
    const upd = db.prepare('UPDATE collective_motions SET left_storage_at = ?, updated_at = ? WHERE collective = ? AND motion_index = ?');
    const now = Date.now();
    runTx(() => { for (const m of gone) upd.run(now, now, collective, m.motionIndex); });
    return gone.length;
}
// Back-compat name for the council (F-052 tests and callers). Indices, not
// hashes: two motions can share a hash, never an index.
export function resolveMissingCouncilMotions(liveIndices, { trusted = false, asOfBlock = null } = {}) {
    if (!trusted) {
        console.warn('resolveMissingCouncilMotions called without trusted:true — refusing (F-052).');
        return 0;
    }
    return resolveMissingCollectiveMotions('council', liveIndices, { trusted, asOfBlock });
}

// --- collective motions (council + technical committee) ---------------------
const isIndex = (v) => Number.isInteger(Number(v)) && v !== null && v !== '' && Number(v) >= 0;

// Insert or enrich one motion. Only non-null fields overwrite, so the crawler
// (proposer, proposal block) and the live sync (live tallies) can each fill in
// what they know without erasing the other's. `open: true` means "seen in
// chain storage right now" and clears a stale left-storage mark.
export function upsertCollectiveMotion(collective, m, { open = false } = {}) {
    if (!m || !m.hash || !isIndex(m.motionIndex)) return false;
    db.prepare(`INSERT INTO collective_motions
        (collective, motion_index, hash, proposer, proposer_name, section, method, threshold,
         proposed_block, proposed_event_index, proposed_at, live_ayes, live_nays, left_storage_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)
        ON CONFLICT(collective, motion_index) DO UPDATE SET
            hash                 = excluded.hash,
            proposer             = COALESCE(excluded.proposer, proposer),
            proposer_name        = COALESCE(excluded.proposer_name, proposer_name),
            section              = COALESCE(excluded.section, section),
            method               = COALESCE(excluded.method, method),
            threshold            = COALESCE(excluded.threshold, threshold),
            proposed_block       = COALESCE(excluded.proposed_block, proposed_block),
            proposed_event_index = COALESCE(excluded.proposed_event_index, proposed_event_index),
            proposed_at          = COALESCE(excluded.proposed_at, proposed_at),
            live_ayes            = COALESCE(excluded.live_ayes, live_ayes),
            live_nays            = COALESCE(excluded.live_nays, live_nays),
            left_storage_at      = CASE WHEN ? THEN NULL ELSE left_storage_at END,
            updated_at           = excluded.updated_at`).run(
        collective, Number(m.motionIndex), String(m.hash),
        m.proposer ?? null, m.proposerName ?? null, m.section ?? null, m.method ?? null,
        m.threshold ?? null, m.proposedBlock ?? null, m.proposedEventIndex ?? null, m.proposedAt ?? null,
        m.liveAyes ?? null, m.liveNays ?? null, Date.now(), open ? 1 : 0);
    return true;
}

// Record one resolving event (Closed / Approved / Disapproved / Executed). It
// carries only the hash; attribution to a motion happens at read time.
export function insertCollectiveMotionEvent(collective, e) {
    if (!e || !e.hash || !EVENT_KINDS.includes(e.kind) || !Number.isInteger(Number(e.block))) return false;
    db.prepare(`INSERT INTO collective_motion_events (collective, hash, block, event_index, kind, ayes, nays, at)
        VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(collective, hash, block, kind) DO UPDATE SET
            event_index = CASE WHEN excluded.event_index >= 0 THEN excluded.event_index ELSE event_index END,
            ayes = COALESCE(excluded.ayes, ayes),
            nays = COALESCE(excluded.nays, nays),
            at   = COALESCE(excluded.at, at)`).run(
        collective, String(e.hash), Number(e.block),
        Number.isInteger(Number(e.eventIndex)) && e.eventIndex !== null ? Number(e.eventIndex) : -1,
        e.kind, e.ayes ?? null, e.nays ?? null, e.at ?? null);
    return true;
}

// Every motion of one collective, newest first, with status / tally / resolved
// block attributed from the event table. Same shape the API has always served.
export function getCollectiveMotions(collective) {
    return collectiveMotionRows(collective, null);
}
// One hash's motions (every proposal of that call), same shape and the same
// attribution as getCollectiveMotions, without loading the whole collective.
// Events are attributed per hash, so the result equals that hash's slice of the
// full list.
export function getCollectiveMotionsByHash(collective, hash) {
    return collectiveMotionRows(collective, String(hash).toLowerCase());
}
// The call hash of the motion with this index, or null.
export function getCollectiveMotionHashByIndex(collective, motionIndex) {
    const r = db.prepare('SELECT hash FROM collective_motions WHERE collective = ? AND motion_index = ? LIMIT 1').get(collective, Number(motionIndex));
    return r ? String(r.hash) : null;
}
function collectiveMotionRows(collective, lowerHash) {
    const byHash = lowerHash !== null;
    const motions = db.prepare(`SELECT motion_index AS motionIndex, hash, proposer, proposer_name AS proposerName,
            section, method, threshold, proposed_block AS proposedBlock, proposed_event_index AS proposedEventIndex,
            proposed_at AS proposedAt, live_ayes AS liveAyes, live_nays AS liveNays, left_storage_at AS leftStorageAt
        FROM collective_motions WHERE collective = ?${byHash ? ' AND LOWER(hash) = ?' : ''}`).all(...(byHash ? [collective, lowerHash] : [collective])).map(r => ({ ...r }));
    const events = db.prepare(`SELECT hash, block, event_index AS eventIndex, kind, ayes, nays, at
        FROM collective_motion_events WHERE collective = ?${byHash ? ' AND LOWER(hash) = ?' : ''}`).all(...(byHash ? [collective, lowerHash] : [collective])).map(r => ({ ...r }));
    return attributeMotionEvents(motions, events)
        .sort((a, b) => Number(b.motionIndex) - Number(a.motionIndex))
        .map(m => ({
            hash: m.hash, motionIndex: m.motionIndex, proposer: m.proposer, proposerName: m.proposerName,
            section: m.section, method: m.method, threshold: m.threshold, status: m.status,
            ayes: m.ayes, nays: m.nays, proposedBlock: m.proposedBlock, proposedAt: m.proposedAt,
            resolvedBlock: m.resolvedBlock, resolvedAt: m.resolvedAt
        }));
}
export function getCouncilMotions() { return getCollectiveMotions('council'); }
export function countCollectiveMotions(collective) {
    return db.prepare('SELECT COUNT(*) AS c FROM collective_motions WHERE collective = ?').get(collective).c;
}
export function countCouncilMotions() { return countCollectiveMotions('council'); }

// One-time: carry the legacy hash-keyed council table over.
//
// Only the MOTIONS move, plus a "left storage" mark for anything that was not
// still open. The legacy OUTCOME fields are not trusted: in a merged row the
// status, the tally and the resolved block can each come from a different one
// of the merged motions (the status rank took the highest; the block and the
// tally took whichever event the descending backfill wrote last). Turning that
// into an event would hand one motion the other's outcome, permanently — a
// review reproduced exactly that (#31 disapproved shown as executed). Instead
// every block the legacy table knew about is QUEUED for the governance
// gap-fill pass, which re-reads the real events; the motion locator finds
// whatever the legacy table never had.
export function migrateCouncilMotionsToCollective() {
    const done = getKv('migration:collective-motions');
    if (done) return { ...done, skipped: true };
    const rows = db.prepare(`SELECT hash, motion_index, proposer, proposer_name, section, method, threshold, status,
        ayes, nays, proposed_block, proposed_at, resolved_block, updated_at FROM council_motions`).all();
    let motions = 0, queued = 0, unindexed = 0;
    const blocks = new Set();
    runTx(() => {
        for (const r of rows) {
            if (!isIndex(r.motion_index) || !r.hash) { unindexed++; continue; }
            upsertCollectiveMotion('council', {
                motionIndex: r.motion_index, hash: r.hash, proposer: r.proposer, proposerName: r.proposer_name,
                section: r.section, method: r.method, threshold: r.threshold,
                proposedBlock: r.proposed_block, proposedAt: r.proposed_at,
                liveAyes: r.status === 'proposed' ? r.ayes : null,
                liveNays: r.status === 'proposed' ? r.nays : null
            });
            motions++;
            // Not open any more (or outcome unknown): show it as finished until
            // the re-read events say how — never as still open.
            if (r.status && r.status !== 'proposed') {
                db.prepare('UPDATE collective_motions SET left_storage_at = ? WHERE collective = ? AND motion_index = ?')
                    .run(r.updated_at || Date.now(), 'council', r.motion_index);
            }
            for (const b of [r.proposed_block, r.resolved_block]) {
                if (Number.isInteger(Number(b)) && b !== null && Number(b) > 0) blocks.add(Number(b));
            }
        }
        for (const b of blocks) {
            if (queueOneIfAbsent(db, 'governance', b, 'collective-motions migration: re-read the events of a legacy motion block')) queued++;
        }
    });
    const result = { motions, queued, unindexed, completedAt: Date.now() };
    setKv('migration:collective-motions', result);
    return { ...result, skipped: false };
}

// Light rows for the locator: what we hold per index.
export function getCollectiveMotionIndex(collective) {
    return db.prepare(`SELECT motion_index AS motionIndex, hash, proposed_block AS proposedBlock
        FROM collective_motions WHERE collective = ? ORDER BY motion_index`).all(collective).map(r => ({ ...r }));
}

// ─── Address labels (v2: community-sourced + voting) ──────────────────────
// Storage model:
//   address_labels         — one row per (address, signer); signer == address
//                            is a "self" label, signer != address is community.
//                            vetoed_at non-null = hidden by the address owner.
//   address_label_votes    — one ±1 row per (label, voter). Cleared by DELETE.
//   address_label_reports  — one row per (label, reporter). N reports auto-hide.
//
// Caller (server.js) is responsible for verifying the signer's signature
// BEFORE calling any of the write functions below.

// Insert or update a label. Works for both self and community labels — the
// signer-must-match-address check is the API layer's job, not the db's.
export function upsertAddressLabel({ address, signer, label }) {
    const now = Date.now();
    db.prepare(`
        INSERT INTO address_labels (address, signer, label, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(address, signer) DO UPDATE SET
            label = excluded.label,
            updated_at = excluded.updated_at,
            vetoed_at = NULL   -- re-edit by the same signer un-vetoes their own row
    `).run(address, signer, label, now, now);
}

export function deleteAddressLabel(address, signer) {
    // Cascade the votes + reports too so we don't accumulate orphans.
    db.exec('BEGIN IMMEDIATE');
    try {
        db.prepare('DELETE FROM address_label_votes WHERE label_address = ? AND label_signer = ?').run(address, signer);
        db.prepare('DELETE FROM address_label_reports WHERE label_address = ? AND label_signer = ?').run(address, signer);
        db.prepare('DELETE FROM address_labels WHERE address = ? AND signer = ?').run(address, signer);
        db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Owner veto / un-veto. Only meaningful for community labels (signer != address);
// for a self-label the signer can just delete or update their own row.
export function setLabelVeto(address, signer, vetoed) {
    db.prepare(`
        UPDATE address_labels SET vetoed_at = ?
        WHERE address = ? AND signer = ?
    `).run(vetoed ? Date.now() : null, address, signer);
}

// Vote on a label. Pass `vote = 0` to clear an existing vote.
export function upsertLabelVote({ labelAddress, labelSigner, voter, vote }) {
    if (!vote || vote === 0) {
        db.prepare(`
            DELETE FROM address_label_votes
            WHERE label_address = ? AND label_signer = ? AND voter = ?
        `).run(labelAddress, labelSigner, voter);
        return;
    }
    const v = vote > 0 ? 1 : -1;
    db.prepare(`
        INSERT INTO address_label_votes (label_address, label_signer, voter, vote, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(label_address, label_signer, voter) DO UPDATE SET
            vote = excluded.vote,
            created_at = excluded.created_at
    `).run(labelAddress, labelSigner, voter, v, Date.now());
}

// Insert a report. No-op if this reporter already reported this label.
export function reportLabel({ labelAddress, labelSigner, reporter, reason }) {
    db.prepare(`
        INSERT OR IGNORE INTO address_label_reports
            (label_address, label_signer, reporter, reason, created_at)
        VALUES (?, ?, ?, ?, ?)
    `).run(labelAddress, labelSigner, reporter, (reason || '').slice(0, 200), Date.now());
}

// All labels for an address, with aggregated vote totals + report count.
// `viewer` (optional) — when set, each row carries the viewer's own vote
// (-1, 0, +1) so the frontend can render voting buttons in their current
// state without a second query. The caller decides whether to filter out
// hidden labels (over-reported / vetoed); this function returns them all.
//
// Sort order is the canonical display order:
//   1. self-labels first (signer == address)
//   2. then community labels by net score, descending
//   3. tie-break by createdAt ascending (older suggestion wins)
export function getLabelsForAddress(address, viewer = null) {
    const rows = db.prepare(`
        SELECT
            l.address,
            l.signer,
            l.label,
            l.created_at  AS createdAt,
            l.updated_at  AS updatedAt,
            l.vetoed_at   AS vetoedAt,
            (l.signer = l.address) AS isSelf,
            COALESCE((SELECT SUM(CASE WHEN v.vote > 0 THEN 1 ELSE 0 END)
                      FROM address_label_votes v
                      WHERE v.label_address = l.address AND v.label_signer = l.signer), 0) AS upvotes,
            COALESCE((SELECT SUM(CASE WHEN v.vote < 0 THEN 1 ELSE 0 END)
                      FROM address_label_votes v
                      WHERE v.label_address = l.address AND v.label_signer = l.signer), 0) AS downvotes,
            COALESCE((SELECT COUNT(*) FROM address_label_reports r
                      WHERE r.label_address = l.address AND r.label_signer = l.signer), 0) AS reportCount,
            (SELECT v.vote FROM address_label_votes v
             WHERE v.label_address = l.address AND v.label_signer = l.signer AND v.voter = ?) AS viewerVote
        FROM address_labels l
        WHERE l.address = ?
    `).all(viewer || '', address);
    // Bring booleans into JS-land and compute net score / pickable flag.
    return rows.map(r => {
        const score = (Number(r.upvotes) || 0) - (Number(r.downvotes) || 0);
        return {
            address: r.address,
            signer: r.signer,
            label: r.label,
            isSelf: !!r.isSelf,
            score,
            upvotes: Number(r.upvotes) || 0,
            downvotes: Number(r.downvotes) || 0,
            reportCount: Number(r.reportCount) || 0,
            vetoed: r.vetoedAt != null,
            viewerVote: r.viewerVote == null ? 0 : Number(r.viewerVote),
            createdAt: r.createdAt,
            updatedAt: r.updatedAt
        };
    }).sort((a, b) => {
        if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
        if (a.score !== b.score) return b.score - a.score;
        return (a.createdAt || 0) - (b.createdAt || 0);
    });
}

// Returns the SINGLE highest-priority visible label for an address, or null.
// "Visible" = not vetoed by owner AND (is_self OR (score >= 0 AND reports
// below threshold)).
//
// This is the only per-address label reader; the bulk-decorate path
// (getTopLabelsBulk was also removed under F-141) has no surviving twin, so
// the visibility rule above exists in exactly one place. Keep it that way —
// a second copy is how a vetoed or mass-reported label leaks back into a
// list view after only the primary reader is patched.
export function getTopLabel(address, reportHideThreshold = 3) {
    const rows = getLabelsForAddress(address, null);
    for (const r of rows) {
        if (r.vetoed) continue;
        if (r.isSelf) return r;
        if (r.score >= 0 && r.reportCount < reportHideThreshold) return r;
    }
    return null;
}

// Audit F-141 — DELETED: `getSelfLabel()`, `getTopLabelsBulk()`,
// `countAddressLabels()`, `countLabelVotes()`. All four were exported and
// never called from server.js, email.js, the .mjs tools or the tests.
//
// `getSelfLabel` advertised itself as a "backwards-compat shim for v1
// callers". There were no v1 callers left, and it had drifted: it read
// address_labels directly and honoured only `vetoed_at`, ignoring the vote
// score and the report threshold that getTopLabel applies. A shim that
// enforces a WEAKER visibility rule than the function it shadows is a
// privacy regression waiting for its first caller — someone reaching for the
// "simple" one would have published a label the community had already
// downvoted or reported past the hide threshold.
//
// `getTopLabelsBulk` was a genuine performance helper, but it re-implemented
// getTopLabel's priority rule in SQL + JS. Two copies of a visibility rule
// is the F-164 shape of bug: patch one, ship the other. If a list view ever
// needs bulk decoration again, restore it as a batching wrapper that reuses
// getTopLabel's predicate, not as a second implementation of it.
//
// The two COUNT(*) helpers were never wired to a metric or a diag route.

// ─── Scan-failure retry queue ──────────────────────────────────────────────
// Per-indexer record of blocks that errored on first scan. The gap-fill
// phase in each indexer's sync function reads from here, retries each
// entry, and clears it on success. Rows that hit the retry cap stay in
// the table for operator inspection but are no longer returned by
// getScanFailures.

// Idempotent upsert. First insertion records first_at + initial error;
// subsequent failures for the same (indexer, block) increment the attempts
// counter and overwrite last_error / last_at so the operator can see the
// latest reason and oldest first_at side by side.
export function recordScanFailure(indexer, block, errMessage) {
    const now = Date.now();
    const msg = String(errMessage || '').slice(0, 500);
    db.prepare(`
        INSERT INTO scan_failures (indexer, block, attempts, last_error, first_at, last_at)
        VALUES (?, ?, 1, ?, ?, ?)
        ON CONFLICT(indexer, block) DO UPDATE SET
            attempts   = attempts + 1,
            last_error = excluded.last_error,
            last_at    = excluded.last_at
    `).run(indexer, block, msg, now, now);
}

// Queue a height for scanning WITHOUT counting it as an attempt.
//
// Audit F-010. recordScanFailure() above does `attempts = attempts + 1` on
// conflict, which is right for its job: it records that a fetch was tried and
// failed. The skip-tail drain is not that. It is bookkeeping — "this height was
// never attempted, put it in the queue" — and routing it through
// recordScanFailure would increment the attempt counter of any height that
// already had a row.
//
// That matters because addTail()'s bounding step deliberately OVER-approximates
// (it merges the two closest ranges rather than dropping one, so no height is
// ever lost), which means the drain can legitimately touch heights that were
// never skipped and may already be mid-retry. A height sitting at 9 real
// failures would be pushed to 10 by a write that attempted nothing — and
// getScanFailures() filters `attempts < maxAttempts`, so it would silently stop
// being retried. A repair queue that retires blocks it never tried is worse
// than no queue, because the status line still counts it as known and handled.
//
// DO NOTHING on conflict: if a row already exists, the existing bookkeeping is
// better than anything this call knows. The row is already queued either way.
//
// The SQL lives in lib/scan-queue.js so tools/requeue-scan-range.mjs runs the
// identical statement.
export function queueScanFailureIfAbsent(indexer, block, errMessage) {
    return queueOneIfAbsent(db, indexer, block, errMessage);
}
// The node was away again for a height that is already queued: move it behind the others, so that a block whose read
// always times out does not hold the head of the queue. Its attempts and its error stay. A row past the cap is not
// touched: it is not in the queue, and its last_at says when the amnesty takes it.
export function rotateDeferredScanFailure(indexer, block, maxAttempts = 10) {
    db.prepare('UPDATE scan_failures SET last_at = ? WHERE indexer = ? AND block = ? AND attempts < ?').run(Date.now(), indexer, block, maxAttempts);
}
// For heights backed by independent evidence (the motion locator): queue, or
// give a retired row its attempts back. See lib/scan-queue.js.
export function queueOrRearmScanFailure(indexer, block, reason) {
    return queueOrRearm(db, indexer, block, reason);
}

// Clear a single (indexer, block) entry — called after a retry succeeds.
export function clearScanFailure(indexer, block) {
    db.prepare('DELETE FROM scan_failures WHERE indexer = ? AND block = ?').run(indexer, block);
}

// NOTE: countScanFailures() already exists further down this file (it returns
// { retrying, permanent, total }); don't add a second one. Audit F-050 is
// about USING those counts — see deriveIndexStatus in lib/index-status.js.

// Audit F-141 — DELETED: `requeueScanFailures(indexer, maxAttempts)`, the
// unconditional per-indexer requeue. Note the surviving neighbour below is
// `requeueTransientScanFailures`, which IS live (server.js startup) — the two
// names differ by one word and only one of them was ever called.
//
// The deleted one reset `attempts = 0` for EVERY abandoned row of an indexer
// regardless of why it failed. Applied to a block that is genuinely
// undecodable, that does not repair anything: the row cycles back through the
// retry queue, burns maxAttempts of RPC and writer-lock time, and lands back
// where it started — forever, every time an operator runs it. That is why the
// live rescue path matches on the RPC-unavailable error patterns instead: it
// requeues only failures whose attempts should never have counted, so it is
// idempotent in the sense that matters (a second run finds nothing to do).
//
// If a blunt "requeue everything for indexer X" is ever needed for a one-off
// repair, write it as a script under tools/ where its blast radius is
// explicit, not as a permanent export that looks like the safe option.

// Rescue blocks that were abandoned because the NODE was unavailable, not
// because the block was bad. Those attempts should never have counted (see
// lib/rpc-errors.js); this repairs the rows that predate that fix. Idempotent:
// once requeued the rows either succeed and disappear, or fail for a real
// reason and no longer match these patterns.
export function requeueTransientScanFailures(maxAttempts = 10) {
    const likes = rpcUnavailableLikePatterns();
    const clause = likes.map(() => 'LOWER(last_error) LIKE ?').join(' OR ');
    const info = db.prepare(
        `UPDATE scan_failures SET attempts = 0 WHERE attempts >= ? AND (${clause})`
    ).run(maxAttempts, ...likes);
    return Number(info && info.changes) || 0;
}

// Return up to `limit` failures for the given indexer, oldest first,
// excluding rows that have exceeded the retry cap. Caller decides what
// to do with the cap — surface the row in a UI, log it, or just leave
// it alone. Rows above the cap stay in the table forever (no auto-prune)
// since they're a signal that something is genuinely broken for that
// block.
export function getScanFailures(indexer, limit = 20, maxAttempts = 10) {
    return db.prepare(`
        SELECT block, attempts, last_error AS lastError,
               first_at AS firstAt, last_at AS lastAt
        FROM scan_failures
        WHERE indexer = ? AND attempts < ?
        ORDER BY last_at ASC
        LIMIT ?
    `).all(indexer, maxAttempts, limit);
}

// The lowest height with an outstanding failure row, or null if the queue is
// empty. Audit F-004/F-009/F-010 (round 2): this is what the contiguous
// watermark is derived from each tick, so the watermark self-heals — clearing
// the row is the only bookkeeping a repair has to do.
//
// Deliberately counts PERMANENT failures (attempts >= cap) too. A block the RPC
// cannot serve is still a hole; excluding it would let the watermark sail past
// the one class of gap that is never going to fill itself, which is precisely
// the dishonesty F-004 is about. `deriveIndexStatus` already distinguishes
// "Repairing" from "Degraded" for the operator.
//
// O(log n): MIN over the `indexer` prefix of idx_scan_failures_replay.
export function getLowestScanFailure(indexer) {
    const row = db.prepare(
        'SELECT MIN(block) AS lo FROM scan_failures WHERE indexer = ?'
    ).get(indexer);
    const lo = row && row.lo != null ? Number(row.lo) : NaN;
    return Number.isFinite(lo) ? lo : null;
}

// One-time rebuild of validator commission triggers (audit F-198).
//
// `mergeValidatorTriggers` is deliberately additive (F-115): a >50% crossing
// older than the rolling history window has to survive, so triggers are merged
// rather than replaced. The consequence, once F-198 established that some
// stored triggers are FABRICATED — phantom "0% → 51%" crossings synthesised
// from un-elected eras that erasValidatorPrefs answers with default prefs — is
// that fixing the producer does nothing for rows already written. They never
// age out, by design.
//
// So the filter fix needs a companion that clears the bad rows once. Rebuilding
// (rather than deleting) is what keeps the F-115 property: every crossing the
// CURRENT stored history actually supports is written back, so a genuine old
// cross is preserved and only the invented ones disappear.
//
// `rebuild` is passed in by server.js — this module must not import the
// trigger-derivation logic, which lives with the scanner.
export function rebuildValidatorTriggers(rebuild) {
    if (getKv('migration:rebuild-commission-triggers')) return { skipped: true, addresses: 0, triggers: 0, removed: 0 };
    let addresses = 0, triggers = 0, before = 0;
    const rows = db.prepare('SELECT DISTINCT address FROM validator_history').all();
    for (const { address } of rows) {
        const history = getValidatorHistory(address);
        if (!history || !history.length) continue;
        // Count what was there FIRST. The first version of this reported only
        // the crossings it kept — "373 genuine crossing(s) kept" — which says
        // nothing about whether the migration removed any fabricated ones, and
        // removing them is the entire point. An operator reading that line
        // could not tell a real cleanup from a no-op, and by the time anyone
        // asks, the flag has been set and the number is unrecoverable.
        before += (getValidatorTriggers(address) || []).length;
        const rebuilt = rebuild(history) || [];
        replaceValidatorTriggers(address, rebuilt);
        addresses++;
        triggers += rebuilt.length;
    }
    const removed = Math.max(0, before - triggers);
    setKv('migration:rebuild-commission-triggers', { addresses, before, triggers, removed, completedAt: Date.now() });
    return { skipped: false, addresses, before, triggers, removed };
}

// Periodic amnesty for scan failures that have exhausted their retry budget.
//
// Adversarial review of the F-004 watermark split. getLowestScanFailure counts
// PERMANENT rows (attempts >= cap) on purpose — a block the node cannot serve
// is still a hole, and letting the watermark sail past it is the dishonesty
// F-004 is about. But nothing in-process could ever clear such a row:
// getScanFailures excludes them from the retry pass, requeueTransientScanFailures
// only matches connection-level error text, and the F-046 amnesty resets an
// in-memory Map rather than this table. The blunt requeueScanFailures was
// deleted as dead code in the same batch.
//
// So one permanently-unreadable height froze latestScannedBlock at F-1 and the
// status at Degraded FOR THE LIFE OF THE DATABASE — recoverable only by
// hand-editing SQLite. Downstream: /api/staking-rewards-status advertising a
// watermark millions of blocks below reality, analytics permanently flagged
// incomplete, the SPA never showing Synced.
//
// "Count them but never retry them" is not a defensible pair. This is the
// missing half: after `olderThanMs`, give exhausted rows their attempts back so
// the normal retry pass picks them up again. Bounded by `limit` so an amnesty
// cannot itself become a thundering re-scan, and oldest-first so a genuinely
// dead height is retried at a slow, predictable cadence rather than starving
// newer ones.
//
// A height that is truly unreadable simply fails again and returns to the
// permanent pool — costing one RPC call per amnesty window, which is the price
// of not silently freezing the index.
export function requeueExhaustedScanFailures(maxAttempts = 10, olderThanMs = 6 * 3600_000, limit = 25) {
    const cutoff = Date.now() - Math.max(0, olderThanMs);
    const info = db.prepare(`
        UPDATE scan_failures SET attempts = 0
         WHERE rowid IN (
            SELECT rowid FROM scan_failures
             WHERE attempts >= ? AND last_at < ?
             ORDER BY last_at ASC
             LIMIT ?
         )
    `).run(maxAttempts, cutoff, limit);
    return Number(info && info.changes) || 0;
}

// Counts split by "retrying" (under cap) vs "permanent" (at/over cap) so
// operators can quickly tell whether the queue is just busy or whether
// blocks are genuinely stuck.
export function countScanFailures(indexer, maxAttempts = 10) {
    const row = db.prepare(`
        SELECT
            SUM(CASE WHEN attempts <  ? THEN 1 ELSE 0 END) AS retrying,
            SUM(CASE WHEN attempts >= ? THEN 1 ELSE 0 END) AS permanent,
            COUNT(*) AS total
        FROM scan_failures
        WHERE indexer = ?
    `).get(maxAttempts, maxAttempts, indexer);
    return {
        retrying:  Number(row && row.retrying)  || 0,
        permanent: Number(row && row.permanent) || 0,
        total:     Number(row && row.total)     || 0
    };
}

// Undecodable-extrinsic and recovered-block rows (lib/extrinsic-decode.js
// recoverBlockDecode). extrinsicDecode counts rows keyed 'extrinsic_decode'
// or 'extrinsic_decode:<index>' (one per bad extrinsic); the range keeps the
// lookup on the (indexer, block) primary key (':' is 0x3a, ';' 0x3b).
// blockDecodeRecovered counts blocks whose whole-block decode failed although
// every extrinsic decoded alone. Neither is retried by any indexer.
export function countDecodeFailures() {
    const ext = db.prepare(
        "SELECT COUNT(*) AS c FROM scan_failures WHERE indexer >= 'extrinsic_decode' AND indexer < 'extrinsic_decode;'"
    ).get();
    const rec = db.prepare(
        "SELECT COUNT(*) AS c FROM scan_failures WHERE indexer = 'block_decode_recovered'"
    ).get();
    return {
        extrinsicDecode: Number(ext && ext.c) || 0,
        blockDecodeRecovered: Number(rec && rec.c) || 0
    };
}

// --- one-time migration of legacy JSON caches ---
function tableCount(table) {
    return db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
}
function readJsonFile(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
function migrateFromJson(dataDir) {
    const j = name => path.join(dataDir, name);

    if (tableCount('validators') === 0) {
        const d = readJsonFile(j('cache.json'));
        if (d && Array.isArray(d.validators) && d.validators.length) {
            replaceValidators(d.validators, { totalCount: d.totalCount ?? d.validators.length, lastSync: d.lastSync ?? 0, status: d.status ?? 'Synced' });
            console.log('Migrated validators from JSON:', d.validators.length);
        }
    }
    if (tableCount('holders') === 0) {
        const d = readJsonFile(j('holders_cache.json'));
        if (d && Array.isArray(d.holders) && d.holders.length) {
            replaceHolders(d.holders, { totalCount: d.totalCount ?? d.holders.length, lastSync: d.lastSync ?? 0, status: d.status ?? 'Synced' });
            console.log('Migrated holders from JSON:', d.holders.length);
        }
    }
    if (tableCount('transactions') === 0) {
        const d = readJsonFile(j('transactions_cache.json'));
        if (d && Array.isArray(d.transactions) && d.transactions.length) {
            insertTransactions(d.transactions);
            setSyncState('transactions', { lastSync: d.lastSync ?? 0, status: d.status ?? 'Synced', latestScannedBlock: d.latestScannedBlock ?? 0, oldestScannedBlock: d.oldestScannedBlock ?? 0, scannedBlocks: d.scannedBlocks ?? 0, scannerVersion: d.scannerVersion ?? 0 });
            console.log('Migrated transactions from JSON:', d.transactions.length);
        }
    }
    if (tableCount('blocks') === 0) {
        const d = readJsonFile(j('blocks_cache.json'));
        if (d && Array.isArray(d.blocks) && d.blocks.length) { insertBlocks(d.blocks); console.log('Migrated blocks from JSON:', d.blocks.length); }
    }
    if (tableCount('events') === 0) {
        const d = readJsonFile(j('events_cache.json'));
        if (d && Array.isArray(d.events) && d.events.length) { insertEvents(d.events); console.log('Migrated events from JSON:', d.events.length); }
    }
    if (tableCount('validator_history') === 0) {
        const d = readJsonFile(j('validator_history_cache.json'));
        if (d && typeof d === 'object') {
            const rows = [];
            for (const era of Object.keys(d)) {
                const eraData = d[era];
                if (!eraData || typeof eraData !== 'object') continue;
                for (const addr of Object.keys(eraData)) {
                    const v = eraData[addr] || {};
                    rows.push({ era: Number(era), address: addr, commission: v.commission, stake: v.stake, apy: v.apy });
                }
            }
            if (rows.length) { upsertValidatorHistory(rows); console.log('Migrated validator history from JSON:', rows.length); }
        }
    }
    if (tableCount('validator_triggers') === 0) {
        const d = readJsonFile(j('validator_triggers_cache.json'));
        if (d && typeof d === 'object') {
            for (const addr of Object.keys(d)) {
                if (Array.isArray(d[addr]) && d[addr].length) replaceValidatorTriggers(addr, d[addr]);
            }
        }
    }
    if (!getKv('network_info')) {
        const d = readJsonFile(j('network_info_cache.json'));
        if (d && d.networkInfo) setKv('network_info', { networkInfo: d.networkInfo, lastSync: d.lastSync ?? 0, status: d.status ?? 'Synced' });
    }
    if (tableCount('staking_rewards') === 0) {
        const d = readJsonFile(j('staking_rewards_cache.json'));
        if (d && d.rewards && typeof d.rewards === 'object') {
            const rows = [];
            for (const stash of Object.keys(d.rewards)) {
                const list = d.rewards[stash];
                if (!Array.isArray(list)) continue;
                for (const r of list) {
                    rows.push({ id: r.id || `${r.block}-${r.eventIndex}`, stash, amount: r.amount, era: r.era, validator: r.validator, block: r.block, blockHash: r.blockHash, eventIndex: r.eventIndex, timestamp: r.timestamp });
                }
            }
            if (rows.length) { insertStakingRewards(rows); console.log('Migrated staking rewards from JSON:', rows.length); }
            setSyncState('staking_rewards', {
                latestScannedBlock: d.latestScannedBlock ?? 0, oldestScannedBlock: d.oldestScannedBlock ?? 0,
                backfillCursor: d.backfillCursor ?? 0, backfillComplete: !!d.backfillComplete,
                initialized: !!d.initialized, lastSync: d.lastSync ?? 0, status: d.status ?? 'Synced'
            });
        }
    }
}

// ─── Email alert helpers ─────────────────────────────────────────────────────
// All times are epoch ms. event_prefs is stored as a JSON string and parsed
// on read for the caller's convenience.

function mapSubscriber(row) {
    if (!row) return null;
    let prefs = {};
    try { prefs = JSON.parse(row.event_prefs || '{}'); } catch (_) { prefs = {}; }
    return {
        id:                  row.id,
        email:               row.email,
        emailLower:          row.email_lc,
        confirmationToken:   row.confirmation_token,
        unsubscribeToken:    row.unsubscribe_token,
        confirmedAt:         row.confirmed_at,
        unsubscribedAt:      row.unsubscribed_at,
        eventPrefs:          prefs,
        source:              row.source,
        walletAddress:       row.wallet_address,
        createdAt:           row.created_at,
        updatedAt:           row.updated_at
    };
}

// Audit F-141 — intentionally NOT exported (nor is getEmailSubscriberById
// below). Both are only ever called from inside this file, and both hand back
// the FULL subscriber row: confirmation_token and unsubscribe_token included.
// Those two columns are bearer credentials — anything holding them can confirm
// or unsubscribe an address without proving control of the mailbox. Exporting
// a whole-row reader keyed on an attacker-suppliable email invites a route
// that spreads the tokens into a JSON response by accident. The functions stay
// (they are load-bearing for subscribe/confirm/unsubscribe); only the module
// surface shrinks. If a caller outside db.js genuinely needs subscriber data,
// export a projection that omits the tokens rather than re-adding `export`.
function getEmailSubscriberByEmail(email) {
    const lc = String(email || '').trim().toLowerCase();
    if (!lc) return null;
    return mapSubscriber(db.prepare('SELECT * FROM email_subscribers WHERE email_lc = ?').get(lc));
}
// Audit F-110: confirmation tokens had no expiry column and were never
// rotated, while the subscribe modal told users the link was "valid for 24
// hours". A months-old link in a mailbox stayed a live opt-in credential.
// TOKEN_TTL is enforced in the lookup so an expired token simply does not
// resolve, and resendConfirmationToken() rotates on every resend.
export const CONFIRM_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function rotateConfirmationToken(id, newToken) {
    db.prepare('UPDATE email_subscribers SET confirmation_token = ?, updated_at = ? WHERE id = ?')
        .run(newToken, Date.now(), id);
    return getEmailSubscriberById(id);
}

// Is this confirmation token still within its TTL? Measured from the row's
// updated_at, which rotation bumps.
export function isConfirmationTokenFresh(row) {
    if (!row) return false;
    const stamp = Number(row.updatedAt || row.createdAt || 0);
    if (!Number.isFinite(stamp) || stamp <= 0) return false;
    return (Date.now() - stamp) <= CONFIRM_TOKEN_TTL_MS;
}

export function getEmailSubscriberByConfirmationToken(token) {
    if (!token) return null;
    return mapSubscriber(db.prepare('SELECT * FROM email_subscribers WHERE confirmation_token = ?').get(token));
}
export function getEmailSubscriberByUnsubscribeToken(token) {
    if (!token) return null;
    return mapSubscriber(db.prepare('SELECT * FROM email_subscribers WHERE unsubscribe_token = ?').get(token));
}
// Audit F-141 — intentionally NOT exported; see getEmailSubscriberByEmail
// above for the token-leak reasoning. Internal callers only.
function getEmailSubscriberById(id) {
    if (id == null) return null;
    return mapSubscriber(db.prepare('SELECT * FROM email_subscribers WHERE id = ?').get(id));
}

// Insert a brand-new (unconfirmed) subscriber. If the email already exists
// — whether confirmed or not — returns the existing row WITHOUT modifying
// it; the caller decides whether to resend the confirmation email.
export function createEmailSubscriberIfMissing({ email, confirmationToken, unsubscribeToken, eventPrefs, source, walletAddress }) {
    const now = Date.now();
    const lc = String(email || '').trim().toLowerCase();
    const existing = getEmailSubscriberByEmail(lc);
    if (existing) return { created: false, subscriber: existing };
    db.prepare(`INSERT INTO email_subscribers
        (email, email_lc, confirmation_token, unsubscribe_token, event_prefs, source, wallet_address, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
        email.trim(),
        lc,
        confirmationToken,
        unsubscribeToken,
        JSON.stringify(eventPrefs || {}),
        source ?? null,
        walletAddress ?? null,
        now, now
    );
    return { created: true, subscriber: getEmailSubscriberByEmail(lc) };
}

// A row made by a validator follow has empty preferences (it receives no
// governance mail). When that person later signs up through the general alerts
// button they must get the same defaults as any new general subscriber: fill the
// preferences from this signup, only when the stored set is empty. A row with
// preferences is returned as it is. Validator follows are not touched.
export function adoptDefaultPrefsIfEmpty(subscriber, prefs) {
    if (!subscriber || !prefs || Object.keys(subscriber.eventPrefs || {}).length > 0) return subscriber;
    return setEmailSubscriberPrefs(subscriber.unsubscribeToken, prefs) || subscriber;
}

// Mark a subscriber confirmed. Returns the (post-update) row, or null if no
// such confirmation token exists. Idempotent — re-confirming is a no-op.
export function confirmEmailSubscriber(token) {
    const row = getEmailSubscriberByConfirmationToken(token);
    if (!row) return null;
    // Audit F-042, the half that was still missing: this guarded on
    // `!row.confirmedAt`, so a subscriber who had confirmed, unsubscribed and
    // then signed up again clicked their confirmation link and NOTHING
    // happened — unsubscribed_at stayed set, getConfirmedEmailSubscribers kept
    // excluding them, and the page said "You're subscribed!". Reactivating an
    // unsubscribed row is the entire point of the resubscribe flow, so the
    // write must also run when confirmed_at is set but unsubscribed_at is too.
    if (!row.confirmedAt || row.unsubscribedAt) {
        db.prepare('UPDATE email_subscribers SET confirmed_at = ?, unsubscribed_at = NULL, updated_at = ? WHERE id = ?')
            .run(row.confirmedAt || Date.now(), Date.now(), row.id);
    }
    return getEmailSubscriberById(row.id);
}

// Unsubscribe via token (no auth needed — the token IS the auth). Idempotent.
export function unsubscribeEmailSubscriber(token) {
    const row = getEmailSubscriberByUnsubscribeToken(token);
    if (!row) return null;
    if (!row.unsubscribedAt) {
        db.prepare('UPDATE email_subscribers SET unsubscribed_at = ?, updated_at = ? WHERE id = ?')
            .run(Date.now(), Date.now(), row.id);
    }
    return getEmailSubscriberById(row.id);
}

// Update event preferences. Caller passes a fully-merged prefs object; we
// JSON.stringify and write it as-is. Used by the /api/email/preferences
// endpoint (token-based, no wallet auth needed).
export function setEmailSubscriberPrefs(token, eventPrefs) {
    const row = getEmailSubscriberByUnsubscribeToken(token);
    if (!row) return null;
    db.prepare('UPDATE email_subscribers SET event_prefs = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(eventPrefs || {}), Date.now(), row.id);
    return getEmailSubscriberById(row.id);
}

// All confirmed-and-not-unsubscribed subscribers. The dispatcher then
// filters by event_prefs in JS — keeping the SQL simple and avoiding
// JSON-path SQL gymnastics across SQLite versions.
export function getConfirmedEmailSubscribers() {
    const rows = db.prepare(
        'SELECT * FROM email_subscribers WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL'
    ).all();
    return rows.map(mapSubscriber);
}

// Dispatch idempotency: record (eventKind, eventId, subscriberId) BEFORE the
// SMTP call so a crash or duplicate watcher doesn't double-send. Returns
// `true` if the row was newly inserted (caller should send), `false` if a
// row already existed (already sent, skip).
export function reserveEmailDispatch({ eventKind, eventId, subscriberId }) {
    const r = db.prepare(`INSERT OR IGNORE INTO email_dispatches
        (event_kind, event_id, subscriber_id, dispatched_at, result)
        VALUES (?,?,?,?,?)`).run(
        String(eventKind), String(eventId), subscriberId, Date.now(), 'pending'
    );
    return r.changes > 0;
}

// Update an in-flight dispatch row with the provider's result after the
// SMTP call returns. Idempotent (won't re-update old rows).
export function recordEmailDispatchResult({ eventKind, eventId, subscriberId, providerId, result }) {
    db.prepare(`UPDATE email_dispatches
        SET provider_id = ?, result = ?
        WHERE event_kind = ? AND event_id = ? AND subscriber_id = ?`).run(
        providerId ?? null, result ?? 'sent',
        String(eventKind), String(eventId), subscriberId
    );
}

// ─── Validator alerts (Sprint 6) ─────────────────────────────────────────────
// A follow is a person asking to be mailed about one validator stash. It reuses
// email_subscribers for the address and the global unsubscribe, and
// email_dispatches as the sent log. Reads return the follow's own tokens (the
// route builds links from them) but never the subscriber's.
function mapFollow(row) {
    if (!row) return null;
    return {
        id: row.id, subscriberId: row.subscriber_id, stash: row.stash, email: row.email,
        confirmationToken: row.confirmation_token, unsubscribeToken: row.unsubscribe_token,
        confirmedAt: row.confirmed_at, unsubscribedAt: row.unsubscribed_at,
        subscriberUnsubscribedAt: row.sub_unsubscribed_at ?? null,
        payoutsBehindEras: row.payouts_behind_eras ?? null,
        createdAt: row.created_at, updatedAt: row.updated_at
    };
}
const FOLLOW_SELECT = `SELECT f.*, s.email AS email, s.unsubscribed_at AS sub_unsubscribed_at
    FROM validator_alert_follows f JOIN email_subscribers s ON s.id = f.subscriber_id`;

function getFollowById(id) {
    return mapFollow(db.prepare(`${FOLLOW_SELECT} WHERE f.id = ?`).get(id));
}
export function getValidatorAlertFollowByConfirmationToken(token) {
    if (!token) return null;
    return mapFollow(db.prepare(`${FOLLOW_SELECT} WHERE f.confirmation_token = ?`).get(String(token)));
}
export function getValidatorAlertFollowByUnsubscribeToken(token) {
    if (!token) return null;
    return mapFollow(db.prepare(`${FOLLOW_SELECT} WHERE f.unsubscribe_token = ?`).get(String(token)));
}

// Same 24 hours as the general signup, measured from the last token rotation.
export function isValidatorAlertConfirmationFresh(follow) {
    if (!follow) return false;
    const stamp = Number(follow.updatedAt || follow.createdAt || 0);
    if (!Number.isFinite(stamp) || stamp <= 0) return false;
    return (Date.now() - stamp) <= CONFIRM_TOKEN_TTL_MS;
}

// status: 'pending' (a confirmation mail should go out; the token is fresh),
// 'exists' (already confirmed and live: send nothing), 'cap' (too many live
// follows for this address), 'blocked' (the address left all explorer mail).
// A subscriber row made here has no preferences, so it receives no governance mail.
// payoutsBehindEras (#198): the opt-in threshold, stored with the pending follow (null is off) and effective on confirm.
// A confirmed live follow keeps its setting: to change it a person unsubscribes and subscribes again.
export function addValidatorAlertFollow({ email, stash, subscriberConfirmationToken, subscriberUnsubscribeToken, confirmationToken, unsubscribeToken, maxPerEmail = 5, payoutsBehindEras = null }) {
    const pbe = payoutsBehindEras == null ? null : Number(payoutsBehindEras);
    const lc = String(email || '').trim().toLowerCase();
    let sub = getEmailSubscriberByEmail(lc);
    if (!sub) {
        sub = createEmailSubscriberIfMissing({ email, confirmationToken: subscriberConfirmationToken, unsubscribeToken: subscriberUnsubscribeToken, eventPrefs: {}, source: 'validator-alert' }).subscriber;
    }
    if (sub.unsubscribedAt) return { status: 'blocked', follow: null };
    const now = Date.now();
    // Lazy clean-up: a follow that was never confirmed and whose link has expired is dropped, so it
    // stops counting toward the cap (no background job needed; this runs on every subscribe).
    db.prepare('DELETE FROM validator_alert_follows WHERE confirmed_at IS NULL AND updated_at < ?').run(now - CONFIRM_TOKEN_TTL_MS);
    const existing = db.prepare('SELECT id, confirmed_at, unsubscribed_at FROM validator_alert_follows WHERE subscriber_id = ? AND stash = ?').get(sub.id, stash);
    if (existing && existing.confirmed_at && !existing.unsubscribed_at) return { status: 'exists', follow: getFollowById(existing.id) };
    if (existing) {
        // Pending, or left earlier: a new link, the old one stops working, the 24 hours restart.
        db.prepare('UPDATE validator_alert_follows SET confirmation_token = ?, payouts_behind_eras = ?, updated_at = ? WHERE id = ?').run(confirmationToken, pbe, now, existing.id);
        return { status: 'pending', follow: getFollowById(existing.id) };
    }
    const live = db.prepare('SELECT COUNT(*) AS c FROM validator_alert_follows WHERE subscriber_id = ? AND unsubscribed_at IS NULL').get(sub.id).c;
    if (live >= maxPerEmail) return { status: 'cap', follow: null };
    const r = db.prepare(`INSERT INTO validator_alert_follows
        (subscriber_id, stash, confirmation_token, unsubscribe_token, payouts_behind_eras, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
        .run(sub.id, stash, confirmationToken, unsubscribeToken, pbe, now, now);
    return { status: 'pending', follow: getFollowById(Number(r.lastInsertRowid)) };
}

// Confirm by the follow's token. Reactivates a follow the person left earlier, which takes a
// place again, so the per-address cap is checked then: over it, nothing changes and the row
// comes back with capReached: true.
export function confirmValidatorAlertFollow(token, { maxPerEmail = 5 } = {}) {
    const row = getValidatorAlertFollowByConfirmationToken(token);
    if (!row) return null;
    if (row.unsubscribedAt) {
        const live = db.prepare('SELECT COUNT(*) AS c FROM validator_alert_follows WHERE subscriber_id = ? AND unsubscribed_at IS NULL').get(row.subscriberId).c;
        if (live >= maxPerEmail) return { ...row, capReached: true };
    }
    if (!row.confirmedAt || row.unsubscribedAt) {
        db.prepare('UPDATE validator_alert_follows SET confirmed_at = ?, unsubscribed_at = NULL, updated_at = ? WHERE id = ?')
            .run(row.confirmedAt || Date.now(), Date.now(), row.id);
    }
    return getFollowById(row.id);
}

export function unsubscribeValidatorAlertFollow(token) {
    const row = getValidatorAlertFollowByUnsubscribeToken(token);
    if (!row) return null;
    if (!row.unsubscribedAt) {
        db.prepare('UPDATE validator_alert_follows SET unsubscribed_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), row.id);
    }
    return getFollowById(row.id);
}

// Confirmed, not left, and the address has not left all explorer mail.
// Reserve a validator alert and queue it for sending, in one transaction: the dedupe row in
// email_dispatches and the pending row appear together or not at all, so a crash between the
// two can neither lose the alert nor leave a reserved row nobody will send. Returns false when
// the (kind, stash:occurrence, subscriber) was already reserved (sent, pending or given up).
export function reserveValidatorAlert({ eventKind, eventId, subscriberId, stash, detail, now = Date.now() }) {
    return runTx(() => {
        if (!reserveEmailDispatch({ eventKind, eventId, subscriberId })) return false;
        db.prepare(`INSERT OR IGNORE INTO validator_alert_pending
            (event_kind, event_id, subscriber_id, stash, detail, created_at, attempts, next_attempt_at)
            VALUES (?,?,?,?,?,?,0,?)`).run(String(eventKind), String(eventId), subscriberId, String(stash), JSON.stringify(detail || {}), now, now);
        return true;
    });
}

// Pending alerts whose next attempt is due, with the follow they belong to. `active` is false when
// the follow was unsubscribed (or the address left all explorer mail) since the alert was queued.
export function getDueValidatorAlerts({ now = Date.now(), limit = 500 } = {}) {
    const rows = db.prepare(`SELECT p.*, f.unsubscribe_token AS unsubscribe_token, s.email AS email,
            (f.confirmed_at IS NOT NULL AND f.unsubscribed_at IS NULL AND s.unsubscribed_at IS NULL) AS active
        FROM validator_alert_pending p
        JOIN email_subscribers s ON s.id = p.subscriber_id
        LEFT JOIN validator_alert_follows f ON f.subscriber_id = p.subscriber_id AND f.stash = p.stash
        WHERE p.next_attempt_at <= ?
        ORDER BY CASE p.event_kind WHEN 'validator.slashed' THEN 0 WHEN 'validator.disabled' THEN 1 WHEN 'validator.not-elected' THEN 2 ELSE 3 END,
            p.created_at, p.event_id LIMIT ?`).all(now, limit);
    return rows.map(r => {
        let detail = {};
        try { detail = JSON.parse(r.detail); } catch (_) { detail = {}; }
        return {
            eventKind: r.event_kind, eventId: r.event_id, subscriberId: r.subscriber_id, stash: r.stash, detail,
            createdAt: r.created_at, attempts: r.attempts, nextAttemptAt: r.next_attempt_at, lastResult: r.last_result, email: r.email,
            unsubscribeToken: r.unsubscribe_token, active: !!r.active
        };
    });
}

// Claim a due alert before sending it: compare-and-set of next_attempt_at against the value the
// caller read. True only for the one caller whose update changed the row, so two drains (a lease
// takeover mid-drain) never both send it. A claim that is never settled expires at `until`.
export function claimValidatorAlert({ eventKind, eventId, subscriberId, expectNextAttemptAt, until }) {
    return Number(db.prepare(`UPDATE validator_alert_pending SET next_attempt_at = ?
        WHERE event_kind = ? AND event_id = ? AND subscriber_id = ? AND next_attempt_at = ?`)
        .run(until, String(eventKind), String(eventId), subscriberId, expectNextAttemptAt).changes) === 1;
}

// Is the follow behind a pending alert still confirmed and subscribed (checked just before a send)?
export function isValidatorAlertFollowActive({ subscriberId, stash }) {
    return !!db.prepare(`SELECT 1 FROM validator_alert_follows f JOIN email_subscribers s ON s.id = f.subscriber_id
        WHERE f.subscriber_id = ? AND f.stash = ? AND f.confirmed_at IS NOT NULL AND f.unsubscribed_at IS NULL AND s.unsubscribed_at IS NULL`)
        .get(subscriberId, String(stash));
}

// The provider did not take it (rate-limited, or the send threw): record the attempt count, schedule the next.
export function deferValidatorAlert({ eventKind, eventId, subscriberId, attempts, nextAttemptAt, lastResult }) {
    db.prepare(`UPDATE validator_alert_pending SET attempts = ?, next_attempt_at = ?, last_result = ?
        WHERE event_kind = ? AND event_id = ? AND subscriber_id = ?`).run(attempts, nextAttemptAt, lastResult ?? null, String(eventKind), String(eventId), subscriberId);
}

// Settle a pending alert: the dispatch row gets its final result and the pending row goes, together.
export function settleValidatorAlert({ eventKind, eventId, subscriberId, providerId, result }) {
    runTx(() => {
        recordEmailDispatchResult({ eventKind, eventId, subscriberId, providerId, result });
        db.prepare('DELETE FROM validator_alert_pending WHERE event_kind = ? AND event_id = ? AND subscriber_id = ?')
            .run(String(eventKind), String(eventId), subscriberId);
    });
}

export function getActiveValidatorAlertFollows() {
    return db.prepare(`${FOLLOW_SELECT}
        WHERE f.confirmed_at IS NOT NULL AND f.unsubscribed_at IS NULL AND s.unsubscribed_at IS NULL
        ORDER BY f.id`).all().map(mapFollow);
}

export function countEmailSubscribers() {
    return db.prepare('SELECT COUNT(*) AS c FROM email_subscribers WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL').get().c;
}
