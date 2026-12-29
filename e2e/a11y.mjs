// Compares the accessibility problems a page has with the ones already known (a11y-known.json), so
// that old ones wait in the backlog and a new one fails. It counts places by rule: class names and
// selectors change too often to compare.
//
// The list starts empty with "recorded": false. Then everything is reported and nothing fails. Copy
// the list a run prints to a11y-known.json to start blocking. After a fix, lower the number.

/** Rule to the number of places it is broken, from axe's violations. */
export const count = (violations) => Object.fromEntries(violations.map(({ id, nodes }) => [id, nodes.length]).sort(([a], [b]) => a.localeCompare(b)));

/** `found` is page name to axe's violations. Returns what fails, what to print, and the list as it is now. */
export function compare(found, known) {
  const fail = [], lines = [], pages = {};
  for (const [page, violations] of Object.entries(found)) {
    const now = count(violations), before = known.pages[page] ?? {};
    if (violations.length) pages[page] = now;
    for (const { id, help, nodes } of violations) {
      const old = before[id] ?? 0;
      if (known.recorded && nodes.length <= old) continue;
      const what = `${page}: ${id} in ${nodes.length} place${nodes.length > 1 ? "s" : ""}, ${old} known`;
      lines.push(what, `    ${help}`, ...nodes.slice(0, 5).map(({ target }) => `    ${target.flat().join(" ")}`));
      if (known.recorded) fail.push(what);
    }
    for (const [id, old] of Object.entries(before)) if ((now[id] ?? 0) < old) lines.push(`${page}: ${id} is down from ${old} to ${now[id] ?? 0}. Lower it in a11y-known.json.`);
  }
  return { fail, lines, next: { recorded: true, pages } };
}
