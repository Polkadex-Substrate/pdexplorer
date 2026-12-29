# UX rules for every Polkadex product

For anyone, person or AI agent, who changes something a user sees: a screen, a flow, a message or a label. Read it before you start. Use it as your own checklist before you ask for a review.

The same file is in every Polkadex product repository with a user interface. A change to a rule here is made in all of them.

## 1. Which rule wins

1. A decision by the project owner.
2. The brand: the [Polkadex media kit](https://polkadex.ee/mediaKit) and the brand file of this repository.
3. The design file of this repository, if it has one.
4. This file.

If a rule here does not fit, follow the higher one and say so in the pull request. These rules apply to new work and to any page you change. They are not a reason to rewrite finished pages.

## 2. Before you design

- Name one person and the one thing they came to do.
- Know what worries them. With money it is usually "will I lose it, and where is it now?"
- Use what real use tells us: support questions, errors and bug reports. Label a guess as a guess. Never invent users, quotes or numbers.
- Make the smallest change that solves the problem.

## 3. Money and signing

These come first. Never trade them for a simpler screen.

- Before signing, show what will happen, the exact amount, the fee, the risk and the waiting time.
- Keep a confirm step for anything that cannot be undone.
- Show exact figures. Mark an estimate as an estimate, and say when a price is old.
- Say where the money is: not sent, sent and waiting, arrived, or failed. Never show "done" before the chain confirms it.
- Declining in the wallet is a neutral result, not an error.
- Show an unknown result as unknown and say how to check it. Never show `0` or "none" for a value that could not be read.
- Never invite a second send while the first one could still go through.

## 4. Clear and in control

- The page says what it is, what state it is in and what to do next.
- Use the words people use. Explain a chain term the first time, or avoid it.
- One main action per view.
- Ask and tell in the app's own dialogs, never with the browser's `confirm`, `alert` or `prompt`.
- People can cancel, go back and recover. What they typed is not lost.
- The same thing looks and behaves the same everywhere.
- Prevent mistakes first, with limits, checks and honest defaults.
- An error says what happened, whether money moved, and what to do.

## 5. Less to think about

- Remove anything that does not help the task.
- Do not ask for what the app already knows. Do the maths: totals, fees and what arrives.
- Show again anything people would have to remember from an earlier step.
- Use familiar patterns for buttons, forms and dialogs.
- Never hide a fee, a risk, a waiting time or a limit to make a screen look simpler.

## 6. Accessible to everyone

WCAG 2.1 levels A and AA are the minimum.

- Text contrast is at least 4.5 to 1. Large text, icons, input borders and focus rings reach at least 3 to 1.
- No text under 12 px.
- Colour is never the only signal. Add a word or an icon.
- Everything works with a keyboard. Focus is visible, follows the reading order and returns after a dialog closes.
- Every field has a visible label. Placeholder text is not a label.
- An icon button has a name. Status changes are announced.
- Touch targets are 44 by 44 px. Nothing scrolls sideways at 320 px. Text can grow to 200%.
- Respect the reduced motion setting.
- A screenshot cannot prove that a page is accessible. Test it.

## 7. Craft

- Use the colours, sizes and spacing tokens of this repository. Do not invent new ones.
- Gradients and glow only where the brand file or design file asks for them.
- Name what moves: never `transition: all`. Keep motion short, about 120 to 250 ms. Nothing loops or bounces for decoration.
- The space inside a group is smaller than the space between groups.
- Few type sizes. Show importance with weight and colour before size.
- Numbers in a column line up (`font-variant-numeric: tabular-nums`).
- Keep layers local with one small z-index scale. No z-index of 1000 or more.
- Design every state: hover, focus, pressed, disabled, loading, empty, error, no wallet and wrong network.
- Check with real text, very long names and very large numbers.

## 8. Not allowed

- Pressure to trade, stake, swap, vote or bridge: countdowns to hurry people, "offer ends", streaks, confetti, leaderboards or "others are buying". A real deadline, such as the end of a vote, is information and is fine.
- Choosing an asset, validator, amount or vote for the user without showing the choice, how it was made and how to change it. Never call one "best" or "recommended". Sorting by a stated measure is fine.
- A default that costs the user more, adds risk or hides a cheaper way.
- Promising returns, or showing a yield without how it is worked out and that it can change.
- Following or profiling users. No new analytics, and no scripts, styles or fonts from another site, without a decision by the project owner.
- AI features, names or labels in the product without a decision by the project owner.

## 9. Before you ask for a review

- [ ] Looked at it at 320, 375, 768 and 1280 px in a real browser.
- [ ] Used it with only a keyboard.
- [ ] Tried the loading, empty, error, no wallet and wrong network states.
- [ ] Tried a very long name and a very large number.
- [ ] Money: the amount, fee, risk and waiting time are shown before signing.
- [ ] One main action. No pressure. Nothing important hidden.
- [ ] If a rule was not followed, the pull request says which one and why.

`scripts/ux-check.mjs` stops the breaks that need no judgement, in the lines a pull request adds. For a fair exception write `ux-ok: <reason>` in a comment on the line or the line above. The check cannot tell whether a screen is clear, so a green check does not replace this list.

For reviewers: a broken rule is a finding. Name the screen and the element, what goes wrong for the user, and the fix.

---

Some of the review methods were inspired by [awesome-ux-skills](https://github.com/tommyjepsen/awesome-ux-skills). The text here is our own.
