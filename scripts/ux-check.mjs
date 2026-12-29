// The UX check (docs/UX-RULES.md): a pull request fails when a line it adds breaks a rule that
// needs no judgement. Lines that were there before never fail, so a page is fixed when it changes.
//
//   node scripts/ux-check.mjs          the lines this branch adds, committed or not
//   node scripts/ux-check.mjs --all    everything, as a list to work from; it never fails
//
// This file is the same in every Polkadex product repository. What differs is in
// ux-check.config.mjs beside it. A fair exception says why, on the line or the line above:
//   /* ux-ok: the chart library draws this and takes no token */
//
// It reads text, not a running page. It cannot see a class or a style that code puts together, or a
// break made by removing a line. A green check does not mean a good screen.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RULES = {
  transition: "Name what moves, such as `transition: color 150ms ease`. Never every property at once.",
  gradient: "No new gradient. Use a flat colour token, or the brand's own gradient token where this product has one.",
  colour: "Use a colour token of this repository, not a fixed colour.",
  layers: "Keep layers local with the small z-index scale. No z-index of 1000 or more.",
  focus: "Keep keyboard focus visible: put a ring, border or background in place of the outline.",
  "small text": "No text under 12 px.",
  "browser dialog": "Use this app's own dialog, not the browser's confirm, alert or prompt.",
  "other site": "No script, style, font or tracker from another site without a decision by the project owner.",
  pressure: "Do not push people to act or promise a result. State the fact.",
};

