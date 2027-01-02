import { STAKE_COPY } from './stake-plan.js';
import { COUNCIL_SPEND_CAP_TEXT } from './treasury-spend.js';
// The help centre's content, as data.
//
// Audit F-069: script.js is a god-file — 15,254 lines and 350 top-level
// functions at the time of writing, up from 13,701 at round 1. The audit's own
// fix direction is "record the debt, do not split these files in this audit,
// extract pure helpers behind tests first", and that is the right call for the
// BEHAVIOUR: the 185 module-level mutable variables are what actually couple
// the page modules together, and threading that state through parameters is
// the expensive, regression-prone part. Doing it in the same pass as a dozen
// behavioural fixes would make every one of them harder to review and revert.
//
// This is the exception, and the reason it is worth doing alone: it is DATA,
// not logic. A flat array of {slug, title, category, keywords, body} with no
// function calls and no reference to any module state — so the move is
// mechanical, verifiable by diffing the array, and cannot change behaviour.
// It is ~4% of the file for approximately zero risk.
//
// It also buys something the array could not have while it was buried in a
// bundle with no export surface: tests. Every `slug` is a live URL at
// /help/<slug>, so a duplicate silently shadows an article and a typo'd
// `category` drops one out of the grid entirely — neither is visible by
// reading the file, and both are now assertions.
//
// Content is adapted from the PDF user guide, chunked into self-contained
// articles. Shipping it in the bundle rather than fetching it is deliberate:
// help must work when the backend is the thing that is broken.

export const HELP_CATEGORIES = [
    { id: 'start',     label: 'Getting started' },
    { id: 'browse',    label: 'Browsing the chain' },
    { id: 'wallet',    label: 'Wallet & sending' },
    { id: 'staking',   label: 'Staking' },
    { id: 'gov',       label: 'Governance' },
    { id: 'tools',     label: 'Tools & extras' },
    { id: 'reference', label: 'Reference' },
];

