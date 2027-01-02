# Design standards

Rules for every screen of the Polkadex explorer, taken from our design reviews.

**New from 2026-12-24** marks a rule that some older pages do not meet yet. New work follows it, and a page you touch is brought up to it.

## 1. How to use this

- Read it before you change anything a person sees. Go through section 6 before review.
- [UX-RULES.md](UX-RULES.md) holds the rules shared by every Polkadex product. Read it too. Where the two differ, this file wins.
- `npm run check:ux` stops clear breaks in new lines, and CI runs it. A fair exception gives its reason: `/* ux-ok: <reason> */`.
- [BRAND.md](../BRAND.md) holds colours, type, radii and voice. This file says how to build with them and repeats no values.
- [AGENTS.md](../AGENTS.md) sets the risk level (MONEY, NORMAL, LIGHT), which decides tests and review. These rules apply at every level.
- The reviewer checks the change against this file. A broken rule is a finding. If a rule does not fit, say so in the PR.

## 2. Principles

1. One way to do one thing: one shared part per need, one main action per view.
2. Say what will happen before it happens.
3. No dead ends: every state says what to do next.
4. Every page works at 320 px.
5. Colour has one meaning and is never the only signal.

## 3. Rules

Classes are in `styles.css`. Builders are in `lib/ui-parts.js` unless another file is named.

### Page header

- Start the page with `pageHeadHtml`: one `h1`, one line of meta, actions at the right.
- Never put the header inside a card.
- A page of one item starts with a link back above its title, in every state: `pageBackHtml` (`lib/close-control.js`). It replaces the X, and the item pager uses it instead of its own link back. **New from 2027-01-01**, so far on the transaction page and the account page.

### Layout and spacing

- Use the 4 px grid: 24 px between blocks, 32 px page padding, both 16 px at 640 px and below.
- Page cards use `--radius-md`, parts inside a card `--radius-sm`.
- On phones a card inside a card adds no side padding.
- Group with `.ui-section`. Optional detail goes in `.ui-disclosure`, closed by default.

### Tiles and numbers

- Tiles, list or card: amounts of one kind that can be read in any order are tiles; mixed facts about one item, read in order, are a list; a card is the box around one subject. **New from 2027-01-01.** The transaction page is a list. The account page has its four balances as tiles and the rest as lists.
- Use `.ui-tiles` with `data-tiles` equal to the tile count (2, 3, 4, 5, 6 or 8, never 7).
- Format PDEX in tiles with `tileAmount`; the exact figure goes in `title`.
- A figure never wraps, overflows or shows a sign the data does not have. Balance tiles (`lib/balance-tile-view.js`, on the account page and My Account) say what each figure is in a visible sentence, switch to all decimals, and wrap a figure after a comma instead of cutting it. Their icon colours are an exception in BRAND.md.
- One number format per page: `formatPlanck` in `lib/call-args-format.js`. **New from 2026-12-24.**

### Tables and lists

- Build every list with `makeTable` (`script.js`; helpers in `lib/table-parts.js`): stacked rows and a sort select on phones, a count line, paging.
- The facts of one item are a summary list: `table.ui-kv.tx-kv` with a `th scope="row"` per row, an exact figure, a short note under it, a whole address with its copy button and a name above it. Model first, markup second: `lib/tx-page-model.js`, `lib/tx-page-view.js`. The account page follows the same pattern: `lib/account-page-model.js`, `lib/account-page-view.js`. **New from 2027-01-01.**
- An amount of another asset carries its number, "5 USDT (asset 7)": whoever makes an asset chooses its symbol, so the symbol alone can read as PDEX. So far on the transaction page and the account page.
- Page by 50 (some older lists use 25). Leave out a column that is empty in every row.
- Do not repeat a chip on every row. Say it once above the list, or mark only the exceptions. **New from 2026-12-24.**
- Show times with `timeAgo` and counts with `plural` (`lib/relative-time.js`).

### Item pager

**New from 2026-12-24.** For every list that opens items. Exceptions: Search, Calendar and My stashes, where a wrong neighbour would mislead or act on the wrong account.

