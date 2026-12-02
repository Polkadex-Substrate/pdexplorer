# Typed call argument editors (PAR-02)

Issue: [#117](https://github.com/Polkadex-Substrate/pdexplorer/issues/117).
Built on PAR-01, merged in [#162](https://github.com/Polkadex-Substrate/pdexplorer/pull/162).

## Use the preview

1. Open **Runtime & RPC** and scroll to **Encode a call**.
2. Wait for the mainnet connection, then choose a pallet and call.
3. Fill its argument fields. Amounts are whole numbers in raw chain units, not formatted PDEX. Byte fields explicitly select **hex** or **text**; changing the format clears the old value.
4. Use **Some** to enter an optional value, select an enum variant, or **Add item** for a list. Nested calls have their own pallet and call selectors.
5. Select **Encode call** (or submit the form with the keyboard). Correct any labelled field errors, then select **Copy call data**.

This workspace only encodes and copies bytes. It never asks for a wallet, signs or submits. Some calls require privileged origins; an encoded call is not execution authorization. Generic review and signing remain in [#118](https://github.com/Polkadex-Substrate/pdexplorer/issues/118) and the transaction workspace in [#120](https://github.com/Polkadex-Substrate/pdexplorer/issues/120).

The preview uses the connected **current** runtime, independently of the historical block input in the runtime-version card. Any argument/call change clears the previous output. A different registry, metadata, genesis or runtime version discards the draft; reconnect/load the runtime and enter it again. Copy and encode recheck the context synchronously, as well as responding immediately to capability/connection events.

## Reuse the components

- `lib/scale-params.js`: `scaleCalls(registry)` enumerates calls and portable field IDs. `scaleType(registry, id)` describes one level without recursively expanding RuntimeCall. `scaleDefault`, `encodeScaleValue` and `encodeScaleCall` share explicit draft representations and field paths.
- `lib/scale-params-view.js`: `mountScaleFields(root, { registry, fields, value?, onChange? })` renders native labelled inputs, selects and fieldsets. Its handle exposes `value()`, `showErrors(errors)` and `destroy()`.
- `lib/scale-call-view.js`: read-only workspace, supplied `getContext()` and `watch(refresh)` for capability/connection events; it never polls. The host must supply its verified runtime identity and any capability error. The host registers `destroy()` with the route scope to remove event handlers and the watcher.

Draft integers are decimal **strings**, never JavaScript numbers. Bytes use `{ mode: 'hex' | 'text', value: string }`. Option uses `{ some: false }` or `{ some: true, value }`. Enums use `{ variant, value }`; structs retain metadata field names, tuples/lists use arrays, and calls use `{ pallet, method, args }`. These representations are editor drafts, not portable backups or signed payloads.

SCALE containers are encoded according to their portable layout and checked by decoding and re-encoding with the selected registry. That check rejects unsupported/custom layouts rather than accepting a lossy fallback. Encoding has depth/node, list, byte-field and total-byte limits. Runtime semantic requirements (deposits, permissions, collection bounds and other dispatch conditions) still need the later review/submission layer.

Mainnet 394 tests use real Polkadex metadata and compare independently built call bytes. Mainnet does not expose XCM Location types; supplementary tests use the installed Polkadot metadata for versioned locations, fixed junction arrays and named enum fields. This does not expose XCM execution on Polkadex.

## Verification

Strict TDD was used for the encoder, DOM controls, stale-context guards and runtime-page wiring. Run with Node 22:

```sh
node --test test/scale-*.test.js test/mainnet-evidence.test.js
npm test
npm run build
```

The [2026-12-02 mainnet evidence](runtime/mainnet-2026-12-02.json) verifies that the finalized live metadata is byte-identical to the committed spec 394 fixture. Manual Nova/device testing and a browser rendering smoke test remain separate from DOM/CSS checks; this environment could not launch Chrome.
