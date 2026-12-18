// #198 Payouts health (spec cto-team/design/payouts-197-199-spec.md section 4). Declarations only: the behaviour
// comes with the implementation commit.

export const UNPAID_SHOW = null;
export const UNPAID_BEHIND = null;
export const EXPIRING_ERAS = null;
export const LAG_PROMPT = null;
export const LAG_SLOW = null;
export const MIN_PAID_ERAS = null;
export const WINDOW_ERAS = null;
export const FRESH_MS = null;
export const MAX_BLOCKS_PER_CYCLE = null;
export const FIRST_RUN_ERAS = null;
export const PRUNE_ERAS = null;
export const HEALTH_KEY = null;
export const PAYOUTS_LABEL = null;
export const PAYOUTS_HELP_LINK = null;
export const PAYOUTS_HEADER_TITLE = null;
export const PAYOUT_FILTER_OPTIONS = null;

const todo = () => { throw new Error('not implemented'); };
export const lagEras = todo;
export const medianUpper = todo;
export const eraOfBlock = todo;
export const blocksPerEraOf = todo;
export const buildHealthRow = todo;
export const isHealthFresh = todo;
export const payoutsHealthMeta = todo;
export const payoutsView = todo;
export const payoutsForAddress = todo;
export const withPayoutHealth = todo;
export const payoutObservation = todo;
export const payoutPageSentence = todo;
export const payoutCellHtml = todo;
export const payoutLineHtml = todo;
export const comparePayouts = todo;
export const payoutFilterTag = todo;
export const runPayoutHealthCycle = async () => todo();