- An item opened from a list shows Previous and Next, so people can go through every item without going back.
- Next is the row below, Previous the row above, as the person left the list: same filters, sort and order, across its pages. A refresh does not change them.
- Show the position ("12 of 500"). At the ends, load older rows if the list can; otherwise disable the button and say why.
- The link back returns to the same place in the list. One browser Back does the same.
- Opened by a direct link, use the natural neighbours where one exists (block number, referendum number). Otherwise show none, never neighbours from an old list.
- Ask before a move drops typed text. No moves while a transaction is being signed. A panel that marks no button busy says so with `holdReviewed` (`lib/close-control.js`).
- A late answer for one item never draws over another.
- Lists that belong to one address or to the reader (the watchlist) stay in memory (`memory: true` in `LISTS`): never in storage or in the URL.
- Use the shared item pager, not your own: add the list to `LISTS` in `lib/item-pager.js` and call `itemPager.mount` after each redraw of the item's page. A list without a table gives its rows as drawn (`drawnRows`). A list of one account carries its address in its state, and one tied to the wallet is forgotten when the wallet changes (`itemPager.forget`). A busy button that only reads carries `data-busy-read`.
- A list read from the chain page by page keeps its pages in `lib/chain-pages.js`: its own button and Next read there. Give it a noun with `fromChain` in `LISTS`, and mark the link to the list in the head of the item (`data-all-link`): the link back takes its place. After a call was sent from one of these pages, a return reads the list afresh.
- An item that opens in a dialog: `itemPager.openDialog`. The steps are the first row, without the link back; a move replaces the address and closing returns to the list.

### Dialogs and signing

- Close with `lib/close-control.js`: Escape works, focus returns to the opener, unsent text is never dropped silently.
- Ask with `lib/confirm-dialog.js`, never the browser's `confirm()`. **New from 2026-12-24.**
- Before signing, show what will happen, the fee (`lib/fee-preflight.js`), the risk and the waiting time. **Risk and waiting time: new from 2026-12-24.**
- A click answers at once: a busy button, then `Checking…` and `Open your wallet…` (`lib/sign-wait.js`). Every wait has a time limit.
- One signing attempt per dialog: wire a sign button with `holdingDialog`, or `reviewAttempt` when the call has its own review (`lib/close-control.js`). Closing before the wallet has the request stops the attempt.
- Declining in the wallet is not an error. Show the neutral "Cancelled" from `lib/tx-status.js`, never red. **New from 2026-12-24.**

### Buttons

- One `.validate-primary` per view. The rest are `.ui-action` (one per card) or `.validate-secondary`.
- The main button is visible without scrolling on a phone and a small laptop. **New from 2026-12-24.**
- Buttons inherit Inter: every button class sets `font: inherit`. **New from 2026-12-24.**

### Status

- Use `chipHtml` (icon, word, role) and change it with `setChip`.
- Use `panelHtml` or `linePanelHtml` for a message in the page.
- Ended or closed is neutral. Red is for failure only.

### Loading, empty and error states

- Use `stateHtml` for loading, waiting and failed, and `.ui-empty` for one sentence when there is nothing.
- A page that cannot load uses `loadFailedHtml`: amber, with Try again.
- A rate limit is a status line with the wait, not a red alert.
- A problem the page detects gets a one tap fix as the main action. **New from 2026-12-24.**
- Every empty, failed or finished state names the next step. **New from 2026-12-24.**

### Forms

- Use `.ui-form`, `.ui-field` with a `label[for]`, `.ui-input` and `.ui-check`.
- Set messages with `setHint` and its states, never a colour from script.
- One message per limit. **New from 2026-12-24.**
- Tabs use `tabsHtml`. Keep the tab in the address and typed values across a switch (`lib/wallet-tabs.js`).
- A view switch shows how to go back. **New from 2026-12-24.**

### Copy

- Follow the voice in BRAND.md. Sentence case, one line, no em or en dashes (some older text still has them).
- Use `plural`, never "1 days" or "day(s)".
- Without a wallet, say what the page is for first, then offer to connect (`connectNoteHtml` in `lib/wallet-aware.js`). **New from 2026-12-24.**

### Phones and tablets

