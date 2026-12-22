# PAR-04 sprint record - updated 2026-12-22

Issue: [#119](https://github.com/Polkadex-Substrate/pdexplorer/issues/119).
Branch: `test/par04-parity-acceptance`.
Original base: merged PAR-03 / #168, `d5f1ec2966cdf220baff9314835f462fbc8e853e`.
Rebased December 22 onto main, including the Project workflow in #218.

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

6. The refreshed full run found four UX-guard failures caused by generated
   Playwright report assets being scanned as product source. Reports/traces now
   live under the existing test-artifact boundary. The guard code and ceilings
   are unchanged; all 189 affected guard tests passed after the path change.

No explorer production behavior was changed. Browser specs exercise existing
components; no browser pass is claimed from the local environment.

## Current validation - December 22

Node 22.23.4, lockfile installed with `npm ci`. CI retains the production Node
22.11 pin. Playwright 1.65.2 and axe-core 4.14.1 are pinned; the fixture and its
browser dependencies stay outside the production bundle.

| Check | Result |
| --- | --- |
| Focused acceptance, review, SCALE, WalletConnect and Node contract tests | 149 passed, zero failures |
| `npm run check:parity` | Passed; does not certify release results |
| Production and separate fixture builds | Passed; existing bundle-size warning |
| Full local suite | Initial fresh run: 10,491 passed, 49 failed, 1 skipped. Four report-path failures fixed; final rerun recorded in the PR. Linux CI remains required |
| Browser matrix after installing all browsers | Blocked before test execution by macOS browser process permissions; no browser pass claimed |
| Mutation suite | Run in Linux CI, where deployment-tool prerequisites are available |
| Physical phone, screen reader, Nova | Pending; #165/#166 remain open |
| `git diff --check` | Passed |

The local full-suite environment has 45 reproducible failures in unchanged main
files: Linux deployment tooling requires commands absent on macOS, and a process
output test observes an injected Node proxy warning. The same 45 failures were
reproduced on the unchanged source baseline; they are not treated as passes.

## Delivery gate

The PR must pass the full Linux suite, build, mutation gate and all four browser
projects before merge. Fix genuine browser failures there before claiming this
acceptance foundation complete. A passing foundation does not mark the remaining
parity features, physical-device checks or product decisions implemented.
