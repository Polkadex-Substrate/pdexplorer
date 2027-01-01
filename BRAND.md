# Polkadex Mainnet Explorer — Brand Kit

Quick-reference cheatsheet. The [public media kit](https://polkadex.ee/mediaKit)
is the source of truth for brand colour values across Polkadex apps. The explorer
keeps its own values: its tokens in the `styles.css` `:root` block remain the
source of truth for the explorer. The live, interactive version of this document
is at [`explorer.polkadex.ee/brand`](https://explorer.polkadex.ee/brand).

When the brand evolves, edit `styles.css` and this document together.

How to build pages with these values: [docs/design-standards.md](docs/design-standards.md).

## Colour palette

### Brand

| Role          | Token                  | Hex       | Use                                              |
| ------------- | ---------------------- | --------- | ------------------------------------------------ |
| Primary       | `--brand-primary`      | `#E6007A` | Primary CTAs, brand emphasis, active nav state.  |
| Primary glow  | `--brand-primary-glow` | `rgba(230, 0, 122, 0.2)` | Hover halos, focus rings.            |
| Secondary     | `--brand-secondary`    | `#00E676` | Successful actions, positive metrics, growth.    |

### Surfaces

| Role        | Token         | Hex                            |
| ----------- | ------------- | ------------------------------ |
| Background  | `--bg-dark`   | `#08080C`                      |
| Surface     | `--bg-surface`| `#12121A`                      |
| Glass       | `--bg-glass`  | `rgba(20, 20, 30, 0.6)`        |

### Borders

| Role         | Token             | Value                          |
| ------------ | ----------------- | ------------------------------ |
| Default      | `--border-color`  | `rgba(255, 255, 255, 0.08)`    |
| Hover        | `--border-hover`  | `rgba(230, 0, 122, 0.4)`       |

### Text

| Role         | Token              | Hex       |
| ------------ | ------------------ | --------- |
| Primary      | `--text-primary`   | `#FFFFFF` |
| Secondary    | `--text-secondary` | `#9CA3AF` |
| Muted        | `--text-muted`     | `#6B7280` |

### Semantic

| Role     | Token       | Hex       |
| -------- | ----------- | --------- |
| Success  | `--success` | `#14F195` |
| Error    | `--error`   | `#FF4D4D` |

**Usage rule.** Use Primary for the most-important call to action on a screen — only one per view. Secondary is for positive states (success badges, growth indicators), never for primary actions. Keep semantic colours for their semantic role; don't repaint a positive action red.

### Colour roles (explorer)

One product-wide table: **pink acts, violet structures, green is good, amber is attention, blue is guidance,
red is failure.** Each hue appears wherever that meaning is present and nowhere else. Amber `#FFA500` is the
warning colour (there is no true yellow). Colour sits on small full-strength parts (chip, tile up to 48 px, step
marker, dot, 2 to 3 px edge, 1 px border), never as a fill on a whole row or card, and every coloured state also
has an icon and a word.

| Colour | Means | Text token on dark |
| ------ | ----- | ------------------ |
| Pink `#E6007A` and the gradient | the one primary action per view | none (pink is never small text) |
| Violet `#6745D2` | structure: steps, "you are here", secondary actions | `--accent-violet-text` `#A48FE4` |
| Green `#14F195` | good state: active, done, connected, safe | `--accent-green` |
| Amber `#FFA500` | attention without failure: waiting, caution | `--accent-amber` |
| Blue `#148FE8` | guidance: how-to, timing, "why" | `--accent-blue-text` `#4FABEE` |
| Red `#FF4D4D` | failure or loss: failed, blocked, invalid | `--accent-red` |

**Balance tiles.** One exception to the colour roles, decided 2027-01-01, for balance tiles only and on the small icon only: Total violet, Transferable green, Locked amber, Reserved or held blue. The colours tell the four balances apart and say nothing about their state. The figures stay white, a tile is never filled with colour, and no other tile, page or chart copies this.

The full roles table (what each colour may appear as, and where it never appears) is in the design spec `2026-11-21-validate-redesign-and-colour-roles.md`, section 2.1.

Tokens live in the `:root` block of `styles.css` (`--accent-*`, with `-tint`, `-line` and `-wash` variants, and
`--warning`); the shared parts are the `ui-*` classes (`ui-chip`, `ui-tile`, `ui-step`, `ui-dot`, `ui-panel`,
`ui-trust`, `ui-hairline`). The explorer is dark only; light values are not shipped.

### Six colour roles (every Polkadex app)

Six hues, each with one meaning. Use each one wherever its meaning is present and nowhere else.

| Hue | Means | Typical use | Never |
|---|---|---|---|
| Pink | Act: the one primary action, brand emphasis | Primary button fill, active navigation, focus ring | A second filled button; error; card fill |
| Violet | Structure: steps, "you are here", sections, secondary actions | Step markers, 2 px edges, tile tint, progress fill, chart series | Raw violet as text; any state meaning |
| Green | Good: done on chain, connected, in sync | State chip, done marker, positive figures | Any button or link; decoration |
| Amber | Attention: waiting, pending, below a limit, a caution | Chip, panel edge and wash, spinner | Failures; buttons |
| Blue | Guidance: how-to, timing notes, help, info | Info panel, info chip, guide icon | Actions; raw blue as text on its tint |
| Red | Failure or loss: failed, blocked, invalid input | Alert panel, invalid field border | Calm exits; cautions |

- One primary (pink) call to action per view. Greens are for positive states, never for primary actions. Keep each colour for its meaning; do not repaint a positive action red.
- In every app, violet and disabled grey are never text, and blue is text only on a plain surface.
- Explorer only: on its dark surfaces, text in a hue uses a lighter text token, not the raw value: pink `#FF5CAD` (18 px and up, or glyphs), violet `#A48FE4`, blue `#4FABEE`. Polkapool uses no tinted text tokens.
- Tints for chips and tiles are alphas of the six values only (explorer values: violet 0.18, green 0.12, amber 0.12, blue 0.16, red 0.12; lines 0.35 to 0.55; panel washes 0.06 to 0.08). No new hue. Charts use the six hues as series colours.
- Gradient: the pink-to-violet gradient (`linear-gradient(47.94deg, #E6007A 0%, #6745D2 98.88%)`) stays on the website and the explorer. Polkapool and the Orderbook use no brand gradient (CEO, 2026-12-12): flat pink for the primary action, the other hues by role.

The explorer's existing colour values and tokens stay as they are.

## Typography

The explorer uses self-hosted **Inter** at weights `300/400/500/600/700`.
`index.html` loads the local stylesheet once.

```html
<link
  href="/vendor/inter.css"
  rel="stylesheet">
```

Monospace stack is `Courier New, monospace` — used for addresses, hashes, URLs, and storage keys.

### Type scale

| Use         | Weight       | Size              | Letter-spacing |
| ----------- | ------------ | ----------------- | -------------- |
| Display     | 800          | `2.4rem` (~38 px) | `-0.01em`      |
| H1          | 700          | `1.7rem` (~27 px) | normal         |
| H2          | 700          | `1.2rem` (~19 px) | normal         |
| Body        | 400          | `0.95rem` (~15 px)| normal         |
| Caption     | 400          | `0.82rem` (~13 px)| normal         |
| Mono        | 400          | `0.9rem`          | normal         |

Line-height conventions: 1.1 for display, 1.2 for headings, 1.6 for body, 1.65 for long-form prose.

## Logo

The mark lives at the repo root.

| File           | Where it's used                                     |
| -------------- | --------------------------------------------------- |
| `logo.png`     | Primary mark. Sidebar header, social cards, brand-kit page. |
| `favicon.png`  | Browser tab, PWA app icon, taskbar.                 |

**Clear space**: maintain padding equal to the height of the mark on all four sides.
**Minimum size**: 32 px on screen, 12 mm in print.
**Background**: prefers dark backgrounds; works on the brand colour itself; avoid busy photography.

**Don't**: recolour the logo, skew it, stretch it, add a drop shadow, animate it gratuitously, or place it over imagery without sufficient contrast.

## Iconography

Icons come from **Boxicons 2.1.4**, loaded via the `bx-*` class system:

```html
<link href='https://unpkg.com/boxicons@2.1.4/css/boxicons.min.css' rel='stylesheet'>
```

Inline usage:

```html
<i class='bx bx-wallet'></i>
```

Standard sizes: `16px` inline with body, `20px` for buttons, `24px` for headings, `42px` for hero affordances. Tint with `currentColor` by default; switch to `var(--brand-primary)` for emphasis or actionable affordances.

## Spacing, radii, motion

| Token                 | Value         | Where to use                                   |
| --------------------- | ------------- | ---------------------------------------------- |
| `--radius-sm`         | `8px`         | Inputs, pills, small chips.                    |
| `--radius-md`         | `12px`        | Cards, sub-panels.                             |
| `--radius-lg`         | `16px`        | Full panels, modals.                           |
| `--sidebar-width`     | `260px`       | Persistent left nav.                           |
| `--transition-fast`   | `0.2s ease`   | Hover/focus state changes.                     |
| `--transition-normal` | `0.3s ease`   | Layout shifts, modal open/close.               |

Spacing follows a 4 px grid. Common gap values: `4`, `8`, `12`, `16`, `20`, `24`, `32`, `48`.

## Voice in three lines

1. **Direct.** Lead with the verb. *"Connect your wallet"* beats *"Authentication is available via wallet connection."*
2. **Honest.** Name limitations. *"We cannot delete on-chain data"* is more useful than a paragraph of legalese.
3. **Concrete.** Show the number, not the adjective. *"Backfilled to block 8,402,991"* beats *"extensive history."*

## Don't

- Don't add new colours outside this palette. Extend by adjusting alpha on existing tokens.
- Don't use the brand primary as a body-text colour — it's reserved for actions and emphasis.
- Don't introduce third-party JavaScript or analytics. The privacy page promises none, and the brand follows.
- Don't recolour the logo for a one-off use. If you need a single-tone version for a constrained surface, ship a proper monochrome variant alongside it.

## Assets & further reference

- **Logo:** `logo.png` (at the repo root).
- **Favicon:** `favicon.png`.
- **PWA icon set:** see `public/manifest.webmanifest` (the only manifest in the
  repo — Vite copies `public/` verbatim into `dist/`, so this is the file served
  at `/manifest.webmanifest`. A second, disagreeing copy used to sit at the repo
  root; audit F-061 deleted it because nothing shipped it).
- **Live token source:** the `:root` block in `styles.css`.
- **Interactive cheatsheet:** [`explorer.polkadex.ee/brand`](https://explorer.polkadex.ee/brand).
- **User-facing brand article in the explorer's help center:** [`/help/brand-kit`](https://explorer.polkadex.ee/help/brand-kit).