- The phone layout starts at 640 px. Check the band up to 1199 px as well.
- No sideways scroll at 320 px. Long hashes and types wrap.
- Touch targets are 44 by 44 px. **New from 2026-12-24.**
- Actions go full width on phones.

### Accessibility

- No text under 12 px. Small text has a contrast of 4.5 or more.
- Draw icons with `icon()`. An icon button has an `aria-label`.
- Busy controls set `aria-busy`. Messages use `role="status"` or `role="alert"`.
- CI checks every screen of the browser fixture with axe (`e2e/a11y.spec.js`). Known problems are counted in `e2e/a11y-known.json`; one more fails. After a fix, lower the number.
- Focus is always visible and survives a redraw (`saveFocus`, `restoreFocus` in `lib/table-parts.js`).

### Colour

- The colour roles are in [BRAND.md](../BRAND.md). Use tokens, never a new hue.
- Pink is for the one main action, active navigation, focus rings and the brand mark. Not for figures, tags, sorted headings or lines.
- Pink is not for sliders, checkboxes or radios. Use `.ui-check`. **New from 2026-12-24.**
- No inline styles. State is a class or `data-state`. **New from 2026-12-24.**

## 4. Patterns to reuse

| Need | Use | File |
|---|---|---|
| Page title and actions | `pageHeadHtml` | `lib/ui-parts.js` |
| Summary figures | `.ui-tiles`, `tileAmount` | `lib/ui-parts.js` |
| Any list | `makeTable` | `script.js`, helpers in `lib/table-parts.js` |
| Previous and Next | `createItemPager`, `pagerHtml` | `lib/item-pager-view.js`, `lib/ui-parts.js` |
| Time ago, plurals | `timeAgo`, `plural` | `lib/relative-time.js` |
| Status | `chipHtml` | `lib/ui-parts.js` |
| Loading, empty, failed | `stateHtml`, `loadFailedHtml` | `lib/ui-parts.js` |
| Tabs | `tabsHtml` | `lib/ui-parts.js` |
| Copy an address | `copyBtnHtml` | `lib/ui-parts.js` |
| Close | `closeControlHtml` | `lib/close-control.js` |
| Link back above the title | `pageBackHtml` | `lib/close-control.js` |
| Confirm | `createConfirmDialog` | `lib/confirm-dialog.js` |
| Wallet wait | `createSignWait` | `lib/sign-wait.js` |
| Transaction progress | `showTxStatus` | `lib/tx-status-card.js` |
| Help beside a label | `helpPopoverHtml` | `lib/help-popover.js` |
| Page before data arrives | `showPendingPage` | `lib/route-pending.js` |
| Long page: Back to top with a progress ring, one for the app, above cards and notices | `createBackToTop` | `lib/scroll-aids.js` |
| Menu longer than its space: keep the active entry in view, "N more" at the hidden edge, no folding, nothing stored | `createMenuAid` | `lib/scroll-aids.js` |

## 5. Do not

- Offer several ways to do one thing.
- Put a second pink button in a view, or use pink as decoration.
- Show a declined signature, a closed item or a slow read in red.
- Hide the main action below the fold.
- Leave a screen that only says something went wrong.
- Show one limit in two messages or two number formats.
- Let a click show nothing.

## 6. Checklist before review

- [ ] Risk level and a one line reason are in the PR.
- [ ] Checked against section 9 of [UX-RULES.md](UX-RULES.md), and `npm run check:ux` passes.
- [ ] Looked at 1280, 768, 375 and 320 px in a real browser.
- [ ] Tried long names, big numbers, and the empty, loading, error and no wallet states.
- [ ] One `h1`; one pink action, visible without scrolling.
- [ ] No sideways scroll; targets 44 px; text 12 px or more.
- [ ] Shared parts only; no inline styles; no new colours.
- [ ] Every state says what to do next.
- [ ] Signing shows fee, risk and waiting time; declining is not red.
- [ ] Lists: 50 per page, no repeated chip, item pager supported.
- [ ] Keyboard works; focus is visible and returns after a dialog.
- [ ] Copy: sentence case, plurals right, no em or en dashes.
