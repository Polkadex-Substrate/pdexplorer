# Decode raw data

In Decode, open **Decode raw data** and choose the data type. Paste hex or an exported JSON record, or load a file. Decoding runs locally. Archive lookups send the selected block to the configured node.

- **Call** accepts SCALE RuntimeCall bytes without an extrinsic wrapper.
- **Unsigned extrinsic** accepts a length-prefixed bare v4 or v5 extrinsic.
- **Signed extrinsic** accepts a length-prefixed signed v4 extrinsic. Signature fields are displayed without asserting validity or execution.
- **Signing payload** accepts complete v4 payload bytes before hashing. Use the length-prefixed call option for serialized ExtrinsicPayload values. A hash alone cannot be decoded.

## Metadata

Current uses the connected mainnet registry. Historical block uses the state at the specified number or hash. When inspecting transactions in a runtime upgrade block, choose the parent state for the runtime that executed them. Use portable metadata v14 or newer.

Import metadata accepts a capture JSON containing metadata hex, genesisHash, specVersion and transactionVersion. The committed mainnet spec 373 and 394 fixtures work offline. Other captures need a blockHash and a matching archive response. A declared metadataSha256 must match the bytes.

Raw hex generally lacks network and version information. Always check the selected runtime. Version 1 JSON includes the kind, original hex, genesis, versions and a BLAKE2 fingerprint of the registry metadata. Archive exports also require the same source block on reimport. The decoder rejects mismatched provenance and bytes that do not round-trip.

**Edit call only** opens an editable draft when the current metadata matches and the call fits a link. Only the method and arguments transfer. Signed bytes and payload fields stay on Decode. Inspect arguments before sharing any call link. The decoder never requests a signature or sends a transaction.
