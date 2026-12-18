# Unpaid rewards index (story #179)

Goal: My Account and Staking Rewards show a staker's unpaid rewards as soon as they open, read from a table the
indexer keeps current, instead of a per-address chain recalculation on request.

## 1. The reward math on mainnet runtime 394

Source: the 394 metadata fixture (`test/fixtures/metadata-mainnet-394.json`) and pallet-staking's
`do_payout_stakers_by_page`, which the explorer already mirrors in `lib/unclaimed-rewards.js`.

Storage read per completed era `e` (all present in the 394 fixture):

| Item | Use |
|---|---|
| `ErasValidatorReward(e)` | the era's validator payout pool; `None` means the era has not ended yet |
| `ErasRewardPoints(e)` | `total` and `individual[v]` |
| `ErasValidatorPrefs(e, v)` | `commission` (Perbill) |
| `ErasStakersOverview(e, v)` + `ErasStakersPaged(e, v, p)` | paged exposure: `total`, `own`, `pageCount`; per page `pageTotal`, `others` |
| `ErasStakersClipped(e, v)` | legacy exposure for an era elected before the paged upgrade (one page, page 0) |
| `ClaimedRewards(e, v)` | pages already paid |
| `Ledger(controller).legacyClaimedRewards` | eras paid in full before the upgrade (frozen, no longer written) |

Constants (394): `HistoryDepth` 84, `MaxExposurePageSize` 256. A payout is allowed for
`currentEra - HistoryDepth <= e <= activeEra - 1`. Pages are `0 .. pageCount - 1`; an overview with
`pageCount` 0 and own stake has one page (page 0). The exposure rule is `lib/era-exposure.js`: overview first,
legacy clipped only for a validator with no overview entry.

