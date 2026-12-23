# Call and review preferences

Open **Utilities → Settings → Call and review language**. English is the default.
Spanish covers the shared transaction review labels, call editor controls and signing actions.
The selection applies on the next mount. Reset display restores English.
The explorer uses the Polkadex theme throughout. It offers account menu address length
and identicons and has no alternate Apps theme.

Only static interface labels are translated. Addresses, amounts, call names, SCALE bytes,
chain documentation and wallet responses retain their exact values. Missing labels and
specialized warnings remain in English. Avoid substituting translations inside payloads.

## Recheck before release

- Use a keyboard to reach each control, submit incomplete arguments and follow the focused field to its error.
- Review a long call at 320 and 375 CSS pixels with default and 200% text. Compare both byte fields with the original.
- Leave an acknowledged review, return with Back and check that it requires fresh confirmation. Disconnect and reconnect with another account and verify that the previous review is gone.
- Repeat in Nova and SubWallet on iOS and Android and in supported desktop extensions. Record wallet, OS, browser, network and result. Keep real signing to supervised testnet checks.

The offline Playwright fixtures model history, cancellation and large payloads. Device and extension acceptance stays open in #156, #165 and #166.