const HEX = "#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\\w-])";
// rgb(1, 2, 3) is a fixed colour. With a strength, as in rgba(0, 0, 0, 0.4), it is a tint, which the brand allows.
const FUNCTION = "\\b(?:rgb|hsl)a?\\((?:\\s*[\\d.]+(?:%|deg)?\\s*,?){3}\\)";
const NAMED = /(?:^|[\s,(])(?:white|black|red|green|blue|gr[ae]y|orange|yellow|purple|pink)(?=$|[\s,)!])/i;
const PAINTED = /^(?:color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|fill|stroke|text-decoration(?:-color)?|caret-color|accent-color)$/;
const GRADIENT = /(?:linear|radial|conic)-gradient\(/i;
const TRACKER = /googletagmanager\.com|google-analytics\.com|\bgtag\(|hotjar\.com|clarity\.ms|\bfbq\(|\b(?:mixpanel|posthog)\.(?:com|init|track|capture|identify)\b/i;
const PRESSURE = /\b(?:hurry|act now|don(?:'|’|&apos;|&#39;)t miss|limited[- ]time|offer ends|last chance|(?<!\b(?:no|not|never|without|\w+n(?:'|’|&apos;|&#39;)t)\b[^.!?"`<]{0,40})(?:guaranteed|risk[- ]free) (?:returns?|yields?|profits?|income|ap[ry])|(?:best|recommended) (?:validators?|tokens?|coins?|investments?))\b/i;
const EASING = /^(?:ease(?:-in)?(?:-out)?|linear|step-start|step-end|allow-discrete|normal)$/i;

/** The text with its comments turned into spaces, so every line and column stays where it was. */
export function withoutComments(text, path) {
  const css = /\.css$/i.test(path), html = /\.html?$/i.test(path);
  const out = text.split("");
  const blank = (from, to) => { for (let i = from; i < to; i++) if (out[i] !== "\n") out[i] = " "; };
  const past = (mark, from) => { const at = text.indexOf(mark, from); return at < 0 ? text.length : at + mark.length; };
  const stack = []; // "`" inside a template's words, a number for the braces open in its ${...}
  let quote = "", before = "\n";
  for (let i = 0; i < text.length;) {
    const c = text[i], two = text.slice(i, i + 2), words = stack.at(-1) === "`";
    let next = i + 1;
    if (c === "\\") next = i + 2;
    // A quote ends with its line: the apostrophe of a word in a page's text opens none.
    else if (quote) { if (c === quote || c === "\n") quote = ""; }
    else if (words) {
      if (c === "`") stack.pop();
      else if (two === "${") { stack.push(0); next = i + 2; }
      // A style sheet or a page inside a template has comments of its own.
      else if (two === "/*" && /[\s;{}]/.test(text[i - 1])) { next = past("*/", i + 2); blank(i, next); }
      else if (two === "//" && /\n[ \t]*$/.test(text.slice(Math.max(0, i - 80), i))) { next = text.indexOf("\n", i); if (next < 0) next = text.length; blank(i, next); }
      else if (text.startsWith("<!--", i)) { next = past("-->", i + 4); blank(i, next); }
    }
    else if (two === "/*") { next = past("*/", i + 2); blank(i, next); }
    else if (html && text.startsWith("<!--", i)) { next = past("-->", i + 4); blank(i, next); }
    else if (!css && two === "//" && before !== ":") { next = text.indexOf("\n", i); if (next < 0) next = text.length; blank(i, next); }
    else if (c === '"' || c === "'") quote = c;
    else if (!css && !html && c === "`") stack.push("`");
    else if (!css && !html && c === "/" && text[i + 1] !== ">" && /[(,=:[!&|?{};\n]/.test(before)) next = i + (/^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//.exec(text.slice(i, i + 500))?.[0].length ?? 1);
    else if (stack.length && c === "{") stack[stack.length - 1]++;
    else if (stack.length && c === "}") { if (stack.at(-1) === 0) stack.pop(); else stack[stack.length - 1]--; }
    if (!/[ \t]/.test(c)) before = c;
    i = next;
  }
  return out.join("");
}

/** The declarations of a style sheet: { prop, value, selector, line, end }. */
function declarations(text) {
  const found = [], open = [];
  let words = "", line = 1, from = 1, depth = 0, quote = "", escaped = false;
  const take = () => {
    const m = /^\s*([\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(words);
    if (m) found.push({ prop: m[1].toLowerCase(), value: m[2], selector: open.at(-1) ?? "", line: from, end: line });
    else if (/^\s*@import\b/i.test(words)) found.push({ prop: "@import", value: words, selector: "", line: from, end: line });
    words = "";
  };
  for (const c of text) {
    if (!words.trim()) from = line;
    if (escaped) { words += c; escaped = false; }
    else if (c === "\\") { words += c; escaped = true; }
    else if (quote) { words += c; if (c === quote || c === "\n") quote = ""; }
    else if (c === '"' || c === "'") { quote = c; words += c; }
    else if (c === "(") { depth++; words += c; }
    else if (c === ")") { depth = Math.max(0, depth - 1); words += c; }
    else if (depth) words += c;
    else if (c === "{") { open.push(words.trim()); words = ""; }
    else if (c === "}") { take(); open.pop(); }
    else if (c === ";") take();
    else words += c;
    if (c === "\n") line++;
  }
  return found;
}

const parts = (value) => value.replace(/!important/gi, "").split(/,(?![^()]*\))/).map((part) => part.trim());
/** Does one part of a transition name the property that moves? */
const namesProperty = (part) => /^(?:none|inherit|initial|unset|revert)$/i.test(part) ||
  part.replace(/[\w-]+\((?:[^()]|\([^()]*\))*\)/g, " ").split(/\s+/).some((word) => /^-?-?[a-z]/i.test(word) && !/^all$/i.test(word) && !EASING.test(word));
const px = (value, rootPx) => { const m = /^([\d.]+)(px|rem)\b/i.exec(value); return m ? Number(m[1]) * (/rem/i.test(m[2]) ? rootPx : 1) : null; };
const small = (value, rootPx) => { const size = px(value, rootPx); return size !== null && size > 0 && size < 12; };
const seen = (prop, value) => /^(?:box-shadow|outline|border|background|text-decoration|color)/.test(prop) && !/^(?:none|0(?:px)?|transparent)(?:\s*!important)?$/i.test(value);
const plain = (selector) => selector.replace(/:(?:focus(?:-visible|-within)?|hover|active)\b/g, "").replace(/\s+/g, " ").trim();
const selectors = (text) => text.split(/,(?![^()]*\))/).map((one) => one.trim());

function checkCss(path, text, { tokens, gradients, rootPx }) {
  const all = declarations(text), hits = [];
  // The selectors that show focus some way of their own, without their :focus.
  const shown = new Set(all.filter((d) => /:focus/.test(d.selector) && seen(d.prop, d.value)).flatMap((d) => selectors(d.selector).filter((s) => /:focus/.test(s)).map(plain)));
  const held = new Map(all.filter((d) => d.prop.startsWith("--")).map((d) => [d.prop, d.value]));
  const resolved = (value) => value.replace(/var\((--[\w-]+)\)/g, (whole, name) => held.get(name) ?? whole);
  for (const d of all) {
    const hit = (rule) => hits.push({ rule, line: d.line, end: d.end, found: `${d.prop}: ${d.value}` });
    const token = d.prop.startsWith("--") && tokens.includes(path), mask = /^(?:-webkit-)?mask/.test(d.prop);
    if (/^(?:-\w+-)?transition(?:-property)?$/.test(d.prop) && !parts(resolved(d.value)).every(namesProperty)) hit("transition");
    if (GRADIENT.test(d.value) && !mask && !(token && gradients === "token")) hit("gradient");
    const paint = d.value.replace(/url\([^)]*\)|"[^"]*"|'[^']*'/gi, "");
    const fixed = new RegExp(`${HEX}|${FUNCTION}`, "i").test(paint);
    if (!token && !mask && (fixed || (PAINTED.test(d.prop) && NAMED.test(paint)))) hit("colour");
    if (d.prop === "z-index" && Number.parseInt(d.value, 10) >= 1000) hit("layers");
    if (d.prop === "font-size" ? small(d.value, rootPx) : d.prop === "font" && small(/(?:^|\s)([\d.]+(?:px|rem))/i.exec(d.value)?.[1] ?? "", rootPx)) hit("small text");
    if (d.prop === "@import" && /https?:\/\//i.test(d.value)) hit("other site");
    // A heading takes focus from code to be read out and is not a control.
    if (/^outline(?:-style|-width)?$/.test(d.prop) && /^(?:none|0(?:px)?)\b/i.test(d.value) && !selectors(d.selector).every((s) => /:focus:not\(:focus-visible\)|(?:^|[\s>])h[1-6](?=$|[:.[])/.test(s) || shown.has(plain(s)))) hit("focus");
  }
  return hits;
}

const LOOK = "(?:colou?r|background|\\bbg\\b|fill|stroke|border|shadow|outline|accent|gradient)";
const CODE = [
  ["transition", /\btransition-all\b/g],
  ["layers", /(?<![\w-])z-?index["']?\s*[:=]\s*["'{]*\d{4,}|(?<![\w-])z-\[\d{4,}\]/gi],
  ["other site", /<script\b[^>]*\bsrc\s*=\s*["'{`]*(?:https?:)?\/\/|<link\b(?=[^>]*\brel\s*=\s*["']?(?:stylesheet|preload))[^>]*\bhref\s*=\s*["']?https?:|@import\s+(?:url\()?["']?https?:/gi],
  ["other site", new RegExp(TRACKER, "gi")],
  ["pressure", new RegExp(PRESSURE, "gi")],
];

function checkCode(path, text, { tokens, gradients, rootPx }) {
  const hits = [], token = tokens.includes(path);
  const each = (rule, pattern, keep = () => true) => { for (const m of text.matchAll(pattern)) if (keep(m)) hits.push({ rule, at: m.index, found: m[0] }); };
  // What stands before a place on its line. A minified line is cut, or it would take minutes.
  const lineOf = (at) => { const near = text.slice(Math.max(0, at - 300), at); return near.slice(near.lastIndexOf("\n") + 1); };
  for (const [rule, pattern] of CODE) each(rule, pattern);
  each("transition", /(?<![\w-])transition(?:-property|Property)?["']?\s*[:=]\s*(?:(["'`])([^"'`\n]*)\1|([\w.][^;"'`}\n<]*))/g, (m) => {
    const value = (m[2] ?? m[3]).replace(/\$\{[^}]*\}?/g, " x ").trim();
    return /^all\b|\d/.test(value) && !parts(value).filter(Boolean).every(namesProperty);
  });
  each("gradient", /(?:repeating-)?(?:linear|radial|conic)-gradient\(|(?<![\w-])bg-(?:gradient-to-|linear-|radial-|conic-)/gi, (m) => !(token && gradients === "token") && !/mask[\w-]*["']?\s*:[^;]*$/i.test(lineOf(m.index)));
  // A colour is the whole of a string, or stands after a word such as "color", or in a Tailwind bracket.
  each("colour", new RegExp(`(?<![\\w&/])(?:${HEX}|${FUNCTION})`, "gi"), (m) => {
    const before = lineOf(m.index), after = text[m.index + m[0].length];
    if (token || /(?:href|to|xlinkHref|querySelector(?:All)?|\$+)\s*[=(]\s*["'{`]*$|url\(["']?$|<meta\b[^>]*$|mask[\w-]*["']?\s*:[^;]*$|\+\s*["'`]$/i.test(before)) return false;
    if (new RegExp(`${LOOK}[\\w-]*["']?\\s*[=:][^;]*$|-\\[$`, "i").test(before)) return true;
    const quote = before.at(-1), digits = m[0].slice(1);
    return m[0][0] === "#" && /["'`]/.test(quote) && quote === after && !/\($/.test(before.slice(0, -1)) && (digits.length > 4 || /\d/.test(digits) || /^(.)\1+$/.test(digits));
  });
  each("small text", /(?<![\w-])font-?size["']?\s*[:=]\s*["'`{]*([\d.]+(?:px|rem)?)(?=[;"'`,\s}]|$)(?!\s*[-+*/]\s*[\w(])|(?<![\w-])text-\[([\d.]+(?:px|rem))\]/gim, (m) => small(/[a-z]/i.test(m[1] ?? m[2]) ? m[1] ?? m[2] : `${m[1]}px`, rootPx));
  each("focus", /(?<![\w-])(?:[\w-]+:)*outline-(?:none|0)\b/g, (m) => {
    const from = Math.max(...['"', "'", "`"].map((q) => text.lastIndexOf(q, m.index))), rest = text.slice(m.index), end = rest.search(/["'`]/);
    return !/\bfocus(?:-visible|-within)?:(?!outline-(?:none|0)\b)/.test(text.slice(from + 1, m.index + (end < 0 ? 200 : end)));
  });
  each("focus", /(?<![\w-])outline["']?\s*:\s*["'`]?(?:none|0)\b/g, (m) => !/focus[^{}]*\{[^{}]*(?:box-shadow|border|background|outline)[\w-]*\s*:(?!\s*(?:none|0)\s*[;}"'`])/i.test(text.slice(Math.max(0, m.index - 400), m.index + 400)));
  for (const name of ["confirm", "alert", "prompt"]) {
    each("browser dialog", new RegExp(`\\bwindow\\.${name}\\(`, "g"));
    // A function, a parameter or an import of that name is the app's own.
    const own = new RegExp(`\\b(?:function|const|let|var)\\s+${name}\\b|[{,(]\\s*${name}\\s*[,}=)]`).test(text);
    if (!own) each("browser dialog", new RegExp(`(?<![\\w.$'"\`-])${name}\\((?![^()]*\\)\\s*(?::[^=;{]+)?\\{)`, "g"));
  }
  let from = 0, line = 1;
  return hits.sort((a, b) => a.at - b.at).map(({ at, ...hit }) => {
    for (; from < at; from++) if (text[from] === "\n") line++;
    return { ...hit, line, end: line };
  });
}

/** Every break in a file: { rule, line, end, found, ok }. `ok` is the reason of its exception, or null. */
export function checkText(path, text, settings) {
  const lines = text.split("\n"), clean = withoutComments(text, path);
  const reason = (line) => /(?:\/\*|\/\/|<!--).*?\bux-ok:\s*(.*?)\s*(?:\*\/|-->|$)/.exec(lines[line - 1] ?? "")?.[1] ?? "";
  const hits = (/\.css$/i.test(path) ? checkCss : checkCode)(path, clean, settings);
  const once = new Map(hits.map((hit) => [`${hit.line} ${hit.rule}`, hit]).reverse());
  return [...once.values()].sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule)).map((hit) => {
    let ok = null;
    for (let line = hit.line - 1; line <= hit.end; line++) if (reason(line).length >= 10) ok = reason(line);
    return { ...hit, ok };
  });
}

/** Path to the numbers of the lines a `git diff -U0` adds. */
export function addedLines(diff) {
  const added = new Map();
  let lines = null, left = 0, at = 0;
  for (const text of diff.split("\n")) {
    if (left > 0) { if (text[0] === "+") { lines?.add(at++); left--; } else if (text[0] === "-") left--; continue; }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) { at = Number(hunk[2]); left = Number(hunk[1] ?? 1) + Number(hunk[3] ?? 1); continue; }
    if (!text.startsWith("+++ ")) continue;
    let path = text.slice(4).replace(/\t$/, "");
    // Git quotes a name with a special letter and writes its bytes in octal.
    if (path.startsWith('"')) path = Buffer.from(path.slice(1, -1).replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(Number.parseInt(o, 8))).replace(/\\(["\\])/g, "$1"), "latin1").toString("utf8");
    lines = path === "/dev/null" ? null : new Set();
    if (lines) added.set(path.slice(2), lines);
  }
  return added;
}

/** What to print and the exit code. */
export function verdict(hits, { blockFrom } = {}, now = new Date(), github = false) {
  const breaks = hits.filter((hit) => !hit.ok), fair = hits.filter((hit) => hit.ok);
  const waiting = blockFrom !== undefined && now < new Date(`${blockFrom}T00:00:00Z`);
  // Names and code come from the pull request: they may not look like a command to GitHub.
  const say = (text) => text.replace(/\s+/g, " ").replace(/::/g, ": :").slice(0, 200);
  const escaped = (text) => text.replace(/[%\r\n:,]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  const lines = [];
  for (const { path, line, rule, found } of breaks) {
    lines.push(`  ${say(path)}:${line}  ${rule}: ${say(found).slice(0, 100)}`, `      ${RULES[rule]}`);
    if (github) lines.push(`::${waiting ? "warning" : "error"} file=${escaped(path)},line=${line}::${rule}: ${RULES[rule]}`);
  }
  if (fair.length) lines.push("Exceptions, for the reviewer to judge:", ...fair.map(({ path, line, rule, ok }) => `  ${say(path)}:${line}  ${rule}: ${say(ok)}`));
  if (!breaks.length) return { code: 0, lines: [...lines, "ux-check: OK - no clear break of docs/UX-RULES.md in the new lines"] };
  const what = `${breaks.length} clear break${breaks.length > 1 ? "s" : ""} of docs/UX-RULES.md in the new lines`;
  if (waiting) return { code: 0, lines: [...lines, `ux-check: ${what}. Report only until ${blockFrom}; from that day this fails.`] };
  return { code: 1, lines: [...lines, `ux-check: FAIL - ${what}. Fix them, or say why not: /* ux-ok: <reason> */`] };
}

/** The commit to compare with. On GitHub it comes from the event; a base that is not there is an error. */
function baseOf(git, env, bases = ["origin/HEAD", "origin/main", "main"]) {
  const known = (ref) => { try { return git("merge-base", ref, "HEAD").trim(); } catch { return null; } };
  const wanted = env.UX_BASE ? [env.UX_BASE] : env.GITHUB_EVENT_NAME === "pull_request" ? [`origin/${env.GITHUB_BASE_REF}`] : bases;
  for (const ref of wanted) { const at = known(ref); if (at) return at; }
  throw new Error(`cannot find the base to compare with (${wanted.join(", ")}). Fetch it, or set UX_BASE.`);
}

export async function run(args, { env, now, print }) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dirname(fileURLToPath(import.meta.url)), encoding: "utf8" }).trim();
  const git = (...rest) => execFileSync("git", ["-C", root, ...rest], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
  const settings = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "ux-check.config.mjs")).href)).default;
  const read = (path) => settings.files.test(path) && !settings.skip.test(path);
  // Not a link: what it points to may lie outside the repository.
  const file = (path) => { try { return lstatSync(join(root, path)).isFile(); } catch { return false; } };
  const names = (...rest) => git(...rest, "-z").split("\0").filter(Boolean);
  const breaks = (path, lines) => checkText(path, readFileSync(join(root, path), "utf8"), settings)
    .filter(({ line, end }) => { if (!lines) return true; for (let n = line; n <= end; n++) if (lines.has(n)) return true; return false; })
    .map((hit) => ({ path, ...hit }));

  if (args.includes("--all")) {
    const hits = names("ls-files").filter(read).filter(file).flatMap((path) => breaks(path));
    for (const { path, line, rule, found, ok } of hits) print(`${path}:${line}  ${rule}: ${found.replace(/\s+/g, " ").slice(0, 100)}${ok ? `  (ux-ok: ${ok})` : ""}`);
    print(`ux-check --all: ${hits.length} in the whole app, old ones included`);
    return 0;
  }
  if (/^(?:push|schedule|workflow_dispatch|release)$/.test(env.GITHUB_EVENT_NAME ?? "") && !env.UX_BASE) {
    print("ux-check: skipped - not a pull request; what is on the main branch was checked as one");
    return 0;
  }
  const added = addedLines(git("diff", "-U0", "--text", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", baseOf(git, env, settings.bases)));
  for (const path of names("ls-files", "--others", "--exclude-standard")) added.set(path, null);
  const hits = [...added].filter(([path]) => read(path) && file(path)).flatMap(([path, lines]) => breaks(path, lines));
  const { code, lines } = verdict(hits, settings, now, Boolean(env.GITHUB_ACTIONS));
  for (const line of lines) print(line);
  return code;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await run(process.argv.slice(2), { env: process.env, now: new Date(), print: (line) => console.log(line) }); }
  catch (error) { console.error(`ux-check: FAIL - ${error.message}`); process.exitCode = 1; }
}