// Each topic: { slug, title, category, keywords, body }. Body is HTML.
// Keywords are matched in the search (plus title + body fall-back). Keep
// articles short — under ~250 words — so they read on a single screen.
export const HELP_TOPICS = [
    {
        slug: 'quick-start',
        title: 'Quick start',
        category: 'start',
        keywords: 'getting started first time onboarding walkthrough new user',
        body: `
            <p class="lead">Fifteen minutes from zero to a connected wallet, a first transfer, and (optionally) your first nomination.</p>
            <ol class="help-steps">
                <li><b>Open the explorer</b> at <code>explorer.polkadex.ee</code>. Browse without logging in. No wallet needed for read-only use.</li>
                <li><b>Install a wallet extension.</b> Polkadot.js, Talisman, SubWallet, or PolkaGate on desktop. On mobile, use Nova Wallet or SubWallet's in-app browser.</li>
                <li><b>Create or import an account</b> inside the wallet. Write down the seed phrase on paper. Never paste it into the explorer. For a step-by-step walkthrough, see the <a href="https://polkadex.ee/wallet" target="_blank" rel="noopener">Polkadex wallet guide</a>.</li>
                <li><b>Connect</b> by clicking <i>My Account</i>; the explorer detects your extension and lists each account.</li>
                <li><b>Send a small test transfer</b> from the Wallet Dashboard's <i>Send PDEX</i> button. Verify the recipient first.</li>
                <li><b>Optional: stake</b>: press <i>Stake</i> on My Account, type the amount, and sign. It starts earning from the next era.</li>
                <li><b>Optional: star what matters.</b> Click the star icon next to any address, validator, or proposal to bookmark it locally.</li>
            </ol>
            <p>Once you're moving, treat the rest of the help center as a reference. Skim what you need.</p>
        `
    },
    {
        slug: 'installing-a-wallet',
        title: 'Installing a wallet',
        category: 'start',
        keywords: 'wallet extension polkadot.js talisman subwallet polkagate nova mobile install setup',
        body: `
            <p>To do anything that signs a transaction (send PDEX, stake, vote), you need a Substrate wallet. The explorer never sees your private key. It asks your wallet to sign on your behalf.</p>
            <p>New to Polkadex? The <a href="https://polkadex.ee/wallet" target="_blank" rel="noopener">official wallet guide</a> walks you through creating a wallet step by step, then come back here to connect it.</p>
            <h3>Desktop</h3>
            <ul>
                <li><b>Polkadot.js.</b> The official reference extension. Simple and reliable.</li>
                <li><b>Talisman.</b> Feature-rich UI, supports multiple chains.</li>
                <li><b>SubWallet.</b> Broad chain support, mobile companion app.</li>
                <li><b>PolkaGate.</b> Focus on staking and governance UX.</li>
            </ul>
            <h3>Mobile</h3>
            <p>Install <b>Nova Wallet</b> or the <b>SubWallet</b> mobile app, then open the explorer inside the wallet's built-in browser. The explorer detects mobile-wallet WebViews and behaves accordingly.</p>
            <div class="help-callout">
                <b>About seed phrases.</b> Anyone with your seed phrase has your funds. Write it on paper. Don't take a screenshot, don't paste it anywhere online, don't store it in a cloud note.
            </div>
        `
    },
    {
        slug: 'set-up-a-wallet',
        title: 'Set up a wallet',
        category: 'start',
        keywords: 'set up wallet install extension create account allow authorise phone nova subwallet format 88 no wallet found',
        body: `
            <p>You need a wallet to send, stake or vote. The wallet keeps your keys. Polkadex Explorer never sees them and only asks your wallet to approve each transaction.</p>
            <h3>On a computer</h3>
            <ol>
                <li>Install one wallet extension from its own site: <a href="https://polkadot.js.org/extension/" target="_blank" rel="noopener">Polkadot.js</a>, <a href="https://talisman.xyz/download" target="_blank" rel="noopener">Talisman</a> or <a href="https://subwallet.app" target="_blank" rel="noopener">SubWallet</a>. Do not use any other download site.</li>
                <li>Create an account in the wallet, or import one. Write the seed phrase on paper.</li>
                <li>Come back to the <b>Connect wallet</b> page. It looks for your new wallet by itself when you return to the tab; you can also open <b>No wallet? Get one</b> and press <b>Check again</b>. If it still finds nothing, press <b>Reload page</b>. Some browsers load a new extension only after a reload.</li>
            </ol>
            <h3>On a phone</h3>
            <p>Phone browsers cannot use wallet extensions. Install <b>Nova Wallet</b> or <b>SubWallet</b> from your app store. Then either choose <b>Wallet app</b> on the Connect wallet page to connect without leaving your browser, or open the wallet, go to its built-in browser and open <code>explorer.polkadex.ee</code> (<b>Open in your wallet app</b>).</p>
            <h3>Allow Polkadex Explorer</h3>
            <p>When you click your wallet on the Connect wallet page, your wallet asks whether Polkadex Explorer may see your accounts. Choose <b>Allow</b>. If you chose no, the page says "did not allow this site": open the wallet's settings for connected sites, allow it again, then press <b>Try again</b>.</p>
            <h3>The Polkadex address format</h3>
            <p>Polkadex addresses use format 88 and start with "e". The same account works on every network; only the way its address looks changes. The explorer shows yours in the Polkadex format.</p>
            <div class="help-callout">
                <b>Seed phrase.</b> Anyone with your seed phrase has your funds. Never type it into a web page, including this one.
            </div>
            <p>Next: <a href="/help/connecting-wallet">Connecting your wallet</a>.</p>
        `
    },
    {
        slug: 'connecting-wallet',
        title: 'Connecting your wallet',
        category: 'start',
        keywords: 'connect wallet sign in extension permission account selection my account',
        body: `
            <p>Click <b>My Account</b> in the sidebar. The <b>Connect wallet</b> page says <i>Choose how to connect.</i> and shows one row for each wallet extension in your browser (Polkadot.js, Talisman, SubWallet and others), plus <b>Phone wallet</b> to scan a code with Nova Wallet or SubWallet (this uses WalletConnect). No wallet is asked anything until you click its row.</p>
            <p>Click your wallet. Only that wallet is asked, and the first time it pops up asking for permission to share your accounts: if nothing happens, look for that popup. Then click the account you want to use: the explorer remembers your choice and opens your <b>Wallet Dashboard</b>. Next time you are connected straight away, and only the wallet you used last is ever asked without a click.</p>
            <p>If the wallet says no, or shares no account, one line under its row says so, with <b>Try again</b>. No wallet yet? Choose <b>No wallet? Get one</b>.</p>
            <h3>What you can do once connected</h3>
            <p>See your balance, send PDEX, bond more, nominate validators, pay out rewards and unbond. Polkadex Explorer never moves funds on its own. Every transaction needs your approval in your wallet.</p>
            <h3>Multiple accounts</h3>
            <p>Use <b>Switch wallet</b> to choose another account in the same wallet, or <b>Use a different wallet</b> under the list to pick another wallet.</p>
            <h3>View any address</h3>
            <p>On the connect page, open <b>More options</b>, then <b>View any address</b>, paste a Polkadex address, and click View. It is read only: you can look, but not sign. The dashboard renders with all action buttons hidden, which is useful for inspecting other wallets.</p>
        `
    },
    {
        slug: 'home-dashboard',
        title: 'Home dashboard',
        category: 'browse',
        keywords: 'home dashboard landing network info stats issuance market cap',
        body: `
            <p>The home page is the whole explorer in one screen. From top to bottom:</p>
            <ul>
                <li><b>Stats strip.</b> Market Cap, Total Issuance, In Stake, AVG APY.</li>
                <li><b>Network Information.</b> Current era, validators ratio, nominators ratio, max active stake.</li>
                <li><b>Recent Blocks.</b> Live feed of the latest blocks finalized on chain.</li>
                <li><b>Recent Transactions.</b> Live feed of recent signed financial transactions.</li>
                <li><b>Lower Network Information grid.</b> Average validator commission, min stake, total bonding/unbonding, last era rewards total.</li>
            </ul>
            <p>Click any block or transaction to drill into its detail page. Use the "View all" links to jump to the dedicated <i>Blocks</i> or <i>Transactions</i> pages.</p>
        `
    },
    {
        slug: 'blocks',
        title: 'Blocks page',
        category: 'browse',
        keywords: 'blocks history list extrinsic author parent hash',
        body: `
            <p>The Blocks page lists every block our indexer has crawled, newest first. Each row shows block number, age, extrinsic count, hash, and parent hash.</p>
            <p>Use the global search box at the top to filter across all columns, or click a column header to sort. Click any row to open the block detail page, which lists every extrinsic and event in that block.</p>
            <p>Pagination shows 50 rows per page by default; "Show more" extends to 200 rows; numbered pagination handles anything beyond.</p>
        `
    },
    {
        slug: 'transactions',
        title: 'Transactions page',
        category: 'browse',
        keywords: 'transactions transfers signed extrinsic fee status',
        body: `
            <p>The Transactions page is a feed of signed financial transactions (transfers and other balance-affecting calls). Columns: hash, signer, recipient, amount, fee, age, status.</p>
            <p><b>Load older</b> under the list adds earlier transfers, read from the chain a few thousand blocks at a time. Your filters, sort and page stay as they are.</p>
            <h3>Transaction detail recovery</h3>
            <p>If you open a <code>/tx/&lt;block&gt;/&lt;hash&gt;</code> URL and the transaction isn't there (chain reorg, hand-edited URL, or an event ID misrouted as a tx hash), the explorer shows a recovery card with a context-aware action button: <i>View block</i> for event IDs, <i>Find its block</i> for stale hashes, <i>Search for it</i> for everything else.</p>
        `
    },
    {
        slug: 'events',
        title: 'Events page',
        category: 'browse',
        keywords: 'events log section method pallet runtime emit',
        body: `
            <p>The Events page shows the raw event log of the chain, excluding transactions (which have their own page). Events are emitted by runtime modules when something happens: <i>balances.Transfer</i> when PDEX moves, <i>staking.Reward</i> when an era pays out, <i>democracy.Proposed</i> when a referendum is filed.</p>
            <p>Use the Section and Method dropdowns to narrow to a specific runtime module or event type. Pagination matches the blocks/transactions pattern.</p>
        `
    },
    {
        slug: 'validators',
        title: 'Validators page',
        category: 'browse',
        keywords: 'validators list active stake commission risk apy scorecard slashes',
        body: `
            <p>The Validators page lists every validator currently authoring blocks. Columns: address, identity, total stake (own + nominated), commission and Est. APY.</p>
            <h3>What to look for</h3>
            <ul>
                <li><b>HIGH RISK badge.</b> Commission &gt; 50%. The validator keeps a majority of rewards. Avoid.</li>
                <li><b>Est. APY</b>: what a nominator of this validator earned per PDEX staked, after commission, over the last 28 eras (fewer for a newer validator), as a yearly rate. Each active validator earns about the same per era whatever its stake, so a validator with a large stake pays each nominator less. A validator with fewer than 7 eras of history shows no estimate yet. Past rewards, not a guarantee.</li>
                <li><b>Total stake.</b> Too low risks dropping out of the active set; very high may dilute your share.</li>
            </ul>
            <p>Click a row to open the <b>Validator Detail</b> page, which adds a scorecard with estimated APY, commission band, active-era rate, slash count, and current stake. Star the validator (top-right) to add to your <b>Watchlist</b>.</p>
        `
    },
    {
        slug: 'holders',
        title: 'Top PDEX holders',
        category: 'browse',
        keywords: 'holders top rich list balance share supply',
        body: `
            <p>The Holders page ranks addresses by total balance, with each holder's percentage of the total supply. Useful for tracking treasury, exchange, and large institutional accounts.</p>
            <p>Identity is shown when set on chain; otherwise you see the short SS58 address. Click any row to open the address's full account details page.</p>
        `
    },
    {
        slug: 'accounts',
        title: 'Account details',
        category: 'browse',
        keywords: 'account address balance identity transactions events label watchlist',
        body: `
            <p>Click any address anywhere in the explorer to land on its account page at <code>/account/&lt;address&gt;</code>. You see:</p>
            <ul>
                <li><b>Name and address.</b> The name is chosen by the owner and not checked. Compare the whole address.</li>
                <li><b>Balance.</b> Total, transferable, locked, and reserved or held. <b>Show exact figures</b> gives all decimals. <b>Where the rest is</b> lists every lock and deposit.</li>
                <li><b>Transfers tab.</b> Every transfer the address sent or received.</li>
                <li><b>Events tab.</b> Every event the address appeared in (staking rewards, governance votes, etc.).</li>
                <li><b>More about this account.</b> Free balance, rank by balance, and the labels people gave the account.</li>
                <li><b>Watchlist star.</b> Toggles the address into your local watchlist.</li>
            </ul>
            <p>For your <i>own</i> wallet (richer dashboard with action buttons), use <i>My Account</i> from the sidebar. That lands you on <code>/wallet/&lt;address&gt;</code> instead.</p>
        `
    },
    {
        slug: 'search',
        title: 'Search',
        category: 'browse',
        keywords: 'search find lookup block hash address validator identity',
        body: `
            <p>Search takes a block number, a block hash, a transaction hash or an account address. An address opens its account page.</p>
            <p>Recent blocks, transactions and events are searched first. If nothing matches, the network is asked at once: a block number or block hash opens the block, and a transaction opens by its hash: always in the newest 200 blocks, and an older one where the explorer has added it to the search. If it is not found, open it from its block or from the sender's account page.</p>
        `
    },
    {
        slug: 'sending-pdex',
        title: 'Sending PDEX',
        category: 'wallet',
        keywords: 'send transfer pdex recipient amount fee keep alive existential deposit',
        body: `
            <p>From the Wallet Dashboard's action bar, click <b>Send PDEX</b>. The modal opens:</p>
            <ol class="help-steps">
                <li><b>Recipient.</b> Paste a Polkadex address (starts with "e"). Verify carefully.</li>
                <li><b>Amount.</b> In PDEX. The modal shows your transferable balance for reference.</li>
                <li><b>Keep account alive</b>: leave this checked unless you're intentionally draining your own account. With it on, the explorer refuses to drop your balance below the existential deposit (a fraction of a PDEX). With it off you can send everything and close the account, but only when nothing on it is locked or reserved; otherwise the existential deposit stays.</li>
                <li>Click <b>Send</b>. Your wallet extension pops up. Review the call data and approve.</li>
            </ol>
            <p>On success, the modal closes and the dashboard refreshes within a couple of blocks.</p>
            <div class="help-callout warn">
                <b>Always test new addresses with a small amount.</b> Errors and typos in addresses are not reversible.
            </div>
            <h3>If an earlier transfer has no known result</h3>
            <p>The connection or your wallet can stop answering after you signed. The transfer can then still go through for about seven minutes. Until this page knows the result, it does not send the same amount to the same address again, so you do not pay twice. For another transfer it asks you first. While the dialog is open, the page keeps checking the chain and shows the result when it knows it. If your browser lets the explorer save data, it keeps this for up to 30 minutes, also after a reload and in another tab. Look at your account before you send anything again.</p>
            <h3>Common errors</h3>
            <ul>
                <li><b>"No wallet extension detected"</b>: install one (the <a href="https://polkadex.ee/wallet" target="_blank" rel="noopener">wallet guide</a> shows how), or open the explorer inside a mobile wallet's WebView.</li>
                <li><b>"Recipient below existential deposit".</b> To fund a brand-new account, send at least the existential deposit.</li>
                <li><b>"Amount exceeds transferable balance".</b> Your free balance is below the requested amount after fees and locks.</li>
            </ul>
        `
    },
    {
        slug: 'locked-balance',
        title: 'Locked, reserved and transferable PDEX',
        category: 'wallet',
        keywords: 'locked frozen reserved held transferable spendable lock unlock existential deposit staking democracy council vote vesting deposit leftover legacy nova',
        body: `
            <p>The <b>Balance breakdown</b> on your wallet dashboard, and <b>Where the rest is</b> on every account page, splits the balance the way Nova Wallet does:</p>
            <ul>
                <li><b>Total</b>: free plus reserved.</li>
                <li><b>Transferable</b>: what you can send now and keep the account open. It is the free balance minus whichever is larger: the locked part, or the <b>existential deposit</b> (1 PDEX), the minimum an account needs to stay open. Reserved PDEX counts toward a lock, so it is subtracted from the lock first. The network fee follows the same rule: it is paid from free PDEX, and the free balance must keep the part of the lock that reserved PDEX does not cover, and at least the existential deposit. So staked PDEX on hold that is larger than a vote lock leaves the free PDEX able to pay fees. If the free balance does not cover that plus the fee, no fee can be paid, nothing can be sent, and Transferable shows 0 with the amount to top up.</li>
                <li><b>Locked</b>: PDEX inside your free balance that cannot be sent. Locks overlap: the same PDEX can sit under a staking lock and a vote lock at once, and the largest one applies. Locked is the largest lock, not the sum.</li>
                <li><b>Reserved or held</b>: deposits and holds, outside the free balance, returned when what they pay for is removed.</li>
            </ul>
            <p>The list below the figures has one row per lock, hold and deposit, with the reason and how to release it. When your wallet is connected, the panel offers a button for every release that will succeed now, and the date for the ones that will not yet:</p>
            <ul>
                <li><code>staking </code>: staked PDEX. Unstake, wait the unbonding period (28 days), then withdraw. When a part has finished unbonding the panel shows <b>Ready to withdraw</b> with a <b>Withdraw unstaked PDEX</b> button (<code>staking.withdrawUnbonded</code>), and lists what is still unbonding with the date it becomes withdrawable. Only the stake's controller account can withdraw; since the controller was merged into the stash that is the same account. See <a href="/help/unstaking">Unstaking</a>.</li>
                <li><code>democrac</code>: referendum votes. A vote on a running referendum keeps its PDEX locked until the referendum ends (or you cancel the vote). <b>Cancel vote on referendum</b> is refused before signing when an earlier vote lock runs past the referendum's end and neither it nor your vote's conviction lock is at least as large and at least as long as the other: if the referendum ended before the transaction is included and your side won, the two locks would merge into the larger amount until the later date, so a larger earlier lock would stay until your vote's later date, or your vote's amount until the earlier lock's later date. A vote on the winning side with conviction stays locked after the end for the conviction period: 1, 2, 4, 8, 16 or 32 lock periods for 1x to 6x. <b>Remove votes and unlock</b> removes the finished votes (<code>democracy.removeVote</code>) and then calls <code>democracy.unlock</code> in one transaction (with an earlier vote lock on record it calls <code>democracy.unlock</code> first as well, so that lock is not carried forward if it ends before the transaction is included); what is still under a conviction lock stays locked, and the panel shows until when. Removing a conviction vote merges its lock with any earlier vote lock, and the merged lock keeps the larger amount until the later date. So the panel leaves out a winning vote until its own conviction lock ends (removing it earlier frees nothing), shows it with its date, and says when to remove it. If you delegated your votes, <b>Undelegate votes</b> first (<code>democracy.undelegate</code>); the larger of the delegated PDEX and any earlier vote lock then stays locked until the later of the conviction period from now and that earlier lock's end, and the panel shows that amount and date before you sign. <b>Voted with staked PDEX?</b> Unlocking clears the vote lock, and your PDEX stays staked until you unstake.</li>
                <li><code>phrelect</code>: council election votes. <b>Remove council vote</b> (<code>elections.removeVoter</code>) releases the lock and the voting deposit at once.</li>
                <li>Identity, proxy and council candidacy deposits are returned when you clear the identity, remove the proxy or withdraw the candidacy.</li>
            </ul>
            <h3>Leftover staking lock</h3>
            <p>Some accounts that fully unbonded around the runtime upgrade that moved staking to holds still carry a <code>staking </code> lock with nothing staked. The list marks it "Can remove now" and shows a <b>Remove leftover staking lock</b> button, on the wallet dashboard and on the public account page. It submits <code>staking.migrateCurrency</code> for that account. It can be submitted from any account, not only the one with the lock, so a friend can do it for an account that cannot pay the fee itself. The fee is charged upfront and refunded when the call succeeds. After the transaction is included the panel reads the locks again and says whether the lock is gone. The PDEX always belonged to the account and counted in its total.</p>
            <p>Locks from modules removed in an earlier runtime upgrade (<code>ormlvest</code>, <code>pdexlock</code>, <code>REWARDID</code>) are shown as old locks with the chip Needs the team. If you see one, contact the Polkadex team with the lock id.</p>
        `
    },
    {
        slug: 'staking-status',
        title: 'Is my stake earning? Validator status',
        category: 'staking',
        keywords: 'staking status validator offline active waiting chilled blocked commission slashed heartbeat imonline rewards nominate change validators',
        body: `
            <p>If you nominate validators, your wallet dashboard and your account page show <b>Your validators</b>: one row per validator you nominate, and what it means for your rewards this era.</p>
            <ul>
                <li><b>Active this era</b>: elected into this era's validator set. Your stake can earn through it.</li>
                <li><b>Waiting</b>: wants to validate but was not elected this era. It earns nothing until it is elected.</li>
                <li><b>Chilled or no longer a validator</b>: it stopped validating. It will not be elected again until it restarts; replace it.</li>
                <li><b>Blocked</b>: it accepts no new nominations; it may remove existing nominators.</li>
                <li><b>100% commission</b>: it keeps the whole reward, so you earn nothing through it even when it is active.</li>
                <li><b>Offline</b>: in this session it has neither sent a heartbeat nor produced a block, and the session is far enough along that it should have. Validators send their heartbeat between 10% and 80% of each four-hour session; an empty row before that is normal and reads "no heartbeat yet".</li>
                <li><b>Reported offline</b>: the chain reported it offline at the end of a session in the last week (an <code>imOnline.SomeOffline</code> event).</li>
                <li><b>Disabled</b>: an offence disabled it for the rest of the era.</li>
                <li><b>Slashed recently</b>: a slash was recorded against it in the last 28 eras.</li>
            </ul>
            <h3>The banners</h3>
            <p><b>You are earning no rewards this era</b> appears when none of the validators you nominate is active (or the only active ones charge 100% commission). <b>Change validators</b> opens the staking validator picker with those validators removed, so you choose replacements and sign one nomination. New nominations count from the next election, so a nomination made this era shows the banner without the button.</p>
            <p><b>Some of your validators look offline</b> names them. An offline validator earns no era points, so you miss rewards through it. On this network an offline validator is also reported as an offence at the end of the session: when more than a tenth of the validators plus one are offline in the same session, they and the nominators behind them are slashed, up to 7% of the stake. <b>Change validators</b> opens the picker with the offline ones removed.</p>
        `
    },
    {
        // Carries FEATURE_FLAGS.validate (lib/validate-gate.js): in the help centre and the sitemap while the
        // flag is on (it is, for everyone); switching the flag off hides it.
        slug: 'validator-status',
        flag: 'validate',
        title: 'Validator status: what each word means',
        category: 'staking',
        keywords: 'validator status validate stash session keys active waiting elected disabled leaving heartbeat era points commission minimum bond exposure nominators pages',
        body: `
            <p>The <b>Validate</b> page shows one validator stash: the connected account by default, or any address you look up. It reads the chain; it never asks you to sign anything.</p>
            <p>The headline is one of these, in this order:</p>
            <ul>
                <li><b>Disabled</b>: an offence disabled it for the rest of this era.</li>
                <li><b>Active</b>: in this session's validator set. <b>Leaving</b>: active, but it stopped asking to validate, so it is not standing for the next era.</li>
                <li><b>Elected</b>: queued for the next session; it starts validating then.</li>
                <li><b>Not a validator</b>: the account is not bonded.</li>
                <li><b>No keys</b>: bonded, but no session keys are registered.</li>
                <li><b>Not validating</b>: keys are registered, but the stash is not asking to validate.</li>
                <li><b>Waiting</b>: asking to validate, not elected this era. Election needs total backing above the lowest elected validator.</li>
            </ul>
            <p>Under it: whether the registered keys match the keys in use (new keys are used from the session after next, 4 to 8 hours), whether the node sent a heartbeat or authored a block this session (nothing before 85% of a four-hour session is normal), era points, offline reports and slashes, self stake against the minimum bond, nominators and payout pages (256 nominators per page), commission against the minimum and the median, identity, and who can sign for the stash.</p>
            <p>The minimum bond, the minimum commission and the maximum number of validators are set by governance. The page reads them from the chain each time; they are never fixed numbers in the explorer.</p>
        `
    },
    {
        slug: 'session-keys',
        flag: 'validate',
        title: 'Session keys: generate and check them',
        category: 'staking',
        keywords: 'session keys rotate author_rotateKeys set_keys grandpa babe im_online authority_discovery mixnet beefy keyowner validator node keystore',
        body: `
            <p>A validator signs blocks and votes with <b>session keys</b> that live on its node, not with the stash. They are generated on your own node: run <code>author_rotateKeys</code> against <code>127.0.0.1</code> on the server, never through a public RPC. The result is one line starting with <code>0x</code>, 388 characters long: six public keys (grandpa, babe, im_online, authority_discovery, mixnet, and beefy), 193 bytes. It contains public keys only and is safe to paste.</p>
            <p>The explorer never asks for a seed, a private key or a keystore file, and it cannot reach your server. If you paste words instead of a 0x line it refuses them: a secret phrase must never be pasted anywhere.</p>
            <p>The check on the <b>Check session keys</b> page splits the line into the six keys, checks each one is the right length and not empty, and asks the chain (<code>Session.KeyOwner</code> and the keys queued for the next session) whether any of them is already registered. Registered to another account means the chain will reject them; if you copied a keystore from another node, stop: two nodes running with the same keys are slashed.</p>
            <p>The explorer cannot check that your node's keystore really holds the keys. On the server, <code>author_hasSessionKeys</code> with the same line answers that.</p>
        `
    },
    {
        slug: 'run-a-validator',
        flag: 'validate',
        title: 'Run a validator: the node guide',
        category: 'staking',
        keywords: 'run validator node guide server hardware ports flags telemetry check my node release binary docker security checklist rpc',
        body: `
            <p>The node guide at <a href="/validate/node">/validate/node</a> walks an operator through running a Polkadex validator node: the minimum hardware, the ports (30333 open to peers; RPC 9944 and metrics 9615 on 127.0.0.1 only), the client, the flags, session keys and a security checklist. The explorer cannot reach, start or check your server, and it never asks for a seed, a private key or a keystore file.</p>
            <p><b>The client.</b> The guide links to the official release (a tagged binary and a Docker image, with checksums) once it is published, and says it is pending until then.</p>
            <p><b>Check my node.</b> Enter the value of <code>--name</code> and the explorer looks the node up on telemetry.polkadot.io from its own server: best and finalized block against the chain head, peers, client version and when it last reported. Your browser does not contact telemetry. Names are self-declared, so a match is a hint, not proof that the node is yours, and telemetry cannot show which session keys a node holds. Once your validator is active, the Online this session row of your validator status comes from the chain.</p>
            <p><b>Session keys</b> are generated on the node with <code>author_rotateKeys</code> against <code>127.0.0.1</code>, never through a public RPC, then checked on the Check session keys page before you register them.</p>
        `
    },
    {
        slug: 'validator-setup',
        flag: 'validate',
        title: 'Set up a validator',
        category: 'staking',
        keywords: 'set up validator setup wizard bond session keys commission validate batch stash payee rewards slashing minimum bond',
        body: `
            <p>The setup at <a href="/validate/setup">/validate/setup</a> takes a new validator from a running node to "waiting for election", usually in one signature. The explorer never asks for a seed, a private key or a keystore file: you paste one line of public session keys from your node and sign with your own wallet.</p>
            <p><b>The steps.</b> Your node (the explorer takes your word for it), session keys (checked against the runtime's layout and against every key already registered on chain), the bond and where rewards go, the commission, then a review. Steps the chain already shows done are marked "Done on chain" and left out.</p>
            <p><b>One signature.</b> The review lists each call: <code>staking.bond</code>, <code>session.setKeys</code> and <code>staking.validate</code>, signed by the stash, which becomes the validator. The setup is sent as one transaction where possible (a <code>utility.batchAll</code>: if any call fails, none of them apply). A single remaining step is sent on its own, and the review also offers <b>Sign in separate steps</b>. The minimum bond and the minimum commission are read live from the chain, and read again right before your wallet is asked.</p>
            <p><b>Separate steps.</b> If your wallet or hardware device cannot sign the setup as one transaction, the review offers Sign in separate steps. The keys are registered first, then the bond, then the request to validate. Each is its own transaction with its own fee, and each stays on chain if a later one fails. A multisig stash and a proxy cannot use it.</p>
            <p><b>The bond.</b> The chain bonds less than asked when the balance is short, without an error, so the explorer refuses an amount above what the account can bond after the fee and 1 PDEX kept free for later fees.</p>
            <p><b>Risks.</b> Bonded PDEX takes 28 days to unbond. A node offline for a whole session earns nothing, and when many validators are offline together they are slashed. Two nodes with the same keys are slashed. Slashes also hit your nominators.</p>
            <p><b>A multisig stash.</b> Connect the multisig wallet itself: the batch goes to the multisig review, the first signer proposes it and the others approve it from their own wallets; the last approval runs it. A proxy cannot set up a validator: setup needs the stash itself, or its multisig.</p>
        `
    },
    {
        slug: 'validator-manage',
        flag: 'validate',
        title: 'Manage a validator, also through a proxy or a multisig',
        category: 'staking',
        keywords: 'manage validator commission rotate keys bond more payee stop validating chill proxy staking proxy multisig approve announcement delay',
        body: `
            <p>When the connected wallet can sign for a validator stash, the Validate page shows <b>Manage this validator</b> under its status: change commission, rotate keys, bond more, change payee and stop validating. Each change is one call, reviewed before your wallet is asked, and the page says "confirmed" only after the chain shows the change.</p>
            <p><b>Through a proxy.</b> Connect the proxy account and open <code>/validate/STASH</code>. The changes its proxy type allows on this runtime are offered and sent as <code>proxy.proxy</code> for the stash; your proxy account pays the network fee. The others are shown greyed with the reason. A Staking proxy cannot send your funds to another account. It can change where rewards are paid, stop you validating, and start unbonding your bond; unbonded PDEX stays in the stash. It cannot register session keys on this runtime: key rotation needs the stash. A proxy with an announcement delay must announce each call and wait before making it; the explorer does not make announced proxy calls, so connect the stash instead. The proxied call can fail inside a transaction that itself went through: the explorer reads the result of the proxied call and shows its error.</p>
            <p><b>Add a staking proxy</b> on the manage panel opens the proxy form of your wallet page with the Staking type and no delay. The explorer never suggests a NonTransfer or Any proxy as a validator hot key. An Any proxy can do everything the stash can, including giving itself full control. A NonTransfer proxy cannot send funds or add an Any proxy on this runtime, but it can still add other proxies, change where rewards are paid and start unbonding your bond, which is far more than a validator hot key needs.</p>
            <p><b>A multisig stash.</b> Connect the multisig wallet. A change goes to the multisig review: the first signer proposes it, the others approve it, and the last approval runs it. The panel lists the pending validator changes of the multisig with who approved and who has not. Conditions can change between approvals, so the explorer checks the validator rules again when the last approval runs the call, and refuses it if they no longer hold. The signer who approves pays the network fee, and the first approval reserves a refundable deposit from that signer.</p>
        `
    },
    {
        slug: 'switching-wallets',
        title: 'Switching wallets',
        category: 'wallet',
        keywords: 'switch wallet disconnect log out view only multiple accounts extension talisman subwallet polkadot-js',
        body: `
            <p>Click <b>My Account</b> in the top bar while a wallet is connected. A menu opens with three choices:</p>
            <ul>
                <li><b>View my account.</b> Your dashboard.</li>
                <li><b>Switch wallet</b>: opens the account list of the wallet you use, without disconnecting. The account you are using is marked <i>Current</i>; <b>Use a different wallet</b> under the list shows your other wallets. Pick another and every page follows, no reload needed. With more than eight accounts, a search field finds one by name or address.</li>
                <li><b>Disconnect.</b> Forgets the wallet and signs you out of the discussion board. The next time you open My Account you see the picker, not your old account. (The X beside the button does the same.)</li>
            </ul>
            <p>On the Switch wallet page, <b>Disconnect</b> sits on the <i>Current</i> account's row. The dashboard header has the same <b>Switch wallet</b> and <b>Disconnect</b> buttons. To leave without changing anything, use the X or press Escape.</p>
            <p>Switching from any other page brings you back to that page with the new account. A signing window that was open (stake, send, vote, identity) closes when the wallet changes, so nothing is ever signed by an account you did not open it for.</p>
            <h3>Don't see your account?</h3>
            <p>Your wallet only shows the accounts you have allowed for this site, and the explorer cannot change that. Open your wallet extension, allow <b>Polkadex Explorer</b> to see the account, then press <b>Refresh accounts</b> (the refresh icon beside the wallet's name, or the button under <i>Don't see your account?</i>). Using a different wallet extension? Choose <b>Use a different wallet</b>.</p>
            <p>Switching and disconnecting are local to your browser; the chain doesn't know or care which wallet you have open.</p>
            <p>If you want to peek at someone else's wallet without connecting, open <b>View any address</b> on the same page. The dashboard renders in <b>view-only mode</b>: all action buttons hidden, but you see balances, validators, and recent activity.</p>
        `
    },
    {
        slug: 'identity',
        title: 'On-chain identity',
        category: 'wallet',
        keywords: 'identity display name display email twitter web matrix riot set clear reset register deposit',
        body: `
            <p class="lead">Register a display name, email, twitter handle, website, or Matrix ID on chain so other Polkadex apps see this address as a named entity, not just a raw <code>e…</code> address.</p>
            <h3>How to set it</h3>
            <ol class="help-steps">
                <li>Open your <b>Wallet Dashboard</b> and click <b>Set identity</b> (or <b>Update identity</b> if you already have one).</li>
                <li>Fill in any fields you want public. <b>Display name</b> is the one that shows up everywhere in the explorer; the rest are optional.</li>
                <li>Click <b>Save identity</b>. Your wallet pops up to sign.</li>
                <li>Within a couple of blocks, your new identity appears on the home page, validators list, holders ranking, and account-details pages.</li>
            </ol>
            <h3>About the deposit</h3>
            <p>The identity pallet locks a small refundable PDEX deposit while your identity exists. The exact amount is shown in the modal. It's a few PDEX, scaling slightly with how many fields you fill. When you clear the identity, the deposit returns to your free balance immediately.</p>
            <h3>Field limits</h3>
            <p>Each field is capped at <b>32 bytes</b> by the runtime. UTF-8 emoji and CJK characters use 3 to 4 bytes each, so plan accordingly. The form will truncate gracefully if you exceed.</p>
            <h3>Resetting (clearing) your identity</h3>
            <p>The same modal has a red <b>Reset (clear)</b> button when an identity already exists. Click it, confirm, and sign. Your identity is removed and the deposit returns to your free balance. You can set a new one any time.</p>
            <div class="help-callout">
                <b>Identity is public.</b> Anything you put here is on chain forever. Even after you clear it, indexers may keep the historical version. Don't include personal info you wouldn't want associated with your address permanently.
            </div>
            <h3>Verification / judgements</h3>
            <p>Registrars on Polkadex can attest that an identity is genuine. This shows up as a green check in some wallets and explorers. Requesting a judgement is a separate flow not yet exposed in the explorer UI; for now use <a href="https://polkadot.js.org/apps" target="_blank" rel="noopener" class="item-link">Polkadot.js Apps</a> if you need a verified identity.</p>
        `
    },
    {
        slug: 'proxies-and-multisig',
        title: 'Proxies & multisig',
        category: 'wallet',
        keywords: 'proxy multisig delegate signer threshold staking governance advanced',
        body: `
            <p>On My Account, the <b>Multisig</b> tab has your multisig wallets, waiting approvals and an address calculator. The <b>Security</b> tab has proxies, account recovery and account indices.</p>
            <h3>Proxies</h3>
            <p>A proxy is a delegated signer for your account, optionally restricted to a subset of calls. Examples:</p>
            <ul>
                <li><b>Staking proxy</b> - lets a hot wallet make every staking call for your stash without ever holding your stash key: bond more, change commission, change where rewards are paid, stop validating or nominating, unbond and withdraw. It cannot send your funds to another account. Claiming rewards needs no proxy: anyone can trigger a payout.</li>
                <li><b>Governance proxy</b> - lets someone you trust vote on council and technical committee motions, vote in council elections and make treasury calls for you. It cannot vote in referenda on this runtime: a referendum vote sent through it is rejected and the network fee is still charged.</li>
            </ul>
            <p>The Proxies card lists each delegate with type and delay. <b>Remove</b> revokes a proxy; <b>Add proxy</b> authorises a new one. The proxy type dropdown is sourced from the live runtime metadata.</p>
            <div class="help-callout">
                <b>What this explorer can and cannot sign.</b> It signs <code>proxy.addProxy</code> and <code>proxy.removeProxy</code> for <em>your own</em> account, to manage who may act for you. It does <b>not</b> support acting <em>as</em> someone's proxy (<code>proxy.proxy</code>): if an account has delegated to you, submit that call from <a href="https://polkadot.js.org/apps/?rpc=wss%3A%2F%2Frpc.polkadex.ee#/extrinsics" target="_blank" rel="noopener" class="item-link">polkadot.js Apps</a>.
            </div>
            <h3>Multisig</h3>
            <p>A multisig is a shared address made from a list of signers and the number of approvals needed (for example 2 of 3). A transaction runs only after that many signers approve. The same signers and number always give the same address, so anyone can work it out again with the <b>Multisig address calculator</b> in the <b>Multisig</b> tab.</p>
            <p>Select your individual account in <b>My Account</b> and open the <b>Multisig</b> tab. <b>Multisig wallets</b> looks through this account's recent activity automatically; on the <b>Switch wallet</b> page the same list is one collapsed line, <i>Multisig wallets (n)</i>. Choose a match to open it. This search can miss older or never-used multisigs and wallets where you have never taken part. If yours is missing, use <b>Add a multisig wallet</b> there or in <b>Switch wallet</b>: enter the wallet address, all signers, and the required approval count. The explorer checks that these details give the wallet address before saving this public information in your browser.</p>
            <div class="help-callout">
                <b>Signing from a multisig.</b> Select the saved multisig, then use Send PDEX, staking, or governance actions. Review the decoded call and choose an individual signer in your connected wallet. The review shows whether this records an approval or executes the transaction, plus the signer's fee and any refundable deposit. Copy the complete call data for the other signers; a call hash alone is not enough to execute it. Other signers import the same multisig and use <b>Pending multisig transactions</b> to review and approve that data. Only the signer who started it can cancel. A multisig that needs one approval runs at once. No private keys are stored by the explorer.
            </div>
            <div class="help-callout">
                <b>When to consider multisig.</b> Treasury accounts, DAOs, and high-value vaults benefit: no single key compromise loses funds. The trade-off is operational: every transaction needs several humans to coordinate signing.
            </div>
        `
    },
    {
        slug: 'how-staking-works',
        title: 'How staking works',
        category: 'staking',
        keywords: 'staking concept nominator validator era bond unbond pos nominated proof stake',
        body: `
            <p>Polkadex is a Nominated Proof-of-Stake chain. <b>Validators</b> author and verify blocks; <b>nominators</b> like you support validators with PDEX stake and earn a share of the rewards.</p>
            <p>Your PDEX moves through five states:</p>
            <ol class="help-steps">
                <li><b>Free.</b> Normal balance, spendable.</li>
                <li><b>Bonded.</b> Committed to staking. Not yet earning.</li>
                <li><b>Nominating.</b> Backing validators. Each era (~24h) you receive a share of their rewards, minus commission.</li>
                <li><b>Unbonding.</b> You've requested some stake back. A 28-day cool-down begins.</li>
                <li><b>Withdrawable.</b> Cool-down complete; one more call returns it to free.</li>
            </ol>
            <div class="help-callout">
                <b>You only earn while nominating.</b> Bonding by itself doesn't pay. You must also nominate at least one active validator. Validators outside the active set in a given era pay no rewards even if you nominate them.
            </div>
        `
    },
    {
        slug: 'nominating',
        title: 'Staking PDEX from My Account',
        category: 'staking',
        keywords: 'nominate stake bond validator pick commission slash past return automatic choice advanced rewards',
        body: `
            <p>From My Account, press <b>${STAKE_COPY['SC-150']}</b> (<b>${STAKE_COPY['SC-151']}</b> once you have a stake). The Stake PDEX card asks for one thing, the amount. It chooses validators for you by the rule below; open the line that says how many were chosen to see them. On a first stake, rewards are added to your stake, so they earn too. If you already stake, your rewards setting stays as it is and the card says what it is. <b>${STAKE_COPY['SC-17']}</b>, and the lines above it, say what is locked, when it starts earning and how long it takes to get back.</p>
            <h3>The automatic choice</h3>
            <p>${STAKE_COPY['SC-32']}</p>
            <p>${STAKE_COPY['SC-25']}</p>
            <p><b>${STAKE_COPY['SC-20']}</b> is what the validators paid per PDEX over the last 28 eras, after commission. Past rewards, not a guarantee.</p>
            <h3>If you already stake</h3>
            <p>The card signs only what you change. Adding PDEX leaves your validators as they are. The card never replaces them by itself: when some are not earning it offers a replacement and shows what is kept, removed and added before you sign.</p>
            <h3>Advanced</h3>
            <p>${STAKE_COPY['SC-60']} has everything else: search, sort, filters, the return window and hand picking (see <a href="/help/choosing-validators">Choosing validators: past return and filters</a>), where rewards go, and the exact calls before signing. You can choose as many validators as the network allows; the limit is shown beside Your selection. Switching views keeps the amount and the selection. A change to where rewards go is signed only from Advanced.</p>
            <div class="help-callout">
                <b>It starts earning from the next era.</b> A stake or a change of validators made during era N counts from era N+1, or from N+2 if made after era N's election snapshot. Claim rewards with Pay Out on My Account.
            </div>
        `
    },
    {
        slug: 'choosing-validators',
        title: 'Choosing validators: past return and filters',
        category: 'staking',
        keywords: 'past return highest past return apr highest apr filter sort suggested filters recommended preset commission reliability identity verified oversubscribed exposure pages self-stake slash blocked waiting active spread nominate picker',
        body: `
            <p>The Advanced view of the Stake PDEX card lists every validator candidate, active and waiting, with a filter bar above it. Your filter choices are remembered in this browser (<code>pdex_stake_filters_v1</code>, see <a href="/cookies" class="item-link">/cookies</a>).</p>
            <h3>How the past return is worked out</h3>
            <p>For each completed era the chain records the reward pool, every validator's era points and who staked with them. A validator's share is <code>pool x its points / all points</code>. Commission comes off the top and the rest is split pro rata across its whole stake, so the return per PDEX is <code>share x (1 - commission) / total stake</code>. The past return is the average of that over the last 7, 28 or 84 completed eras, times the eras in a year (from the runtime era length, about 365 on mainnet). Eras in which the validator was out of the active set paid its stakers nothing and count as zero, so a validator elected in 7 of 28 eras shows about a quarter of the rate of one elected in all 28. Eras before its first election are not counted. It is simple, not compounded, and assumes every payout page was claimed.</p>
            <div class="help-callout"><b>Past rewards, not a guarantee.</b> Era points depend on blocks produced, which varies. A validator with too few eras of history since it was first elected, or not elected at all in the window, shows <b>No history yet</b> instead of a number.</div>
            <p>On the current runtime every staker of a validator is paid at the same rate, however many there are. Above 256 stakers the payout is split into pages and each page needs its own Pay Out, so the <b>Room on one payout page</b> filter keeps to validators with at most 256 stakers (one page).</p>
            <h3>Filters</h3>
            <ul>
                <li><b>Active / Waiting</b>: only active validators earn this era.</li>
                <li><b>Max commission</b>: 100% commission is hidden by default.</li>
                <li><b>No recent or pending raise</b>: uses the commission track record.</li>
                <li><b>Identity</b>: any on-chain identity, or one a registrar has verified.</li>
                <li><b>Reliability</b>: share of eras with at least half the median era points; "no missed eras" means never zero.</li>
                <li><b>Accepting new stake</b>, <b>not slashed</b> in the last 84 eras, and <b>minimum self-stake</b>.</li>
                <li><b>One pick per on-chain identity</b>: hides validators under the same identity parent as one you already picked.</li>
            </ul>
            <p>Each filter shows how many validators it hides. <b>Suggested filters</b> sets active, commission at most 10%, no recent raise, an identity, 90% reliability, room on one payout page, not slashed and one pick per identity, sorted by past return. Adjust any of it; <b>Show all</b> clears everything.</p>
        `
    },
    {
        slug: 'claiming-rewards',
        title: 'Claiming rewards',
        category: 'staking',
        keywords: 'claim payout rewards staking payoutstakers utility batch validator stopped staking notstash',
        body: `
            <p>Rewards are computed per era per validator and sit on chain as unclaimed entries until someone calls <code>staking.payoutStakers</code>. Any account can trigger a payout, not just you.</p>
            <p>On the dashboard, the <b>Pay out rewards</b> button shows the unclaimed entry count in parentheses. Click it. The modal lists each unpaid <i>(era, validator, amount)</i> tuple, checks on chain which of them are still unpaid, and says what the next signature pays out, for example <i>This signature pays out 5 entries: eras 400 to 404.</i> Click <b>Sign &amp; Pay Out</b> and the explorer puts those payout calls into one <code>utility.forceBatch</code> transaction.</p>
            <p><b>Many unpaid entries are paid out in parts.</b> The chain weighs every payout call at its largest possible size, so one transaction can carry only a limited number of them; a larger one is refused with <i>Transaction would exhaust the block limits</i> and nothing is paid. The explorer asks the chain what each part weighs and keeps it well under the limit (on mainnet, about 14 payouts per part), oldest eras first, because those expire first. The modal says <i>Pay out part 1 of 3</i> and which eras that signature pays. Once a part is in a block, the modal checks the chain again and offers the next part; nothing more is signed until you click Sign again. If a part fails, the sequence stops: parts already paid stay paid, and opening Pay out again continues with what is still unpaid.</p>
            <p><b>Why <code>forceBatch</code> and not <code>batch</code>.</b> Each payout is independent, and an era that someone else has already claimed returns <code>AlreadyClaimed</code>. <code>forceBatch</code> continues past that and pays out the rest; the atomic <code>batchAll</code> would revert every payout in the transaction because of the one that was already settled, costing you a fee for nothing.</p>
            <h3 id="validator-stopped">Rewards from a validator that stopped staking</h3>
            <p>The chain pays an era's rewards only while the validator's stash is still bonded. When a validator stops staking and its stash is no longer bonded, every payout for its eras fails with <code>NotStash</code> and only the fee is charged. The explorer checks this before it lists or signs a payout. It leaves those rewards out of the unpaid total and the Pay out list, and says how many there are. If the validator bonds again while the era is still within the history depth (about 84 eras), the rewards can be paid again and show up in the list.</p>
            <div class="help-callout warn">
                <b>Era retention window.</b> The chain prunes payable era history after ~84 eras. If you wait too long, the unclaimed reward becomes uncollectable. The explorer flags expiring eras with an orange badge.
            </div>
        `
    },
    {
        slug: 'unstaking',
        title: 'Unstaking & unbonding',
        category: 'staking',
        keywords: 'unstake unbond withdraw cool down 28 days unlock chill min nominator bond max',
        body: `
            <p>Click <b>Unstake</b> on the dashboard. Enter the PDEX amount you want to unbond. The modal shows the current unbonding period (typically 28 days) and your existing unlocking balance (if any).</p>
            <p>After signing, the PDEX moves into the <b>unbonding</b> state. When the unbonding period elapses, one more call (<code>withdrawUnbonded</code>) returns it to your free balance. Open the <b>Unstake</b> modal on My Account. When matured funds are waiting, it shows a “Withdrawable now” row with a <b>Withdraw unstaked PDEX</b> button.</p>
            <p>You can have multiple in-flight unbonding chunks at once, each with its own clock.</p>
            <h3>Partial vs. full unbond</h3>
            <p>The network enforces a <b>minimum bond</b>, usually 100 PDEX. A partial unbond that would leave you below that threshold is rejected by the runtime. The modal shows the current minimum so you can size your unbond accordingly.</p>
            <p>Clicking <b>Max</b> performs a full unbond. The explorer batches a <code>chill</code> call before <code>unbond</code> in a single atomic transaction. This removes your stash from the nominator set first so the runtime accepts an active bond of zero. After a full unbond your nominations are cleared; if you later add stake, or stake the unbonding PDEX again as below, you need to choose validators again before it earns rewards.</p>
            <h3>If an earlier transaction has no known result</h3>
            <p>A Stake, Unstake or Stake again without a known result can still go through for about seven minutes. Until this page knows the result, it does not sign another one for the same account. While the dialog is open, the page keeps checking the chain and shows the result when it knows it. If your browser lets the explorer save data, it keeps this for up to 30 minutes, also after a reload and in another tab. Look at your account before you send anything again.</p>
            <h3>Changed your mind: stake again</h3>
            <p>While PDEX is unstaking you can put all or part of it back into your stake. On My Account, press <b>Stake again</b> on the Unstaking row, or open <b>Unstake</b> and press <b>Stake again</b>. It is staked as soon as the transaction is in a block and counts for rewards from the next era. The network takes your newest unstake first; the dialog shows which amounts come back and what keeps unstaking. If you unstake it again later, the full unbonding period starts again.</p>
            <p>If you unstaked everything, your validators were cleared: choose them in the same flow (<b>Continue to validators</b>), so both are done in one transaction, or the PDEX earns nothing until you do. A multisig chooses validators in its own proposal, after this one has run. PDEX that has finished unstaking can be withdrawn or staked again.</p>
            <p>Staking again through a proxy is not available in the explorer, and validators use Manage, Rebond on their validator page.</p>
        `
    },
    {
        slug: 'staking-rewards-page',
        title: 'Staking Rewards page',
        category: 'staking',
        keywords: 'staking rewards history apr realized csv tax export chart era',
        body: `
            <p>The page at <code>/staking-rewards/&lt;address&gt;</code> is the deep view of any address's reward history. You don't need to be signed in to inspect your own rewards.</p>
            <p>With a wallet connected, <code>/staking-rewards</code> opens on that wallet's rewards and follows it when you switch or disconnect. An address you enter yourself stays on screen after a switch; the page then says which wallet is connected and offers <b>Show mine</b>.</p>
            <h3>On the page</h3>
            <ul>
                <li><b>Summary cards.</b> Claimed Rewards, Unpaid, Total, Claimed Payouts, Eras, and the <b>realized APR card</b>.</li>
                <li><b>Realized APR.</b> Headline 30-day APR, with 90-day and all-time in the subtitle plus the bonded PDEX used in the calculation.</li>
                <li><b>Per-validator stacked-bar chart</b> of daily rewards.</li>
                <li><b>Filter pills.</b> All / Claimed / Unpaid.</li>
                <li><b>Reward table.</b> Era, Date, Amount, Status, Validator, Block. Sortable, paginated.</li>
                <li><b>Date of an unpaid reward</b>: a reward that is not paid out yet has no payout block, so its Date is when its era ended, marked <i>era ended</i>, and its Block stays empty until it is paid. While that time is still being loaded the Date reads <i>Time not known yet</i>. Sorting by Date puts unpaid rewards among the paid ones by that time.</li>
                <li><b>Download buttons.</b> CSV, JSON, Tax (year…).</li>
            </ul>
            <h3 id="tax">Tax CSV</h3>
            <p>The <b>Tax (year)</b> button opens a year picker and produces a year-scoped CSV with a PDEX→USD spot price at era close on every row. Only claimed rewards are included; unclaimed eras are excluded as not-yet-realised income. A totals row sits at the bottom.</p>
            <div class="help-callout warn">
                <b>Not tax advice.</b> Your jurisdiction's treatment of staking rewards (income at receipt? at claim? at sale?) is yours to confirm with a qualified accountant.
            </div>
        `
    },
    {
        slug: 'governance-overview',
        title: 'How Polkadex is governed',
        category: 'gov',
        keywords: 'governance overview democracy council treasury referendum motion proposal',
        body: `
            <p>Polkadex is community-governed. PDEX holders propose changes, vote on referenda, and spend treasury funds. The explorer surfaces the entire lifecycle in three pages:</p>
            <ul>
                <li><b>Democracy.</b> Public proposals and binding on-chain referenda.</li>
                <li><b>Council.</b> Elected body that can fast-track proposals and manage treasury approvals.</li>
                <li><b>Treasury.</b> On-chain PDEX pot funded from fees + slashes; spent on community proposals.</li>
            </ul>
            <p>Off-chain debate lives at <i>Discussions</i>. Every referendum, public proposal, external proposal and council motion has its own page with a permanent link, its votes and its discussion; click its row on the Democracy or Council page to open it (see <a href="/help/governance-item-pages" class="item-link">Governance item pages</a>). Treasury proposal numbers open the <b>governance detail modal</b> with status, proposer, beneficiary and blocks. Voting itself is on the Democracy → Referenda table's Aye/Nay buttons, and in the <b>Actions</b> panel of each item's page.</p>
        `
    },
    {
        slug: 'democracy-and-voting',
        title: 'Democracy & voting',
        category: 'gov',
        keywords: 'democracy referendum vote aye nay conviction lock public proposal second seconds live',
        body: `
            <p>A <b>referendum</b> is a binding on-chain vote. Once it passes (and a short enactment delay elapses), the proposed call is dispatched automatically.</p>
            <h3>Voting</h3>
            <p>On the Democracy → Referenda tab, ongoing referenda have <b>Aye</b> / <b>Nay</b> buttons inline. Click your direction; the vote modal opens.</p>
            <ul>
                <li><b>Side toggle.</b> Switch Aye/Nay before submitting.</li>
                <li><b>Lock amount.</b> How much PDEX you're locking behind the vote.</li>
                <li><b>Conviction.</b> Vote weight and lock. <code>None</code> (0.1×) has no lock. <code>Locked1x</code> to <code>Locked6x</code> (1× to 6×) lock your PDEX for 1, 2, 4, 8, 16 or 32 lock periods; one lock period is the chain's <code>VoteLockingPeriod</code>, 30 days on mainnet now, so 6× is 960 days. The lock applies only if your side wins, counted from the referendum's end; until the end every vote keeps its PDEX locked. Default <code>Locked1x</code>.</li>
            </ul>
            <div class="help-callout">
                <b>Conviction is a trade-off.</b> Higher conviction = more vote weight, but a longer lock on your PDEX. If you feel strongly and don't need the PDEX soon, scale conviction up.
            </div>
            <h3>Seconding a proposal</h3>
            <p>On the Public Proposals tab, <b>Second</b> backs a proposal waiting for a referendum. It locks a deposit equal to the proposer's until the proposal is tabled; at each launch period the most-seconded proposal goes to referendum.</p>
            <p>Click any referendum or proposal row to open its own page, with the decoded call, the vote chart, the timeline and the discussion. You can vote or second from that page too, in its <b>Actions</b> panel; see <a href="/help/governance-item-pages" class="item-link">Governance item pages</a>.</p>
            <h3>Live updates</h3>
            <p>While the Democracy page is open it follows the chain directly: tallies and turnout change within a block of a vote, a new referendum or proposal appears without a reload, and an ended referendum changes status. If your wallet is connected, the Vote column shows how you voted. While your own vote or second is in flight the row shows its stage, and the reason if it fails; see <a href="/help/transaction-status" class="item-link">Transaction status</a>. If the connection to the node drops, the page falls back to the explorer's own data, refreshed every 30 seconds, until it reconnects.</p>
        `
    },
    {
        slug: 'council-and-motions',
        title: 'Council & motions',
        category: 'gov',
        keywords: 'council motion member candidacy vote elections fast-track',
        body: `
            <p>The <b>Council</b> is an elected body that can fast-track proposals, manage treasury approvals, and veto bad runtime upgrades. A <b>motion</b> is a council vote on a specific call.</p>
            <p>Two tabs:</p>
            <ul>
                <li><b>Members.</b> Seat and runner-up counts, candidate count, Term Progress dial.</li>
                <li><b>Motions</b>: every council motion (active and historical) with threshold and tally. Click a motion (its # or anywhere on its card or row) to open its own page: the call it dispatches, who voted which way, the threshold chart, its lifecycle and its discussion, with Aye, Nay and Close for members in its <b>Actions</b> panel (see <a href="/help/governance-item-pages" class="item-link">Governance item pages</a>).</li>
            </ul>
            <p>The header has <b>Submit candidacy</b> (run for a seat), <b>Withdraw candidacy</b>, and <b>Vote</b> (rank candidates in an ongoing election round) buttons.</p>
            <h3>Withdrawing candidacy</h3>
            <p>Select the account that is standing for election, then choose <b>Withdraw candidacy</b>. The review checks your current on-chain role. Candidates leave the candidate list; runners-up give up their runner-up position. For an elected member, the action is labelled <b>Leave council</b>: it gives up the seat immediately when executed and requires you to acknowledge that consequence. Successful withdrawal releases the candidacy bond. It does not remove your votes or unlock voting funds, and a transaction fee applies.</p>
            <p>Saved multisigs use the same action, followed by the individual-signer review and approvals. Withdrawal happens only when the multisig transaction executes successfully. Changes to the election or candidate list before execution can require a new withdrawal proposal. If your account, network, runtime, or council role changes during review, refresh the review before signing.</p>
            <p>Once a signing request has reached your wallet, reject it in the wallet to cancel. <b>Close</b> only dismisses the review; it does not cancel an already submitted transaction.</p>
            <h3>Filtering motions</h3>
            <p>The Motions tab has a <b>status</b> pill row (Voting open, Threshold met, Rejected, Voting ended, Executed, Approved, Disapproved, Closed) and a <b>Call type</b> dropdown (e.g. <code>treasury.spend</code>). Both filters apply to the open motions <i>and</i> the Resolved Motions table, and stay visible even when nothing is currently open. This is handy for finding, say, every treasury-approval motion the council has handled.</p>
            <h3>Proposing a motion</h3>
            <p>To table a treasury spend as a council motion, use <b>Propose a spend</b> on the Treasury page (see <a href="/help/treasury" class="item-link">Treasury</a>). The spend runs only with Ayes from at least three fifths of all council seats, for up to ${COUNCIL_SPEND_CAP_TEXT} per spend, and the form sets the threshold to match. The explorer has no form for other motions; the two it offered before, treasury approve and reject, were removed from the runtime in 392. A motion that was tabled earlier with one of the removed calls still shows on its page, with a note that the call no longer exists on the current runtime and the motion cannot execute. Voting on and closing motions work as before.</p>
            <h3>Live votes</h3>
            <p>While the Council page is open, open motion cards follow the chain directly: a member's Aye, Nay or Close shows on the card within a block, without reloading. Each card shows who proposed it and lists the voters by their on-chain name where they have one, with <b>you</b> next to your own vote. The Aye, Nay and Close buttons are shown only when your connected wallet holds a seat. While your own vote is in flight the button shows its stage and the card says "Your Aye is being recorded" until the chain confirms it; if it fails, the reason appears on the card. See <a href="/help/transaction-status" class="item-link">Transaction status</a>.</p>
        `
    },
    {
        slug: 'governance-item-pages',
        title: 'Governance item pages',
        category: 'gov',
        keywords: 'referendum proposal external motion page permalink link share vote chart percentage turnout threshold timeline discussion council technical committee actions aye nay second close conviction',
        body: `
            <p>Every governance item has a page of its own with a permanent link you can share:</p>
            <ul>
                <li><code>/democracy/referendum/&lt;number&gt;</code> and <code>/democracy/proposal/&lt;number&gt;</code></li>
                <li><code>/democracy/external/&lt;proposal hash&gt;</code> for the external proposal a council motion queued</li>
                <li><code>/council/motion/&lt;number&gt;</code> and <code>/council/tc-motion/&lt;number&gt;</code> (a motion's call hash works too)</li>
            </ul>
            <p>Click a row on the Democracy or Council page to open one, or use <b>Copy link</b> at the top of the page. Old and closed items open too, from the explorer's stored history; a link to something that does not exist says so.</p>
            <h3>What a page shows</h3>
            <ul>
                <li><b>Proposal</b>: the call it would dispatch with its arguments, when the call is known (an inline call, or a preimage noted on chain).</li>
                <li><b>Lifecycle</b>: proposed, voting start and end, passed or failed, and enactment, each with its block and an estimated date.</li>
                <li><b>Votes</b>: for a referendum, aye against nay as a share of the conviction-weighted votes, turnout against total issuance, and whether it is passing its threshold right now; for a motion, ayes towards the threshold and nays towards rejection, with each member's vote. A public proposal shows its seconds and deposit; the external proposal shows when it launches (or that the Technical Committee can fast-track it).</li>
                <li><b>Earlier stages</b> and <b>Continued as</b>: the motion, external proposal, public proposal or referendum the same call was before or after.</li>
                <li><b>Discussion</b>: the item's thread, where you can read, post, edit your posts and copy links to comments, as on <a href="/help/discussions" class="item-link">Discussions</a>.</li>
            </ul>
            <p>While a page is open, votes update within a block from your connection to the node, and the page re-reads the explorer every 30 seconds.</p>
            <h3>Voting from the page</h3>
            <p>Under the vote chart, the <b>Actions</b> panel lets you act on the item without going back to the list. It uses your connected wallet and the same forms and checks as the Democracy and Council pages:</p>
            <ul>
                <li><b>Referendum</b>: <b>Vote Aye</b> or <b>Vote Nay</b> opens the vote form, where you pick the amount and the conviction (the lock wording is the same as on the Democracy page). If you have already voted, the panel shows your current vote; voting again replaces it.</li>
                <li><b>Public proposal</b>: <b>Second</b>, with the deposit it reserves.</li>
                <li><b>External proposal</b>: no public vote. It is for the Council and the Technical Committee until it launches as a referendum.</li>
                <li><b>Council or Technical Committee motion</b>: <b>Vote Aye</b>, <b>Vote Nay</b> and <b>Close motion</b>, for accounts that hold a seat in that body (read live from the chain). Close becomes available once the vote is decided or has ended.</li>
            </ul>
            <p>A button that cannot be used says why: no wallet connected, voting has closed, no seat, or not enough free PDEX. While your transaction is in flight every button is disabled, the pressed one shows its stage, and the status card follows it to Finalized (see <a href="/help/transaction-status" class="item-link">Transaction status</a>); the tally then updates on the page without a reload.</p>
        `
    },
    {
        slug: 'transaction-status',
        title: 'Transaction status',
        category: 'wallet',
        keywords: 'transaction status pending in block finalized failed not confirmed cancelled support code fee popup card broadcasting stuck confirmed on chain processed payment unverified wallet free reserved existential deposit inability to pay fees',
        body: `
            <p>Whenever you sign something in the explorer (a transfer, staking, a vote, a council motion) a small status card appears at the bottom right of the screen (across the bottom on a phone). It replaces the old browser popups and does not block the page.</p>
            <ul>
                <li><b>Waiting for your wallet</b>: approve or reject the request in your wallet.</li>
                <li><b>Sent to the network</b>: the transaction is waiting to be put in a block.</li>
                <li><b>In block #N</b>: it is in a block and the explorer has checked the result. The fee has been paid.</li>
                <li><b>Finalized</b>: the block can no longer change. Success cards close themselves 8 seconds later.</li>
                <li><b>Included in block #N, finality not yet confirmed</b>: the transaction is in a block and its result checked out, but the connection to the node dropped before the block was finalized. It is not an error; blocks are almost always finalized within a minute. Use <b>View transaction</b> (or <b>Look up the transaction</b> when the block number is not known) to confirm.</li>
                <li><b>Still waiting for the network</b>: it was sent but not put in a block within 90 seconds. The explorer stops watching and the buttons work again. It may still go through, so check the transaction later before sending it again.</li>
                <li><b>Not confirmed</b>: one node reported a problem with the transaction or replaced it with another one from your account, or the connection was lost, so the explorer does not know whether it went through. It can still go through in the next few minutes. Look first: open <b>Look up the transaction</b> when the card has it, and <b>Your account</b>. Do not send it again before you have checked, or it can happen twice. Send, Stake and the forms do not send the same thing again until the result is known.</li>
                <li><b>Confirmed on chain</b>: the live status updates stopped (common when a phone is locked or the wallet app is switched away), so the explorer checked the chain itself and found the change in place, for example your council seat given up.</li>
                <li><b>Processed, result not confirmed</b>: the explorer lost the live updates and the chain shows a transaction from your account was processed, but it could not confirm this one took effect. Open <b>Your account</b> to check before trying again.</li>
                <li><b>Payment unverified</b>: shown for a treasury payout when the live updates stopped and the spend is no longer on chain, but the explorer found no payment for it. A spend also leaves the chain when it expired unpaid and was cleared, or was voided, so the card does not say it was paid. Use <b>Look up the transaction</b> to see what happened. If the explorer could not read the recent blocks, the card says <b>Payment could not be checked</b> instead: it does not know either way.</li>
                <li><b>Still waiting for your wallet</b>: your wallet did not answer within three minutes, so the button works again. If you did approve it, check your account first.</li>
            </ul>
            <p>While a transaction is between <b>Sent to the network</b> and a block, the explorer also checks the chain every few blocks and whenever you come back to the page, so a card never stays on Sent just because the connection was interrupted.</p>
            <p>Rarely, a block is replaced by another one shortly after it was produced. If that happens the card goes back to <b>Sent to the network</b> until the transaction is in a block again; if the connection drops in between, the card says finality is not yet confirmed rather than showing an error.</p>
            <p>A red <b>Failed</b> card says what went wrong in plain words, for example not enough transferable PDEX, or a council call that was not allowed. It counts as failed even when the transaction itself was included: a batch where one action failed, or a motion that passed but whose treasury call failed. <b>Failed</b> and <b>Not confirmed</b> cards stay until you close them.</p>
            <p>Before your wallet is asked to sign, the explorer estimates the network fee and checks the account can pay it. The fee comes only from <b>free</b> PDEX. The free balance must keep the minimum balance (the existential deposit, kept so the account stays open) and any part of a lock (staking, votes, vesting) that reserved PDEX does not cover. Reserved PDEX, such as a council candidacy bond, staked PDEX on hold or other deposits, is not spent on the fee, but it counts toward a lock. If the account is short, the card and the dialog say how much to send and offer <b>Copy address</b>; send that amount and press the same button again. If the fee cannot be estimated, your wallet still opens and the card warns that the fee was not checked.</p>
            <p>A grey <b>Cancelled</b> card means you declined in your wallet; nothing was sent and no fee was charged.</p>
            <p>If you need help, press <b>Copy details</b> and send it with the <b>support code</b> shown on the card. It contains no keys or secrets.</p>
        `
    },
    {
        slug: 'treasury',
        title: 'Treasury',
        category: 'gov',
        keywords: 'treasury proposal beneficiary bond approval awards spend spends council motion referendum cap three fifths payout pay out check status expired refund runtime 392',
        body: `
            <p>The Treasury is an on-chain pot of PDEX, funded from transaction fees and slashed stake.</p>
            <p>Five tabs: <b>Overview, Open, Approved, History</b> and <b>Spends</b>. The first four list the treasury proposals made before runtime 392 by ID, proposer, beneficiary, requested PDEX, bond and status, so the record of past awards stays readable. <b>Spends</b> lists the approved spends waiting for a payout (see below).</p>
            <h3>Who can spend</h3>
            <p>Runtime 392 removed the old proposal call (and its bond). A spend is now created by <code>treasury.spend</code> or <code>treasury.spend_local</code>, and the chain checks the caller against a setting called <code>SpendOrigin</code>. On Polkadex it accepts two callers:</p>
            <ul>
                <li><b>A council motion</b> with Ayes from at least three fifths of all council seats (3 of 5 seats today), up to ${COUNCIL_SPEND_CAP_TEXT} per spend.</li>
                <li><b>A referendum</b>, with no cap. A larger spend can only come this way.</li>
            </ul>
            <p>The chain counts a motion's Ayes against all seats when the motion closes, so a motion tabled with a lower threshold than three fifths of the seats can pass its own vote and still fails as not allowed when it runs. Discuss funding ideas in <i>Discussions</i> first.</p>
            <h3>Proposing a spend</h3>
            <p>A council member can table a spend from the Treasury page with <b>Propose a spend</b>. Everyone sees it; it says why it is unavailable when no wallet is connected or the connected account holds no council seat (the seats are read live from the chain). Enter the beneficiary's Polkadex address (an address in another network's format is refused, even for the same key), the amount in PDEX and, if the payment should wait, a valid-from block after the current one (empty means claimable as soon as the motion runs). The threshold starts at, and cannot go below, three fifths of the seats (3 of 5 today), because a motion with fewer Ayes fails when it runs; it cannot be more than the number of seats. Above ${COUNCIL_SPEND_CAP_TEXT} the form stops: a spend that large needs a referendum.</p>
            <p><b>Review motion</b> shows the call decoded from the bytes your wallet will sign: <code>council.propose</code> with the threshold, wrapping <code>treasury.spend</code> with the amount in plancks, the beneficiary and the valid-from block. Your wallet is asked only after that; the fee is checked and the seats are read again first. Once the motion is in a block, the status card links its page, where members vote on it and close it (see <a href="/help/council-and-motions" class="item-link">Council &amp; motions</a>).</p>
            <p>A motion that closes with enough Ayes approves the spend but does not pay it: anyone can then claim it with <code>treasury.payout</code>, from its valid-from block until one payout period later (24 days), after which it expires.</p>
            <h3>Paying out a spend</h3>
            <p>The <b>Spends</b> tab reads the approved spends live from the chain: number, amount in PDEX, beneficiary, the block it is valid from and the block it expires at (each with an estimated date), its status, and what can be done now. Any connected wallet can do it; the beneficiary does not have to.</p>
            <ul>
                <li><b>Pay out</b> appears from the valid-from block until two blocks before the expiry block, and only while the treasury holds enough to cover the spend (its free balance less the existential deposit). It sends the PDEX from the treasury to the beneficiary in that same transaction. The submitter pays the network fee, and it is not refunded.</li>
                <li><b>Check status</b> appears once a spend is paid. It clears the paid spend from the list, and its fee is refunded. An expired spend that was never paid can be cleared the same way once its expiry block has passed.</li>
                <li>Otherwise the row says why: <i>Payable from block N</i> with its estimated date; <i>The treasury holds X PDEX, less than this spend</i>, since a payout the treasury cannot cover fails and the fee is kept; <i>Expires next block</i>, since a payout that lands one block late fails the same way; or <i>Expired: can no longer be paid</i>.</li>
            </ul>
            <p>Before your wallet is asked, the explorer reads the spend again and checks the fee; if the spend changed meanwhile (someone else paid it, or it expired) nothing is signed. The status card reports success only from the chain's own events (<code>Paid</code>, <code>SpendProcessed</code>), and the button stays held until the list has been read again. Cancelling an approved spend (<code>void_spend</code>) needs the treasury's reject origin, so it is not offered here.</p>
        `
    },
    {
        slug: 'discussions',
        title: 'Discussions',
        category: 'gov',
        keywords: 'discussions forum thread post sign in wallet signature edit link permalink copy link comment share closed referendum external proposal motion earlier discussion continued',
        body: `
            <p>Off-chain commentary on governance items lives at <code>/discussions</code>. Each thread is associated with a governance item so people can debate the merits before voting. Threads open automatically for every <b>public proposal</b>, <b>council motion</b>, the queued <b>external proposal</b> and every ongoing <b>referendum</b>; the <b>Kind</b> filter on the thread list picks one of them. The Democracy page has a <b>Discuss</b> link next to each of these, which opens the item's own page at its discussion board; the board there works exactly like the thread page (see <a href="/help/governance-item-pages" class="item-link">Governance item pages</a>).</p>
            <h3>Following an item through its stages</h3>
            <p>A proposal changes shape as it moves: a council motion can queue an external proposal, which later becomes a referendum, and a public proposal is tabled into a referendum. Each stage has its own thread, linked by the proposal's call hash. A thread page shows <b>Earlier discussion</b> (the stages before it) and <b>Continued in</b> (the stages after it), so the conversation can be followed end to end. The links only point; posts stay where they were written. The earlier stages' posts are also shown on the page, read-only, under an <b>Earlier discussion on ...</b> heading, and the <b>Discussion (1) + 2 earlier</b> button on an item page counts this item's own posts first and the earlier ones after the plus sign, so each number matches the messages listed.</p>
            <h3>Reading</h3>
            <p>No sign-in needed. Browse the thread list; click any thread for the per-thread view.</p>
            <h3>Posting</h3>
            <p>Connect your wallet (the <b>Connect Wallet</b> button at the top right, or <b>Connect a wallet to comment</b> under a thread), write your post and click <b>Post</b>. The first time an account posts, your wallet asks you to confirm it is you by signing a short message - no transaction, no fee - and the post goes out straight after. The resulting token is stored in this browser for that account only and lasts <b>7 days</b>; after that the next post asks for the signature again. Only the connected wallet is ever signed in: when you switch wallets or <b>Disconnect</b>, the previous sign-in is ended and removed, and the next post as the new (or the same) account asks for the signature again. Each post shows your address and a local-time timestamp. Posts can use simple Markdown (bold, italic, links, lists, quotes, code); the toolbar above the box inserts it for you and <b>Preview</b> shows the result. See <a href="/help/discussion-formatting" class="item-link">Formatting posts</a>.</p>
            <h3>Editing</h3>
            <p>While a thread is open, an <b>Edit</b> button appears on your own posts. Change the text, then <b>Save</b>. Edited posts carry an <i>edited</i> tag; hover it for the time of the last edit. Closed threads cannot be edited.</p>
            <h3>Linking to a comment</h3>
            <p>Every post has a <b>Copy link</b> button. It copies a direct link of the form <code>/discussions/&lt;thread&gt;?post=&lt;number&gt;</code>; anyone who opens it lands on the thread with that comment scrolled into view and highlighted. If the comment is no longer there, the thread still opens with a short note saying so.</p>
            <h3>Closed threads</h3>
            <p>A thread locks when its stage ends: a public proposal is tabled as a referendum, a motion concludes, the external proposal leaves the queue (usually launched as a referendum), or a referendum ends (the reason says whether it passed or failed). Its posts stay readable in the thread list at <code>/discussions</code> (filter by <b>Closed</b>), and its <b>Continued in</b> link leads to the next stage.</p>
        `
    },
    {
        slug: 'discussion-formatting',
        title: 'Formatting posts',
        category: 'gov',
        keywords: 'markdown formatting bold italic link list quote code preview toolbar discussion post comment',
        body: `
            <p>Discussion posts support a small, safe set of Markdown. Type it yourself or use the toolbar above the post box; <b>Preview</b> shows the post exactly as it will appear. The 4,000-character limit counts what you type, including the Markdown.</p>
            <ul>
                <li><code>**bold**</code> (Ctrl/Cmd+B) shows <b>bold</b>; <code>*italic*</code> (Ctrl/Cmd+I) shows <i>italic</i>; <code>~~struck~~</code> shows <s>struck</s>.</li>
                <li><code>[text](https://example.com)</code> (Ctrl/Cmd+K) is a link.</li>
                <li>Lines starting <code>- </code> or <code>1. </code> are a list; indent two spaces for one nested level.</li>
                <li>Lines starting <code>&gt; </code> are a quote.</li>
                <li><code>&#96;code&#96;</code> inline, or a block between two <code>&#96;&#96;&#96;</code> lines, is shown exactly as typed.</li>
                <li><code># Heading</code> and <code>## Smaller heading</code> start a section; <code>---</code> on its own line is a dividing line.</li>
            </ul>
            <p>A web address on its own becomes a link. Links to this explorer open in place; other sites open in a new tab, and hovering one shows where it goes. Only <code>https://</code>, <code>http://</code>, <code>mailto:</code> and explorer paths such as <code>/account/...</code> become links; anything else stays plain text. HTML is shown as typed, and images appear as a link to the picture. Simple tables with <code>|</code> columns work too.</p>
        `
    },
    {
        slug: 'analytics',
        title: 'Network analytics',
        category: 'tools',
        keywords: 'analytics dashboard kpi charts treasury price daily transactions active addresses',
        body: `
            <p>The Analytics page at <code>/analytics</code> is the bird's-eye view of the chain, useful for monitoring health or spotting anomalies. Click the date-range pills (Last 7d / 30d / 90d / Year) to change the window.</p>
            <h3>KPI strip</h3>
            <ul>
                <li><b>Indexed blocks.</b> How many blocks we have indexed vs. chain head.</li>
                <li><b>Indexed transactions.</b> Count of balances transfers held in the local transaction index.</li>
                <li><b>Validators.</b> Active / total registered (with current era).</li>
                <li><b>Nominators.</b> Active / total.</li>
                <li><b>Total staked.</b> Total bonded PDEX (with % of issuance).</li>
                <li><b>Total issuance.</b> Current supply.</li>
            </ul>
            <h3>Charts</h3>
            <p>Six time-series charts: daily transactions, daily PDEX volume, daily active addresses, daily blocks produced, PDEX/USD, and cumulative treasury awards.</p>
        `
    },
    {
        slug: 'watchlist',
        title: 'Watchlist',
        category: 'tools',
        keywords: 'watchlist star bookmark favourite address validator proposal referendum',
        body: `
            <p>The Watchlist is your private bookmark folder. Star anything that matters (an address, a validator, a referendum, a treasury proposal) and it shows up at <code>/watchlist</code>.</p>
            <p>The data lives entirely in your browser (<code>pdex_watchlist_v1</code>); no server-side personal storage. There's no cross-device sync, by design.</p>
            <h3>What you can star</h3>
            <p>Addresses, validators, referenda, council motions, treasury proposals, public proposals, blocks. Anywhere a star icon appears, click to toggle.</p>
            <p>On the Watchlist page, items are grouped by kind. Each shows its label, the date you starred it, and a star icon to unstar. A <b>Clear all</b> button at the top wipes the list.</p>
        `
    },
    {
        slug: 'community-labels',
        title: 'Community labels',
        category: 'tools',
        keywords: 'labels community vote report veto signed identity address suggest',
        body: `
            <p>Community labels turn anonymous addresses into named entities through community consensus. Anyone with a wallet can suggest a label; everyone votes; the address owner has veto power. The highest-scored label is shown everywhere that address appears.</p>
            <h3>Posting a label</h3>
            <ol class="help-steps">
                <li>Connect a wallet.</li>
                <li>Go to the Account Details page of the address.</li>
                <li>In the Labels panel, click <b>Sign in with wallet</b>. Your wallet signs a short challenge: no transaction, just a signature. The token persists for 7 days.</li>
                <li>Type your label (max 64 chars) and click <b>Suggest</b> (or <b>Set label</b> if you own the address).</li>
            </ol>
            <h3>Voting, reporting, veto</h3>
            <ul>
                <li><b>Up/down chevrons.</b> Vote any non-self label. The viewer's own vote is highlighted.</li>
                <li><b>Report.</b> Flag inappropriate labels. At ≥3 distinct reporters the label is auto-hidden.</li>
                <li><b>Veto.</b> For the address owner only. Hides a label they don't want associated with their account.</li>
            </ul>
            <div class="help-callout">
                <b>Rate limit.</b> Each wallet can post at most one label-related write per 60 seconds, to prevent spam.
            </div>
        `
    },
    {
        slug: 'privacy',
        title: 'Privacy & data handling',
        category: 'tools',
        keywords: 'privacy gdpr data storage cookies localstorage rights tracking analytics',
        body: `
            <p>Short version: we don't track you, we don't set cookies, we don't run third-party analytics. The full <b>Privacy Policy</b> lives at <code>/privacy</code>; the localStorage inventory at <code>/cookies</code>.</p>
            <h3>What we store about you</h3>
            <ul>
                <li><b>On-chain data.</b> Already public. We index it, we don't own it.</li>
                <li><b>Local storage</b>: a handful of <code>pdex_*</code> keys on your device only (wallet address, watchlist, label session, tour-seen flag, banner dismissal, APR period, stake picker filters). Never sent to us.</li>
                <li><b>Server logs.</b> Standard web-server logs (IP, user-agent, URL, response, timestamp). 30-day retention.</li>
            </ul>
            <h3>What we do NOT do</h3>
            <p>No Google Analytics, no Mixpanel, no Segment, no advertising scripts, no third-party JavaScript. Every script the explorer loads runs from <code>explorer.polkadex.ee</code>.</p>
            <h3>Your rights</h3>
            <p>Under GDPR, UK GDPR, and CCPA you can request access, correction, and deletion. The <b>Reset saved data</b> button on <code>/cookies</code> removes only the <code>pdex_</code> keys and <code>pdex-pager-v1</code>. To remove everything, clear this site's data in your browser. To delete community labels, discussions, or vote rows you authored, message us with the wallet that signed them.</p>
        `
    },
    {
        slug: 'troubleshooting',
        title: 'Troubleshooting & FAQ',
        category: 'reference',
        keywords: 'troubleshoot faq help error problem issue fix',
        body: `
            <h3>"Why is my balance different here from in my wallet extension?"</h3>
            <p>They should match within a block. If they don't, the explorer is likely a few blocks behind chain head while the indexer backfills. Refresh after a minute or two.</p>
            <h3>"I sent a transaction but I cannot find it."</h3>
            <p>Wait two blocks (about 12 seconds). Or use the transaction hash in the global search bar. Don't try to construct the URL by hand.</p>
            <h3>"The Pay out button is disabled."</h3>
            <p>You have no unclaimed reward entries. Either you're not nominating, or someone else has already triggered the payout on your behalf.</p>
            <h3>"Why is realized APR different from the chain's theoretical APR?"</h3>
            <p>Theoretical APR is a target; realized is what you actually got after commission and active-era variability. Realized is usually a few percentage points lower.</p>
            <h3>"I see a 503 'Connecting to Polkadex node…' message."</h3>
            <p>Our backend lost its WebSocket connection to the chain RPC. It auto-reconnects within seconds. Click the Retry button. If it persists, try again later.</p>
            <h3>"How do I delete a label I posted by mistake?"</h3>
            <p>Open the address's account-details page. In the Labels panel, your own label has a <b>Remove mine</b> button. Sign in with the same wallet first if you posted from another device.</p>
        `
    },
    {
        slug: 'brand-kit',
        title: 'Brand kit',
        category: 'reference',
        keywords: 'brand kit colours colors palette typography logo design tokens identity',
        body: `
            <p class="lead">A quick-reference cheatsheet for the explorer's visual identity: colours, typography, logo usage, iconography, spacing tokens, and voice rules.</p>
            <p>The interactive version lives at <a href="/brand" class="item-link"><b>/brand</b></a>. Click any colour swatch on that page to copy its hex value. Tokens are read live from the CSS, so the page always reflects what the site is rendering.</p>
            <p>A markdown reference for engineering and design pairing lives at <code>BRAND.md</code> in the repo root.</p>
            <h3>Quick facts</h3>
            <ul>
                <li><b>Primary colour</b> is Polkadex pink <code>#E6007A</code>, reserved for the most important call to action on each screen.</li>
                <li><b>Secondary colour</b> is accent green <code>#00E676</code>, for successful actions and positive metrics.</li>
                <li><b>Typeface</b> is Inter (300/400/500/600/700), self-hosted from this origin (no Google Fonts request). Monospace stack is <code>Courier New, monospace</code> for addresses, hashes, and URLs.</li>
                <li><b>Icons</b> come from Boxicons 2.1.4, used via the <code>bx-*</code> class system.</li>
            </ul>
            <div class="help-callout">
                <b>Source of truth.</b> When the brand evolves, edit the <code>:root</code> block in <code>styles.css</code> and the <code>BRAND.md</code> file together. The <a href="/brand" class="item-link">/brand</a> page reads from CSS at render time so it stays in sync automatically.
            </div>
        `
    },
    {
        slug: 'governance-calendar',
        title: 'Governance calendar',
        category: 'gov',
        keywords: 'calendar governance referendum referenda motion treasury proposal schedule timeline',
        body: `
            <p class="lead">The Governance Calendar at <a href="/calendar" class="item-link"><b>/calendar</b></a> gives you a single view of every active and recent on-chain governance event: democracy referenda, council motions, and treasury proposals, with their tabled dates, voting end times, and current status.</p>
            <h3>What you'll see</h3>
            <ul>
                <li><b>Active events</b> float to the top with a live "X days Y hours left" countdown until voting closes.</li>
                <li><b>Recent activity</b> is sorted by most recently resolved.</li>
                <li><b>Filter pills</b> let you narrow to just referenda, motions, or treasury proposals.</li>
                <li><b>List vs Month view</b>: list view is sortable, paginated, and filterable by text. Month view is a 7-column grid with coloured dots per event. Click a dot to open that proposal.</li>
            </ul>
            <h3>How end times are calculated</h3>
            <p>For events with a known wall-clock end timestamp (treasury, motions), we display that directly. For referenda that end at a future block, we estimate using the current chain head and Polkadex's ~12-second block time. Estimates drift by a few minutes over a 7-day voting period, close enough to plan around.</p>
            <h3>Related</h3>
            <p>For per-pallet detail, see the <a href="/democracy" class="item-link"><b>Democracy</b></a>, <a href="/council" class="item-link"><b>Council</b></a>, and <a href="/treasury" class="item-link"><b>Treasury</b></a> pages. The calendar is a roll-up of those.</p>
        `
    },
    {
        slug: 'price-chart',
        title: 'PDEX price chart',
        category: 'tools',
        keywords: 'price chart pdex history graph coinmarketcap cmc usd usdt 7 day 30 day 90 day all-time',
        body: `
            <p class="lead">A full-screen view of the PDEX/USD price, reached by clicking the price in the bottom-left corner of the sidebar.</p>
            <h3>What you see</h3>
            <p>The current PDEX price and 24-hour percent change sit at the top of the page, with a line chart showing the selected period below and high/low/volume/period-change stats underneath.</p>
            <h3>Choosing a time period</h3>
            <p>Pick from <strong>7D · 30D · 90D · 1Y · ALL</strong> with the pills above the chart. Your choice is remembered between visits via a small <code>pdex_price_period</code> entry in your browser's local storage (no cookies, never sent to our server; see <a href="/cookies" class="item-link">/cookies</a>).</p>
            <h3>Where the data comes from</h3>
            <p>Live price polls come from <strong>CoinGecko</strong>, which aggregates PDEX across its real markets. No API key required. (CoinMarketCap can be added as an extra source with a key.) Historical PDEX/USDT data going back to PDEX's first trading day in March 2022 is retained on disk, so the chart stays a single continuous series.</p>
            <h3>Closing</h3>
            <p>Click the <strong>×</strong> in the top-right of the chart page to return to wherever you were before opening it.</p>
        `
    },
    {
        slug: 'email-alerts',
        title: 'Email alerts',
        category: 'gov',
        keywords: 'email alerts subscription notification referendum proposal closing reminder unsubscribe',
        body: `
            <p class="lead">Get a short email when on-chain events happen on Polkadex: new referenda, public proposals, 24-hour voting reminders, and more. Double opt-in, one-click unsubscribe.</p>
            <h3>How to subscribe</h3>
            <p>Open the subscribe form from any of three places:</p>
            <ul>
                <li>The <strong>Email alerts</strong> button on the homepage banner when a new referendum is announced.</li>
                <li>The button at the top of the <a href="/calendar" class="item-link">Governance Calendar</a>.</li>
                <li>The button at the top of the <a href="/democracy" class="item-link">Democracy</a> page.</li>
            </ul>
            <p>Enter your email, pick which events you want, and submit. We'll send a one-time confirmation link. Click it once and you're set.</p>
            <h3>What you can subscribe to</h3>
            <p><strong>Governance:</strong> new referendum opens for voting · new public proposal tabled · 24-hour reminder before a referendum closes · referendum result (passed/failed) · treasury proposal activity · council motion activity.</p>
            <p><strong>Network milestones:</strong> runtime upgrade · era boundary summary · chain stalled alert. These are off by default. Most people only want the governance events.</p>
            <h3>Unsubscribe and preferences</h3>
            <p>Every alert email has two links in its footer. <strong>Manage preferences</strong> opens a page where you can tick and untick any of the nine alert types above and save. No login or wallet needed, because the link itself identifies you. <strong>Unsubscribe</strong> stops everything.</p>
            <p>Both links are personal to you, so treat them like a password: anyone who has the URL can change your alert settings. Neither is indexed by search engines. If you lose them, the footer of any later alert email has a fresh copy.</p>
            <p>Confirming a subscription and unsubscribing both ask you to click a button on the page rather than acting on the link itself. That is deliberate, so a corporate mail scanner following links in your inbox can't opt you in or out without you.</p>
            <h3>Privacy and data handling</h3>
            <p>Your email address is stored only to deliver the alerts you've selected. We don't sell it, hand it to other services, or use it for marketing. The <a href="/privacy" class="item-link">privacy policy</a> has the full details. We use a transactional email provider (Postmark) for delivery. They see the email content but only to send it.</p>
        `
    },
    {
        slug: 'governance-notifications',
        title: 'New-event notifications',
        category: 'gov',
        keywords: 'notification banner toast new referendum proposal alert announcement',
        body: `
            <p class="lead">The explorer surfaces new democracy events so you don't have to manually check every visit. Notifications fire when a referendum is tabled or a new public proposal is submitted on-chain.</p>
            <h3>Where you'll see them</h3>
            <ul>
                <li><b>Homepage banner</b>: a coloured row at the top of the dashboard with the event ID and a View button. Persists until you click the ✕ close button or visit the event's page.</li>
                <li><b>Toast notification</b>: a brief popup in the bottom-right when the explorer's poller first detects a new event while you're browsing. Auto-dismisses after 6 seconds; click to open, ✕ to dismiss early.</li>
            </ul>
            <h3>How "new" is decided</h3>
            <p>The explorer keeps the highest referendum and proposal index you've previously seen in your browser's local storage. When the on-chain index is higher, you get a banner. Closing the banner stops THIS index from popping up again; a later event still triggers a fresh banner.</p>
            <p>Visiting the <a href="/calendar" class="item-link">Calendar</a> page also marks events as "seen", which is useful if you've reviewed today's governance and want to start fresh.</p>
            <h3>Privacy</h3>
            <p>The poll runs every 60 seconds against <code>/api/governance/latest</code> and only reads public on-chain state. No tracking. The "last seen" indices live in your browser and are documented at <a href="/cookies" class="item-link">/cookies</a>.</p>
        `
    },
    {
        slug: 'glossary',
        title: 'Glossary',
        category: 'reference',
        keywords: 'glossary terminology terms definitions',
        body: `
            <dl class="help-glossary">
                <dt>era</dt><dd>A scheduling unit on Polkadex (~24 hours). Validator rewards are computed and paid per era.</dd>
                <dt>validator</dt><dd>A node that authors and verifies blocks. Earns rewards proportional to (own + nominated) stake, minus commission.</dd>
                <dt>nominator</dt><dd>A PDEX holder who delegates stake to validators.</dd>
                <dt>bonded</dt><dd>PDEX set aside for staking; unspendable until withdrawn after the unbonding period.</dd>
                <dt>slash</dt><dd>Penalty deducted from a misbehaving validator and its nominators.</dd>
                <dt>referendum</dt><dd>A public on-chain vote that, when approved, dispatches a runtime call automatically.</dd>
                <dt>conviction</dt><dd>Multiplier on your referendum vote. Higher conviction = more weight + longer lock.</dd>
                <dt>motion</dt><dd>A council-collective proposal. Approved motions dispatch their underlying call on chain.</dd>
                <dt>council</dt><dd>Elected body of PDEX holders that can fast-track proposals and manage treasury approvals.</dd>
                <dt>treasury</dt><dd>On-chain PDEX pot funded from fees + slashes; spendable by community proposals.</dd>
                <dt>commission</dt><dd>The fraction of rewards a validator keeps before distributing the rest to its nominators.</dd>
                <dt>payout</dt><dd>On-chain claim that distributes era rewards. Anyone can trigger it.</dd>
                <dt>extrinsic</dt><dd>A signed or unsigned transaction that mutates chain state.</dd>
                <dt>event</dt><dd>A side-effect emitted by a pallet during block execution.</dd>
                <dt>pallet</dt><dd>A self-contained runtime module: staking, democracy, treasury, etc.</dd>
                <dt>SS58</dt><dd>Substrate's address encoding. Polkadex uses prefix 88; addresses start with "e".</dd>
                <dt>proxy</dt><dd>Delegated signer for another account, optionally restricted to a subset of calls.</dd>
                <dt>multisig</dt><dd>Deterministic address derived from signers + threshold. Calls need threshold-of-N approvals.</dd>
                <dt>existential deposit</dt><dd>The minimum balance the chain insists an account hold to exist.</dd>
                <dt>utility.batch</dt><dd>A call that bundles N other calls into one signed transaction.</dd>
                <dt>unbonding period</dt><dd>Cool-down (28 days) between requesting unbonded PDEX and being able to withdraw it.</dd>
                <dt>chain reorg</dt><dd>When the chain replaces a recent block with a different one. The explorer's recovery card handles small reorgs transparently.</dd>
            </dl>
        `
    },
];

// Topics that carry a feature flag ({ flag: 'validate' }) are shown only while
// that flag is on (flags: { validate: true }).
export function visibleHelpTopics(topics, flags = {}) {
    return topics.filter(t => !t.flag || !!flags[t.flag]);
}