Legacy eras: on a paged runtime (one with `ErasStakersOverview`, 392 and later) an era elected before the paged
upgrade has only `ErasStakersClipped` and no overview. The pallet still pays it (#188): runtime 394 is built with
pallet-staking 45.1.0, where `EraInfo::get_page_count` returns 1 for an era with no `ErasStakersOverview` entry and
`get_paged_exposure` returns the clipped exposure for page 0, so `payout_stakers` pays such an era as one page,
page 0; the chain has done so since the upgrade (`ClaimedRewards`, which only the paged runtime writes, holds page
0 for most validators of the last era before it). Such an era is therefore listed like any other, as page 0 read
from `ErasStakersClipped`, by the index and by the on-demand fallback, until it leaves the history depth. It is
paid when `ClaimedRewards(e, v)` holds page 0 (paid by the paged runtime) or the validator ledger's
`legacyClaimedRewards` holds `e` (paid by the old runtime). The index counts these eras in the watermark
(`legacyEras`) and `computeStashUnclaimed` reports them in `legacyEras`. (The #179 review had skipped them on the
belief that the pallet may no longer pay them; that was wrong, and eras skipped that way are read again once, see
section 3.) On 373, a runtime without paged exposure, the legacy stores are the only ones and their eras are
listed the same way.

Per (era, validator, page), in planck, with Perbill arithmetic exactly as the pallet does it:

    perbill(a, b)   = floor(a * 10^9 / b); 10^9 when a > b or b = 0     (Perbill::from_rational, rounds down)
    p * x           = round(x * p / 10^9), ties down                    (Perbill * Balance, NearestPrefDown)

    validatorTotal  = perbill(points[v], totalPoints) * eraReward
    commissionTotal = commission[v] * validatorTotal
    leftover        = validatorTotal - commissionTotal
    own(page)       = paged: own on page 0, 0 on other pages; legacy: own
    pageStake(page) = paged: pageTotal + own(page); legacy: total + own (saturates to the whole commission)

For a legacy era `total`, `own` and the nominators are those of `ErasStakersClipped(e, v)` (the pallet's
`PagedExposure::from_clipped`: page total and total are the clipped total, own stake on page 0, the clipped
others as page 0), and the commission comes from `ErasValidatorPrefs(e, v)` as for a paged era.

    validator share = perbill(own(page), total) * leftover + perbill(pageStake(page), total) * commissionTotal
    nominator share = perbill(value, total) * leftover            for each nominator listed on that page

A validator with zero points is owed nothing (the pallet marks the page claimed and pays nothing). A page is
unpaid when `ClaimedRewards(e, v)` does not list it and the validator's ledger does not list `e` in
`legacyClaimedRewards`. A share of 0 planck is not a row (the pallet pays nothing for it).

Today's on-demand code (`computeStashUnclaimed` / `stashEraPayouts`) uses the same storage and the same claimed
rule but plain floor division and a page-proportional split of the validator's own share. Both paths now call one
per-page function (`pagePayouts` in `lib/unpaid-index.js`), so the index and the on-demand fallback give the same
numbers, and those numbers are the pallet's. Two old expectations change accordingly (Perbill rounding, and a
validator's own stake paid on page 0 only); the test commit says so.

## 2. Schema (additive, created at boot by `initDb` like every other table)

    unpaid_rewards(address, era, validator, page, amount_planck TEXT, role, PRIMARY KEY (address, era, validator, page))
    index idx_unpaid_rewards_evp (era, validator, page)      payout evidence and era drop
    unpaid_rewards_eras(era PRIMARY KEY, indexed_at, row_count, validators, at_block)   one row per indexed era
    kv 'unpaid_index:watermark' = { indexedEra, targetEra, windowStart, appliedBlock, backfillComplete, everComplete,
                                    legacyEras, legacyRelisted, updatedAt }

`indexedEra` is the last era such that every era from the window start up to it is indexed. `appliedBlock` is
the last block whose payout events were applied. `amount_planck` is a decimal string (u128).

## 3. Indexer (the existing single writer, under the indexer lease)

One cycle (`runUnpaidIndexCycle`), on its own interval:

1. Read `activeEra`, `currentEra`, `HistoryDepth`. Window = `currentEra - HistoryDepth .. activeEra - 1`.
2. Drop rows and era markers below the window start (eras that left the history depth).
3. Apply payout evidence from the chain index's stored events: every `staking.PayoutStarted { eraIndex,
   validatorStash, page }` in `(appliedBlock, bound]` deletes exactly the rows of that (era, validator, page).
   `bound` is the chain index's hole-free mark (the same one the freshness field reports), capped per cycle.
   No chain read. On the first cycle the watermark starts at `bound` (the eras are then read from state that
   already includes those payouts).
4. Index eras of the window that have no marker, oldest first, a few per cycle: read the exposure (three
   `entries` scans), reward, points, prefs and `ClaimedRewards` (`entries` scans), the ledger only for a legacy
   validator (cached), compute rows, then delete and insert the era's rows and write its marker in one
   transaction. An era whose reward is not set yet, or whose exposure read is empty, is retried next cycle. An
   era with only legacy exposure is listed as page 0 (section 1) and counted in `legacyEras`.
5. Write the watermark.

Before #188 an era with only legacy exposure got its marker and no rows. The first cycle after #188 (a watermark
without `legacyRelisted`) clears the markers of the eras its `legacyEras` lists that are still in the window
(`unmarkUnpaidEras`), so step 4 reads them again as page 0, and writes `legacyRelisted: true`, so this happens
once.

A cycle that hangs is abandoned at its bound (`UNPAID_INDEX_CYCLE_TIMEOUT_MS`) and the next one resumes from the
watermark. Each cycle carries a generation; the abandoned one is no longer current, so when its chain reads come
back it writes no era rows and no watermark.

So a live cycle reads two values from the chain when nothing ended, and one era's storage when an era ended.
Restart-safe: every era write and every evidence step is one transaction keyed by the primary key, so a
restart resumes from the markers and `appliedBlock` without double rows; replaying evidence only deletes.
A chain reorganisation repaired at height `h` sets `appliedBlock` to `min(appliedBlock, h - 1)` (so the canonical
events are applied) and always clears the markers of the eras the discarded block paid, whatever the height: a
reorg over several heights is repaired one height at a time in ascending order, and once the first repair has
rewound the watermark the next heights are above it although their fork payouts were applied. Those eras are
read again next cycle (a row a fork removed comes back), and the watermark is marked not complete meanwhile, so
the list is served as "May be behind". The repair rewinds once more after the canonical block's rescan: an index
cycle that ran while the rescan was awaited may have applied blocks up to its bound while the height held no
events, and would otherwise pass over the canonical block's payouts.

## 4. API

`/api/staking-rewards/:address` and `/api/wallet/:address` read the address's rows from `unpaid_rewards`
(primary-key range), summed per (era, validator) in planck and converted once, so `unclaimed` /
`unpaidEntries` keep their shape. New fields: `unclaimedIndexedEra` and `unclaimedIndex` (watermark, with
`legacyEras`: how many eras of the window are listed from legacy (clipped) exposure as page 0; a count, as
before #188). The list
is fresh when every era of the window is indexed and the last cycle is recent; otherwise
`unclaimedFresh: false` with reason `indexing` (first backfill, reported as computing) or `behind`, and
`rewards.unpaid` is pending. The responses' chain mark is lowered to `appliedBlock`, so a page waiting for its
payout block waits for the index, not only for the chain index.

Fallback decision: the on-demand recompute stays, only until the index has completed its first backfill, and
only for the window's eras the index has not reached (eras it has indexed are served from the table). It keeps
#177's bounds: one run per address across workers, 90 s deadline, backoff. After the first complete backfill
it is never started; a lagging index is reported as "May be behind" instead of recalculated on request.
Removing it outright would show nothing for the first minutes after deploy.

#192: the chain pays a reward only while the validator's stash is bonded (`Staking.Bonded`); for a validator that
stopped staking, `payout_stakers` fails with `NotStash` and only the fee is charged. Both routes read `Staking.Bonded`
for the listed validators on request (kept for a minute; each read is bounded at 3 s, and a read that fails or takes
longer is not kept and hides nothing, so a stalled RPC does not hold the page). An entry of a
validator with no entry is not claimable: it leaves `unclaimed` / `unpaidEntries` and every figure and comes back
apart, as `unclaimable` on `/api/staking-rewards` and `rewards.unclaimable` on `/api/wallet` (reason
`validator-not-bonded`), counted in `unclaimableCount` and `unclaimableTotal`. The index itself is unchanged: a
validator that bonds again within the history depth is payable again at the next read.

## 5. UI

The Unpaid Rewards tile, the Pay Out count and the Staking Rewards summary read these figures with the existing
freshness marks (Updating, May be behind). A list that is not known yet (not fresh and empty) shows the mark's
word in the figure, never 0.0000 PDEX. Rewards that are not claimable (#192) are in no figure: the Unpaid Rewards
tile and card show one line, "N rewards can't be paid because their validator stopped staking", linked to the
claiming rewards help.

## 6. Pay out

The payout modal still reads `ClaimedRewards` fresh before signing; what it signs is unchanged. After the
payout's block, its `PayoutStarted` events remove the paid pages in the next cycle that passes that block.
Since #192 it also reads `Staking.Bonded` for the part's validators when it plans a part and again just before signing:
an entry whose validator stopped staking is left out and counted in the review, and when none is left the wallet is
not asked. When everything left after a paid part is of that kind, the sequence ends by saying how many cannot be
paid, not "Every listed reward is paid out." (the modal itself still closes after a paid part). A modal opened when
the server lists only such rewards shows the tile's line instead of "try again in a minute". A payout refused with
`NotStash` says the validator stopped staking.

## 7. When an unpaid era ended (#196)

An unpaid row has no payout block, so the Staking Rewards table dates it by when its era ended. The indexer keeps
`era_ends(era PRIMARY KEY, block, timestamp)`, one row per era from its `staking.EraPaid`:

- forward: `db.insertEvents` records every `staking.EraPaid` it stores (new blocks, gap fills, reorg rescans; the
  latest write wins, so a canonical rescan replaces a fork's row);
- backfill: `db.backfillEraEnds`, ticked by the indexer (`syncEraEnds`, `ERA_ENDS_CHUNK` 2,000 blocks every
  `ERA_ENDS_INTERVAL_MS` 2 s), walks the stored events newest first by block range on `idx_events_block`, so it
  never scans the events table by section and method. It waits for the unpaid index's `windowStart` and stops once
  `era_ends` holds every era from `windowStart` up to the newest it holds, or at its floor: the oldest stored event,
  or `ERA_ENDS_SPAN_BLOCKS` (88 eras of 14,400 blocks) below the newest stored block when it began. It writes with
  `INSERT OR IGNORE`, so it never overwrites the forward path. Its state is `sync:era_ends_backfill`.

`/api/staking-rewards/:address` adds `eraEnd` (ms or null) to every unpaid row with one `db.getEraEnds` read for
the set of eras; `timestamp` stays null, so the tax CSV (kept by `timestamp`) holds no unpaid row.
