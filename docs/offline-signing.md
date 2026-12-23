# Offline and hardware signing

Open Runtime & RPC, encode a call and choose the execution account. For a proxy or multisig, encode the inner call. The review shows the exact wrapper that will be signed. A multisig approval may still require more approvals.

## File or QR

1. Choose Offline file or QR. Enter only the signer's public Polkadex address. Have the signing device ready: you have two minutes, see Time limit.
2. Review the call, signer, nonce, fee, era, metadata and genesis. Prepare the request and leave that review open.
3. Transfer the JSON to a compatible signer, or show every numbered QR frame in order. Verify the network, call, amounts and recipient on the device. Reject any request you cannot decode. Never share a seed, key or backup.
4. Load a signature QR screenshot, paste a signature or import a file containing a hex signature or signed extrinsic. JSON responses use one of `signature` or `signedTransaction`. If a response echoes `payload`, keep the original structure unchanged.
5. Choose Verify and submit. The explorer checks the result locally and rechecks the signer, call, runtime, nonce, chain checkpoint and expiry before broadcast. Start a new review after disconnect, reload, timeout or any change.

The JSON envelope includes the original extension payload, expiry and signing bytes. It contains public transaction details. The explorer only accepts a reply for the current review. Do not send a signed response to another party.

QR uses the sr25519 binary format of [Polkadot.js Apps](https://github.com/polkadot-js/apps/blob/ce66b132b97054157d161bac63410ab74de5cd88/packages/react-signer/src/signers/QrSigner.ts) and [react-qr](https://github.com/polkadot-js/ui/blob/master/packages/react-qr/src/util.ts). Large calls require the file path. A signer must support this chain and its current metadata hash. A successful QR decode alone does not establish compatibility.

### Time limit

The review, the exchange and Verify and submit must all finish within two minutes. The time starts when the explorer begins preparing the review for signing, just before the review appears, so reading the review uses it too. The panel shows the time left. A longer mortal lifetime does not extend it. When the time runs out nothing is sent: start a new review and sign the new request. An old signature cannot be reused.

## Hardware through an extension

Use a supported wallet extension to pair the device and select its public account. Choose Hardware via extension. The extension must implement signPayload and the device must support Polkadex and CheckMetadataHash. Check the account and decoded transaction on the device before approving. The explorer cannot attest that an extension has used a hardware device. There is no direct USB connection, automatic software fallback or device compatibility guarantee.

## Device acceptance

With a supported device and an authorized test account, check the displayed network, address, method, amounts and expiry. Test rejection, disconnection and changing the signer before submission. The automated suite uses local development keys, captured metadata, QR encoding and decoding, and an in-memory submit endpoint. Physical signer behavior remains a manual check.
