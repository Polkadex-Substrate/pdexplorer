# Parity acceptance and release checklist

Delivery: [PAR-04 / #119](https://github.com/Polkadex-Substrate/pdexplorer/issues/119).
Scope: [PAR-01 matrix](mainnet-parity.md), [delivery tracker #115](https://github.com/Polkadex-Substrate/pdexplorer/issues/115).

The [acceptance contract](parity-acceptance.json) mirrors every one of the 46 routes
and 20 account features in PAR-01. Its baseline is bound to the committed mainnet
metadata by genesis, spec version and SHA-256. This is deterministic recorded
metadata, not a fresh RPC or mainnet transaction test.

`npm run check:parity` checks completeness, statuses, issue links, fixture identity,
repository-local test paths and reciprocal workflow links. It does **not** run the
tests or certify their results. CI separately runs the Node suite, production build,
mutation harnesses and four Playwright projects. Existing CI gates remain intact.
Repository branch protection must require the relevant checks; this change does
not modify GitHub settings.

## Coverage boundaries

| Coverage | Meaning |
| --- | --- |
| `pending` | Work remains; runtime-dependent and product-decision items are still explicit. |
| `legacy` | Existing delivered behavior with Node tests, not yet migrated to public browser acceptance. Only wallet connection, native transfers and multisig execution may use this fixed baseline exception. They remain release evidence gaps. |
| `foundation` | Shared component/service coverage. It does not establish a delivered public route. |
| `public` | A delivered public workflow with linked Node and browser tests. Newly implemented features must use this coverage. |

The current browser fixture mounts production components with the production
stylesheet, without the explorer shell. It is a test-only build under `outputs/`,
excluded from the normal production build. It has no RPC connection, signer or
wallet. External HTTP, WebSockets and service workers are blocked in Playwright.
The Node runner creates review models using the real submission service and
in-memory mainnet codecs, declining every review before signing.

| Workflow | Deterministic acceptance | Browser scope |
| --- | --- | --- |
| `scale-editor` | Real SCALE metadata, invalid fields, encoded byte round trips, draft invalidation, Runtime & RPC mounting/cleanup | Exact encoding/copy, field errors, stale runtime, 320/375/1280 px layout |
| `reviewed-call` | Direct/proxy/multisig authority; injected payload/raw and WalletConnect replies; account/session/runtime/nonce/fee changes; rejection and expiry; scoped inner failure and finality; approval distinct from execution | Real models for each origin, exact call/wrapper bytes, acknowledgement, keyboard approval/cancel/Escape, focus return, invalidation, 200% text, automated accessibility checks |

The browser fixture does not prove wallet-extension, public transaction-route,
Nova, physical-phone or screen-reader behavior. Runtime & RPC mounts the shared composer and review
from [#120](https://github.com/Polkadex-Substrate/pdexplorer/issues/120).
See the [device checklist](parity-accessibility.md) for pending acceptance. Wallet
and signing behavior is covered by the existing Node suites linked in the contract;
those run actual codecs/Submittables against in-memory RPC with development keys.
No automated acceptance test submits a real-chain transaction.

## Run acceptance

Use Node 22 and the lockfile:

```sh
npm ci
npm run check:parity
node --experimental-sqlite --test test/parity-*.test.js test/call-review*.test.js test/reviewed-call*.test.js test/scale-*.test.js test/walletconnect-signature.test.js
npm test
npm run build
npx playwright install --with-deps chromium firefox webkit
npm run test:parity:browser
```

Projects: `desktop-chromium`, `desktop-firefox`, `mobile-webkit-375` and
`mobile-webkit-320`. A failed browser download/launch is a blocked run, never a
passing check. `--list` only discovers tests. CI retains HTML reports, failure
screenshots and traces for 14 days, named with the project and commit. Copy evidence
needed for a later release to durable issue/PR attachments before artifacts expire.
Reports and traces stay under `test/browser-artifacts/report` and `test/browser-artifacts/results`,
so generated third-party report assets do not enter the source UX guards.
Axe checks cannot replace a screen reader or a physical-device pass.

For each future parity delivery:

1. Set the risk level and test as [AGENTS.md](../AGENTS.md) requires for it. For MONEY
   work, record a meaningful failing test **before** behavior changes; implement and
   refactor with it green. Include commands, assertion failure and results in the PR.
2. Update PAR-01 and this contract together. Retain unresolved rows and issue links.
3. Add a workflow with its baseline fixture, reciprocal feature links, Node tests
   and browser specs. Test the actual public route before claiming `public` coverage.
4. Signing workflows cover every listed origin, both wallet sources, account/runtime
   changes, rejection, dispatch failure, finality and approval versus execution.
   Explain any workflow-specific authority restriction in its issue/PR.
5. Run focused/integration tests, the full suite, build and browser projects. Keep
   mutation checks required. Record blocked checks precisely; do not close a ticket
   or mark its project item Done based on a partial pass.

## Release evidence

Copy [the report template](parity-release-template.json) to an untracked location.
Set `commit` to the exact checkout SHA from `git rev-parse HEAD`. For each check,
record `passed` only after reading the report and supply an accessible report link
or retained file reference. `workflows` must list every current workflow; `unresolved`
must list every incomplete feature, including the three legacy browser-coverage
gaps. This records a scoped release, not a claim of full Polkadot.js parity.

```sh
npm run check:parity -- --release /path/to/release-evidence.json
```

The release command refuses missing/pending checks, missing evidence, mismatched
commits, omitted workflows or omitted unresolved scope. Reports are operator
attestations, not cryptographically verified CI results: reviewers must verify the
linked runs and their commit. Rerun checks when the release commit changes. Retain
all unresolved scope when copying the template after later deliveries.

| Check | Required evidence |
| --- | --- |
| `tests`, `build`, `mutation` | Full successful CI logs on the candidate commit; existing mutation aggregate gate |
| `desktop-chromium`, `desktop-firefox` | Successful Playwright reports at 1280 px |
| `mobile-webkit` | Successful reports for **both** 320 and 375 px projects |
| `keyboard` | Tab/Shift+Tab through enabled public workflows; visible focus, labels, error recovery, Escape and focus return |
| `screen-reader` | Named browser/OS/reader and version; headings, form labels, required/invalid fields, live statuses, review order, approval/execution wording |
| `phone` | Physical 320/375 px checks at default/large text; Home, My Account, Stake, Validators, Treasury, Democracy and each new public route; no clipped actions or sideways scrolling. Track #165. |
| `nova` | iOS/Android Nova injected connection, wallet switching, WalletConnect fallback and operator-authorized testnet signing; record versions and transaction references. Track #166. |

[#164](https://github.com/Polkadex-Substrate/pdexplorer/issues/164),
[#165](https://github.com/Polkadex-Substrate/pdexplorer/issues/165) and
[#166](https://github.com/Polkadex-Substrate/pdexplorer/issues/166) remain pending
manual verification. No screen-reader, physical-phone or Nova result is supplied
by this sprint. Confirm runtime freshness using PAR-01's read-only capture process
before release; a matching fixture does not authorize transaction signing.
