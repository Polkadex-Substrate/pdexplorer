# PAR-04 sprint record — 2026-12-02

Issue: [#119](https://github.com/Polkadex-Substrate/pdexplorer/issues/119).
Branch: `test/par04-parity-acceptance`.
Base: merged PAR-03 / #168, `d5f1ec2966cdf220baff9314835f462fbc8e853e`.

## Delivered locally

- Acceptance manifest for every PAR-01 route/account feature, with metadata digest
  and explicit pending, legacy, foundation and public coverage.
- Fail-closed contract validator and optional release evidence check bound to the
  checkout commit, retaining all unresolved scope and manual checks.
- Test-only browser fixture using the real SCALE editor and reviewed-call models;
  24 Playwright cases across desktop Chromium/Firefox and 320/375 px WebKit.
- Keyboard, exact-byte, approval/cancellation/invalidation, layout and axe checks.
- CI contract/browser jobs, with existing test/build/mutation gates preserved.
- Release checklist and report template; no new public transaction route.

## TDD evidence

The interrupted worktree already contained a minimal validator returning `[]`.
The prior failure log was inspected, then the tests were rerun on Node 22.23.4:

1. `node --test test/parity-acceptance.test.js`: **7 assertion failures, 1 pass**.
   Missing features, fixture changes, incomplete signing coverage and absent release
   evidence all incorrectly returned no errors. These were behavior failures.
2. Added malformed-schema, browser-spec, reciprocal-link and public-delivery cases:
   **11 failures, 1 pass**, before implementing the validator.
3. Implemented validation: **12 passed**. Added the real manifest check.
4. Added CLI tests against a no-op CLI declaration: **2 assertion failures** (no
   contract message and invalid release arguments incorrectly exited successfully).
   Implemented CLI validation: combined validator/CLI suite **15 passed**.
5. Added a real-codec regression for the shared browser review models. The complete
   focused/integration command below passed **149 tests**, including existing
   origin, signature, runtime/account-change and finality regressions.

No explorer production behavior was changed. Browser specs exercise existing
components; no browser Red/Green result is claimed in this environment.

## Validation

Node used: standalone **22.23.4**. The Homebrew Node 22 installation could not start
because its simdjson dylib is missing. CI and Docker retain the existing **22.11**
pin. Browser dependencies use Playwright 1.65.2 and axe-core 4.14.1 directly; the
axe Playwright adapter was removed because its engine requires Node >=22.12.
Lockfile dependencies were already installed; the dependency adjustment succeeded
with `npm install --offline --ignore-scripts --no-audit --no-fund`.

| Check | Result |
| --- | --- |
| `node --experimental-sqlite --test test/parity-*.test.js test/call-review*.test.js test/reviewed-call*.test.js test/scale-*.test.js test/walletconnect-signature.test.js test/node-version-contract.test.js` | **149 passed**, 0 failures |
| `npm run check:parity` | Passed; explicitly does not certify a release |
| `npm run check:parity -- --release docs/parity-release-template.json` | Correctly refused the placeholder commit and every pending check |
| `npm run build` | Passed; existing bundle-size warning |
| `npm run test:parity:build` | Passed; test fixture bundles separately from the app |
| `npm run test:parity:browser -- --list` | 24 tests discovered; discovery is not execution |
| `npm test` | **9,524 passed, 39 failed, 130 cancelled, 1 skipped** (9,694 tests). No full-suite pass claimed. Failures are localhost-listener permission errors and resulting null-port/parent setup failures. |
| `npm run test:parity:browser -- --project=desktop-chromium` | Blocked before browser tests: `listen EPERM` at `127.0.0.1:4179` |
| Installed Chromium launch probe | Blocked: macOS denied Mach-port registration; prior browser download was also blocked |
| Mutation suite | Not run against the blocked full-suite baseline; existing CI gates retained |
| Physical phone, screen reader, Nova | Pending; #165/#166 remain open |
| `git diff --check` | Passed |

## Remaining delivery steps

Run the full suite, all browser projects and mutation checks on a host that permits
local listeners and browser execution. Resolve any genuine failures found there.
Publish the branch/PR, update Project 49, and keep #119 in progress until required
checks pass. Complete device/operator evidence separately; do not mark #165/#166
Done based on the automated fixture.

GitHub reads worked through the connector. The attempted #119 progress update was
rejected because writes require approval while this session's policy is `never`.
Command-line GitHub access also failed DNS resolution. No ticket/project update,
PR creation, merge or release is claimed by this record.
