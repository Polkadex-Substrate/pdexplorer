# Generic transaction review and signing (PAR-03)

Issue [#118](https://github.com/Polkadex-Substrate/pdexplorer/issues/118) supplies reusable review and submission components for the [PAR-05 workspace (#120)](https://github.com/Polkadex-Substrate/pdexplorer/issues/120). In Runtime & RPC, choose a pallet and method, edit the arguments, then encode. Select a signing account and review the exact transaction before opening the wallet. A connected signer can act through a verified proxy or a saved multisig.

Drafts use explicit tab storage. A shared fragment includes the call bytes, genesis, spec, transaction version and metadata fingerprint. All arguments are visible to recipients. Loading a draft restores editable inputs and requires fresh encoding and review. It never selects a wallet or approves a transaction.

Unsigned mode checks the exact extrinsic with the live runtime’s external transaction validator before showing review and again before sending. Validation failure or an unavailable runtime API prevents submission. A successful check does not guarantee execution.

## Integration contract

`prepareCallReview({ api, signer, callHex, origin })` decodes canonical call bytes with the selected registry, checks the reviewed signed-origin policy, obtains live authority and fee information, and returns `{ tx, model, revalidate }`. `model` is immutable and includes the full reviewed call, submitted wrapper bytes, signer, execution account, fee, multisig approval deposit and explicit limits on other deposit estimates.

Supported origin descriptors:

| Kind | Descriptor | Live checks |
| --- | --- | --- |
| Direct | `{ kind: 'direct' }` | Mainnet identity, metadata/callable API and reviewed signed-origin policy; utility children checked recursively |
| Recovered | `{ kind: 'recovered', lost }` | Recovery.Proxy maps the fee payer to this recovered account through broadcast. The inner call must pass the normal signed-origin policy. |
| Proxy | `{ kind: 'proxy', real, type }` | Matching delegate, forced proxy type, immediate or announced execution and the runtime proxy filters, including nested utility children |
| Multisig | `{ kind: 'multisig', multisig, mode: 'initiate' \| 'approve' }` | Existing `prepareMultisig`: derived account/signers, threshold, live pending state, timepoint, approvals, deposit and weight |

For a delayed proxy, encode the call in Runtime & RPC, select Proxy, then Announce call. Check the hash and the delegate's reserve. Reuse the same call with Execute announced call after the delay. The delegate can withdraw it. The proxied account can reject it by entering the delegate. Both actions verify the hash even after revocation. An announcement or cancellation never proves execution. Execution requires a successful ProxyExecuted event.

For direct maintenance, select Proxy as the pallet and encode remove_proxies or poke_deposit. Removal requires a second acknowledgement. Review rechecks the current reserves and delegations before sending.

Raw proxy/multisig wrappers, hash-only proposals, privileged/unverified calls and collective proposal/close execution require their dedicated workflows. Encoding remains available for those calls. Generic review does not infer authorization from metadata. It refuses calls whose argument display would be truncated.

`submitReviewedCall({ getContext, callHex, origin, signer, confirm, show, onOutcome, button?, signal?, timeoutMs? })` reuses `trackSignedTx`. Provide the existing resolved injected/WalletConnect signer; do not open another wallet session. `getContext()` must return:

```js
{
  api, address, revision, source,
  callHex, origin,
  assetId: null,
  metadataHash: verifiedMetadataHashOrNull,
  error: capabilitySession.error()
}
```

`revision` must change whenever the wallet/source, draft or origin changes, including a switch away and back. Abort the supplied signal on route leave or review cancellation. The service also detects disconnect/reconnect and rechecks the node's runtime version, nonce, mortal-era expiry and era birth-block hash. If the wallet needs metadata-hash mode, supply its verified hash up front so that mode is part of the approval. The built-in WalletConnect adapter provides its metadata hash to review and checks it again before requesting a signature.

## Signing options

Open Signing options after encoding. Automatic settings use the pool-aware next nonce, a mortal transaction, zero tip and PDEX fees. A higher nonce waits for earlier transactions. Review shows the expiry block. Options reset on account or runtime changes and stay out of shared links and saved calls.

Set `signing` on the review context with decimal strings for `nonce`, `period` (blocks), `tip` (base units) and `asset` (asset ID). Empty fields use defaults. The UI takes tips in PDEX with up to 12 decimals. On spec 394, ChargeAssetTxPayment uses Option<NativeOrWithId<u128>>. Discover pairs with Native via AssetConversion.Pools. The runtime exact-output quote includes the swap fee and covers the outer transaction fee plus tip. Review identifies the asset by ID and reports raw units. Insufficient transferable funds or an unavailable quote prevent submission. The conversion price is checked again through broadcast but can change before inclusion. The extension signs the currency, not a maximum price.

A replacement uses the pending nonce, a higher reviewed tip and PDEX fees. Changing the fee asset invalidates approval.

Approval occurs inside the real `signPayload` boundary, after the API chooses nonce and mortality and before the wallet is asked. `confirm(review, { signal })` must return exactly `true` for approval. The ready-made inline panel is:

```js
confirm: (review, { signal }) => confirmCallReview(reviewRoot, review, { signal })
```

The panel shows the nested call, full inner/outer bytes, both accounts, fee, approval deposit, other deposit uncertainty and payload identity. It requires acknowledgement, supports keyboard submit/Escape/cancel, cancels an older review when replaced, and restores focus. A production workspace must supply a status renderer through `show(model)` and handle preparation failures from the returned `error`.

After confirmation, after the wallet returns, and immediately before broadcast, the service revalidates the request. Returned signed transactions must exactly match all approved fields and pass cryptographic signature verification; signature-only and raw-only replies are verified against the same payload. The existing wallet `update` relay and call-alteration protections remain in place. A changed fee estimate requires another review.

## Outcome contract and limits

The submission promise's return value is **not execution evidence**. Consume `onOutcome(model)` as tracking continues. `model.stage` describes signing/inclusion/finality; `model.execution`, when present, separately records outer dispatch and `executed`, `approved`, `failed` or `unverified` inner execution. A finalized multisig approval is still an approval. A missing proxy/multisig/batch result remains unverified. Failures never assert that all earlier batch effects were rolled back. Unknown timeout and nonce-only outcomes retain the existing neutral tracker states. A request deadline after broadcast starts reports waiting/unknown; it cannot prove that nothing was sent. A late wallet reply after an earlier signing deadline is discarded.

The fee is an estimate. The multisig deposit is checked live; arbitrary inner-call deposits, holds and locks are explicitly not estimated. Runtime dispatch conditions still apply. Public queue, origin-selection UI, route integration and post-action refresh belong to #120/#123 and the respective action workflows.

## Validation and provenance

Tests use real spec 394 registries/Submittable codecs, an in-memory author RPC and local development signing keys. They do not broadcast to a real chain. Injected signature-only/full-transaction/raw paths, WalletConnect metadata-hash mode, direct/proxy/multisig origins, stale approvals, scoped events, finality and DOM/keyboard/error states are covered.

The [read-only capture](runtime/mainnet-par03-2026-12-02.json) at finalized block **13,586,025**, captured **2026-12-02T21:28:22.376Z**, reconfirms mainnet spec **394**, transaction version **3**, with metadata byte-identical to the committed fixture. Runtime upgrades require another capture.

```sh
node --test test/call-review*.test.js test/reviewed-call*.test.js
npm test
npm run build
```

Strict TDD evidence is recorded in the implementation PR. Browser/device validation is separate from DOM/CSS checks: physical phone and Nova acceptance remain #165/#166.

## Utility batches

Choose Utility and select a batch method. Add typed calls or import call-only hex or version 1 JSON using the current metadata. Move and remove controls update the order. Any change invalidates the previous encoding.

- **batch** stops on the first dispatch error. Earlier calls may have taken effect.
- **batchAll** rolls back the group on a dispatch error. A nested call may itself report inner errors while returning success.
- **forceBatch** continues after errors.

The review shows the fee and weight for the submitted transaction, including any wrapper, and separate standalone estimates for comparison. The signer pays the wrapper fee. A multisig approval may defer execution until another approval.

Item paths start at 1. For example, 2.1 is the first call inside the second group. Results come from the ordered utility events of this extrinsic. Partial, interrupted and failed batches never gain a success label from outer dispatch alone. Missing or ambiguous evidence leaves individual results unverified.

## Transaction activity

In Runtime & RPC, expand **Transaction activity**. The list covers the generic composer. The browser keeps up to 50 references with public hashes, an account, the mainnet genesis, nonce, tip and outcome information. The history excludes signatures, wallet responses and raw call arguments. **Save draft** separately keeps the editable call in this tab.

On return, the page checks up to five recent unresolved hashes against the chain and follows up to 200 new finalized blocks for pending references. Check status retries a read. A missing hash or nonce change cannot prove execution. Multisig approval is distinct from dispatch. Forgetting a reference does not cancel a transaction.

To retry a failed transaction, encode the same call, select the original origin and request a new review. Replacement of a pending signed transaction requires its exact wrapper and nonce, the same signer, a higher tip in planck and a fresh fee check. A node that cannot confirm the pending transaction cannot authorize replacement. Neither action signs or sends automatically.
