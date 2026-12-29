// The UX check stops clear breaks of docs/UX-RULES.md in new lines, and nothing else.
// Like the script, this file is the same in every Polkadex product repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RULES, addedLines, checkText, verdict } from "./ux-check.mjs";

const base = { files: /./, skip: /^$/, tokens: ["tokens.css"], gradients: "none", rootPx: 16 };
const found = (path, text, more) => checkText(path, text, { ...base, ...more }).map(({ line, rule }) => `${line} ${rule}`);
const css = (text, more) => found("a.css", text, more);
const tsx = (text, more) => found("a.tsx", text, more);

test("transition: every property at once, or none named, is a break", () => {
  assert.deepEqual(css(".a { transition: all 0.2s ease; }"), ["1 transition"]);
  assert.deepEqual(css(".a {\n  color: var(--a);\n  transition: 0.2s ease-in-out;\n}"), ["3 transition"]);
  assert.deepEqual(css(".a { transition: var(--fast); }"), ["1 transition"]);
  assert.deepEqual(css(".a { transition: color 0.2s, all 1s; }"), ["1 transition"]);
  assert.deepEqual(css(".a { transition-property: all; }"), ["1 transition"]);
  assert.deepEqual(css(".a { transition: 0.2s cubic-bezier(0.2, 0, 0, 1); }"), ["1 transition"]);
  assert.deepEqual(tsx('<a className="p-1 transition-all" />'), ["1 transition"]);
  assert.deepEqual(tsx("const s = { transition: 'all 200ms' };"), ["1 transition"]);
  assert.deepEqual(tsx("const A = styled.a`\n  transition: all 0.3s;\n`;"), ["2 transition"]);
  assert.deepEqual(tsx("const A = styled.a`\n  transition: 0.3s ease;\n`;"), ["2 transition"]);
});
test("transition: named properties, none and Tailwind's own set are fine", () => {
  assert.deepEqual(css(".a { transition: color 0.2s ease, border-color var(--fast) cubic-bezier(0.2, 0, 0, 1); }"), []);
  assert.deepEqual(css(".a { transition: none !important; } .b { transition: inherit; } .all { color: var(--a); }"), []);
  assert.deepEqual(tsx('<a className="transition transition-colors duration-150" />'), []);
  assert.deepEqual(tsx("const A = styled.a`\n  transition: color 0.3s;\n`;"), []);
});

test("gradient: a break where the product has none, whatever the form", () => {
  assert.deepEqual(css(".a { background: linear-gradient(90deg, var(--a), var(--b)); }"), ["1 gradient"]);
  assert.deepEqual(css(".a { background: repeating-conic-gradient(var(--a), var(--b)); }"), ["1 gradient"]);
  assert.deepEqual(tsx('<a className="bg-gradient-to-r from-accent" />'), ["1 gradient"]);
  assert.deepEqual(tsx("const s = { background: `radial-gradient(${a}, ${b})` };"), ["1 gradient"]);
});
test("gradient: a mask fades content and is not a colour; the token setting allows only the token file", () => {
  assert.deepEqual(css(".a { -webkit-mask-image: linear-gradient(#000, transparent); mask-image: linear-gradient(#000, transparent); }"), []);
  assert.deepEqual(found("tokens.css", ":root { --brand: linear-gradient(var(--a), var(--b)); }", { gradients: "token" }), []);
  assert.deepEqual(found("tokens.css", ":root { --brand: linear-gradient(var(--a), var(--b)); }"), ["1 gradient"]);
  assert.deepEqual(css(":root { --brand: linear-gradient(var(--a), var(--b)); }", { gradients: "token" }), ["1 gradient"]);
  assert.deepEqual(css(".a { background: var(--brand-gradient); }", { gradients: "token" }), []);
  assert.deepEqual(found("theme.ts", "const t = { hero: 'linear-gradient(90deg, #E6007A, #6745D2)' };", { tokens: ["theme.ts"], gradients: "token" }), []);
});

test("colour: a fixed colour outside the token file is a break", () => {
  assert.deepEqual(css(".a { color: #e6007a; }"), ["1 colour"]);
  assert.deepEqual(css(".a { border: 1px solid #FFF; }"), ["1 colour"]);
  assert.deepEqual(css(":root { --mine: #e6007a; }"), ["1 colour"]);
  assert.deepEqual(found("tokens.css", ".a { color: #e6007a; }"), ["1 colour"]);
  assert.deepEqual(tsx("const c = '#14F195';"), ["1 colour"]);
  assert.deepEqual(tsx('<a className="bg-[#fff]" />'), ["1 colour"]);
  assert.deepEqual(tsx("const s = { color: '#abc' };"), ["1 colour"]);
  assert.deepEqual(tsx('<path fill="#000000" />'), ["1 colour"]);
});
test("colour: tokens, ids, anchors, numbers and comments are not colours", () => {
  assert.deepEqual(found("tokens.css", ":root {\n  --accent: #e6007a;\n}"), []);
  assert.deepEqual(css("#dec-raw, #face, #abc { color: var(--accent); }\n/* #0CA564 is the\n   #FF4D4D old red (#388) */"), []);
  assert.deepEqual(tsx("const a = document.querySelector('#dec-raw'); // #0ca564, see #388\nconst b = 'block #12338677 (#388)';"), []);
  assert.deepEqual(tsx('<a href="#facade">x</a>'), []);
  assert.deepEqual(css(".a { background: url(#abc123); }"), []);
  assert.deepEqual(found("theme.ts", 'const c = { "--up": "#00e676" };', { tokens: ["theme.ts"] }), []);
});

test("layers: a z-index of 1000 or more is a break", () => {
  assert.deepEqual(css(".a { z-index: 9999; }"), ["1 layers"]);
  assert.deepEqual(css(".a { z-index: 1000 !important; }"), ["1 layers"]);
  assert.deepEqual(tsx('<a className="z-[1000]" />'), ["1 layers"]);
  assert.deepEqual(tsx("const s = { zIndex: 5000 };"), ["1 layers"]);
  assert.deepEqual(css(".a { z-index: 999; } .b { z-index: var(--z-modal); }"), []);
  assert.deepEqual(tsx('<a className="z-50 z-[60]" style={{ zIndex: 40 }} />'), []);
});

test("focus: an outline removed with nothing in its place is a break", () => {
  assert.deepEqual(css(".a:focus { outline: none; }"), ["1 focus"]);
  assert.deepEqual(css(".a { outline: 0; }"), ["1 focus"]);
  assert.deepEqual(css(".a:focus { outline: none; box-shadow: none; }"), ["1 focus"]);
  assert.deepEqual(css(".a:focus { outline: none; }\n.b:focus-visible { outline: 2px solid var(--f); }"), ["1 focus"]);
  assert.deepEqual(tsx('<input className="p-2 outline-none" />'), ["1 focus"]);
  assert.deepEqual(tsx('<input className="outline-none focus:outline-none" />'), ["1 focus"]);
});
test("focus: a visible replacement in the rule, the file or the classes is fine", () => {
  assert.deepEqual(css(".a:focus { outline: none; border-color: var(--f); }"), []);
  assert.deepEqual(css(".a { outline: none; }\n.a:focus-visible { box-shadow: 0 0 0 2px var(--f); }"), []);
  assert.deepEqual(css(".a:focus:not(:focus-visible) { outline: none; }"), []);
  assert.deepEqual(css(".page h2:focus { outline: none; }"), []);
  assert.deepEqual(css(".a:focus-visible { outline: 2px solid var(--f); }"), []);
  assert.deepEqual(tsx('<input className="outline-none focus:border-accent" />'), []);
  assert.deepEqual(tsx('<input className="focus-visible:outline-none focus-visible:ring-2" />'), []);
  assert.deepEqual(tsx("const I = styled.input`\n  outline: none;\n  &:focus { box-shadow: 0 0 0 2px red; }\n`;"), []);
  assert.deepEqual(tsx("const I = styled.input`\n  outline: none;\n  &:focus { box-shadow: none; }\n`;"), ["2 focus"]);
});

test("small text: under 12 px is a break in px, rem and classes", () => {
  assert.deepEqual(css(".a { font-size: 11px; }"), ["1 small text"]);
  assert.deepEqual(css(".a { font-size: 0.7rem; }"), ["1 small text"]);
  assert.deepEqual(css(".a { font-size: 1.1rem; }", { rootPx: 10 }), ["1 small text"]);
  assert.deepEqual(tsx('<p className="text-[11px] text-muted" />'), ["1 small text"]);
  assert.deepEqual(tsx("const s = { fontSize: 10 };"), ["1 small text"]);
  assert.deepEqual(tsx("const s = { fontSize: '11.5px' };"), ["1 small text"]);
  assert.deepEqual(css(".a { font-size: 12px; } .b { font-size: 0.75rem; } .c { font-size: 0.9em; }"), []);
  assert.deepEqual(tsx('<p className="text-xs text-[12px]" style={{ fontSize: 14 }} />'), []);
});

test("browser dialog: the browser's own confirm, alert and prompt are breaks", () => {
  assert.deepEqual(tsx("if (window.confirm(text)) go();"), ["1 browser dialog"]);
  assert.deepEqual(tsx("if (!confirm('Remove it?')) return;\nalert(message);"), ["1 browser dialog", "2 browser dialog"]);
});
test("browser dialog: a function of the same name from the code is fine", () => {
  assert.deepEqual(tsx("import { confirm } from './dialog';\nawait confirm('Remove it?');"), []);
  assert.deepEqual(tsx("export async function submit(call, { confirm, sign }) {\n  if (await confirm(call)) sign();\n}"), []);
  assert.deepEqual(tsx("const view = { async confirm(part) { return part; } };\nclass C { confirm(): Promise<void> { return this.go(); } }\nview.confirm(1); role.alert('x');"), []);
});

test("other site: a script, a style or a tracker from elsewhere is a break", () => {
  assert.deepEqual(found("i.html", '<script src="https://cdn.example.com/a.js"></script>'), ["1 other site"]);
  assert.deepEqual(found("i.html", '<link rel="stylesheet" href="https://fonts.example.com/a.css">'), ["1 other site"]);
  assert.deepEqual(css("@import url('https://fonts.example.com/a.css');"), ["1 other site"]);
  assert.deepEqual(tsx("gtag('event', 'x'); const u = 'https://www.googletagmanager.com/gtag/js';"), ["1 other site"]);
  assert.deepEqual(found("i.html", '<script type="module" src="/src/main.tsx"></script>\n<link rel="canonical" href="https://a.example/">'), []);
  assert.deepEqual(found("i.html", "<p>No Google Analytics, Mixpanel, Hotjar or PostHog.</p>"), []);
  assert.deepEqual(tsx("mixpanel.init(key);"), ["1 other site"]);
});

test("pressure: words that push people are breaks in text, not in comments or names", () => {
  assert.deepEqual(tsx('const t = "Hurry, the offer ends today";'), ["1 pressure"]);
  assert.deepEqual(tsx("<p>Don't miss out</p>"), ["1 pressure"]);
  assert.deepEqual(tsx('const t = "A guaranteed return on your stake";'), ["1 pressure"]);
  assert.deepEqual(tsx('const t = "The best validators for you";'), ["1 pressure"]);
  assert.deepEqual(tsx("// never say hurry or guaranteed return\nconst lastChance = 1;"), []);
  assert.deepEqual(tsx('const t = "The vote ends on 4 January";'), []);
});

test("an exception needs its reason, on the line or the line above", () => {
  const checked = (text) => checkText("a.css", text, base).map(({ line, ok }) => [line, ok]);
  assert.deepEqual(checked(".a { z-index: 9999; } /* ux-ok: sits above the wallet's own frame */"), [[1, "sits above the wallet's own frame"]]);
  assert.deepEqual(checked("/* ux-ok: sits above the wallet's own frame */\n.a { z-index: 9999; }"), [[2, "sits above the wallet's own frame"]]);
  assert.deepEqual(checked(".a { z-index: 9999; } /* ux-ok: */"), [[1, null]]);
  assert.deepEqual(checked(".a { z-index: 9999; } /* ux-ok: needed */"), [[1, null]]);
  assert.deepEqual(checked("/* ux-ok: sits above the wallet's own frame */\n\n.a { z-index: 9999; }"), [[3, null]]);
  assert.deepEqual(checkText("a.tsx", '{/* ux-ok: the chart library reads a number */}\n<p style={{ fontSize: 10 }} />', base)[0].ok, "the chart library reads a number");
});

test("comments and strings do not confuse each other", () => {
  assert.deepEqual(tsx("const u = 'https://a.example'; const s = { zIndex: 9999 };"), ["1 layers"]);
  assert.deepEqual(tsx("<p>It's here</p>\nconst s = { zIndex: 9999 };"), ["2 layers"]);
  assert.deepEqual(tsx("<p>It's here</p>\n// zIndex: 9999\n<p>It isn't</p>"), []);
  assert.deepEqual(tsx("/* a\n b zIndex: 9999 */\nconst s = { zIndex: 9999 };"), ["3 layers"]);
  assert.deepEqual(found("i.html", "<!-- z-index: 9999 -->\n<p style=\"z-index: 9999\">"), ["2 layers"]);
});

test("addedLines reads the new line numbers of a diff without context", () => {
  const diff = ["diff --git a/x.css b/x.css", "--- a/x.css", "+++ b/x.css", "@@ -1,2 +1 @@", "-a", "-b", "+c", "@@ -9,0 +8,2 @@", "+d", "+++ e",
    "diff --git a/gone.css b/gone.css", "--- a/gone.css", "+++ /dev/null", "@@ -1 +0,0 @@", "-x",
    'diff --git "a/sp\\303\\251.css" "b/sp\\303\\251.css"', "--- /dev/null", '+++ "b/sp\\303\\251.css"', "@@ -0,0 +1 @@", "+z"].join("\n");
  assert.deepEqual([...addedLines(diff)].map(([path, lines]) => [path, [...lines]]), [["x.css", [1, 8, 9]], ["spé.css", [1]]]);
});

test("verdict: report only until the day it starts to block", () => {
  const hit = { path: "a.css", line: 3, rule: "layers", found: "z-index: 9999", ok: null };
  const day = (text) => new Date(`${text}T12:00:00Z`);
  const s = { blockFrom: "2027-01-02" };
  assert.equal(verdict([hit], s, day("2027-01-01")).code, 0);
  assert.match(verdict([hit], s, day("2027-01-01")).lines.join("\n"), /report only until 2027-01-02/i);
  assert.equal(verdict([hit], s, day("2027-01-02")).code, 1);
  assert.equal(verdict([hit], {}, day("2020-01-01")).code, 1);
  assert.equal(verdict([], s, day("2027-02-01")).code, 0);
  const text = verdict([hit, { ...hit, line: 9, ok: "above the wallet frame" }], {}, day("2027-02-01")).lines.join("\n");
  assert.match(text, /a\.css:3/); assert.match(text, new RegExp(RULES.layers.slice(0, 20)));
  assert.match(text, /a\.css:9.*above the wallet frame/);
  assert.equal(verdict([{ ...hit, ok: "above the wallet frame" }], {}, day("2027-02-01")).code, 0);
});

// Found in review.
test("transition: a value in code is read like one in a style sheet, and a variable by what it holds", () => {
  assert.deepEqual(tsx("const A = styled.a`\n  transition: 0.3s cubic-bezier(0.4, 0, 0.2, 1);\n`;"), ["2 transition"]);
  assert.deepEqual(tsx("const A = styled.a`\n  transition: opacity 0.3s, all 0.3s;\n`;"), ["2 transition"]);
  assert.deepEqual(tsx('<a style={{ transition: "opacity 0.2s, all 0.3s" }} />'), ["1 transition"]);
  assert.deepEqual(found("i.html", "<style>.b{transition:.3s}</style>"), ["1 transition"]);
  assert.deepEqual(css(":root { --t: color 0.2s ease; } .a { transition: var(--t); }"), []);
  assert.deepEqual(css(":root { --t: 0.2s ease; } .a { transition: var(--t); }"), ["1 transition"]);
  assert.deepEqual(tsx("const A = styled.a`\n  transition: 500ms opacity, 500ms transform;\n  transition: ${theme.fast};\n`;\nconst t = { transition: { duration: 0.2 } };"), []);
});
test("colour: other ways to write a fixed colour", () => {
  assert.deepEqual(css(".a { color: rgb(230, 0, 122); }\n.b { background: hsl(200 50% 50%); }\n.c { color: red; }\n.d { border: 1px solid white; }"), ["1 colour", "2 colour", "3 colour", "4 colour"]);
  assert.deepEqual(tsx('const s = { color: "rgb(255, 0, 0)" };\n<a className="bg-[rgb(255,0,0)]" />'), ["1 colour", "2 colour"]);
  assert.deepEqual(tsx('const W = "#ffffff";\nconst B = "#000000";\nconst p = { primary: "#fff", grid: "#222" };\nconst l = [\n  "#fff",\n];'), ["1 colour", "2 colour", "3 colour", "5 colour"]);
  assert.deepEqual(css(".a { color: rgb(var(--accent-rgb) / 0.5); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4); background: rgba(230, 0, 122, 0.15); color: transparent; color: currentColor; }\n.red { grid-area: red; }"), []);
  assert.deepEqual(tsx("const n = 'PR #1203ab'; const h = '/tx/' + hash + '#abc123'; root.querySelector('#fee'); $('#add');\nconst x = '#decade-list';\nconst color = '#dec-raw';"), []);
  assert.deepEqual(found("i.html", '<meta name="theme-color" content="#06070a" />'), []);
});
test("comments: a self-closing tag, a template and a pattern do not put the reader out of step", () => {
  assert.deepEqual(tsx("<Input value={v} /> {/* zIndex: 9999 */}"), []);
  assert.deepEqual(tsx("render(<Row {...p} />); expect(x).toBe(`a/b`);\n// never say hurry\nconst s = { zIndex: 9999 };"), ["3 layers"]);
  assert.deepEqual(tsx("const A = styled.div`\n  /* z-index: 9999; */\n  // z-index: 9999;\n  color: ${({ on }) => (on ? `a` : `b`)};\n  z-index: 9999;\n`;"), ["5 layers"]);
  assert.deepEqual(tsx("const q = text.replace(/[`'\"]/g, '');\n// zIndex: 9999\nconst s = { zIndex: 9999 };"), ["3 layers"]);
  assert.deepEqual(tsx("<p>See https://a.example/x</p>; const s = { zIndex: 9999 };"), ["1 layers"]);
  assert.deepEqual(css(".a::before { content: 'it\\'s'; } .b { z-index: 9999; }"), ["1 layers"]);
  assert.deepEqual(tsx("const u = `a//b`; const s = { zIndex: 9999 };"), ["1 layers"]);
  assert.deepEqual(tsx("const q = text.replace(/[`]/g, ''); // zIndex: 9999"), []);
});
test("numbers in props, short forms and sums", () => {
  assert.deepEqual(tsx("<Text fontSize={10} />\n<Modal zIndex={1000} />\n<i className=\"outline-0\" />"), ["1 small text", "2 layers", "3 focus"]);
  assert.deepEqual(css(".a { font: 600 10px/1.2 Inter, sans-serif; } .b { font: 600 14px/1.2 Inter; }"), ["1 small text"]);
  assert.deepEqual(tsx("const s = { fontSize: 1.5 * base };"), []);
});
test("pressure: a plain warning that nothing is guaranteed is honest, not pressure", () => {
  assert.deepEqual(tsx("<p>No guaranteed returns.</p>\n<p>We never promise guaranteed returns.</p>\n<p>There isn't a guaranteed yield.</p>"), []);
  assert.deepEqual(tsx("<p>Guaranteed APY</p>"), ["1 pressure"]);
});
test("browser dialog: a key of that name is not a function of that name", () => {
  assert.deepEqual(tsx("const words = { confirm: 'Yes' };\nif (confirm('Remove it?')) go();"), ["2 browser dialog"]);
});
test("a break that runs over lines counts when any of its lines is new, and its exception may sit on any", () => {
  const [hit] = checkText("a.css", ".a {\n  transition:\n    color 1s,\n    all 1s; /* ux-ok: the vendor frame needs it */\n}", base);
  assert.deepEqual([hit.line, hit.end, hit.ok], [2, 4, "the vendor frame needs it"]);
});
test("a very long line is read in a moment", () => {
  const start = Date.now();
  checkText("a.ts", 'var a={color:"#fff",b:"#e6007a",c:"x"};'.repeat(12000), base);
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});
test("verdict: names from a pull request cannot write GitHub commands", () => {
  const hit = { path: "src/a,line=7::b%0A.css", line: 1, rule: "layers", found: "z-index: 9999", ok: null };
  const out = (settings) => verdict([hit], settings, new Date("2027-01-01T00:00:00Z"), true).lines;
  assert.ok(out({}).some((line) => line.startsWith("::error file=src/a%2Cline=7%3A%3Ab%250A.css,line=1::")), out({}).join("\n"));
  assert.ok(out({ blockFrom: "2027-01-02" }).some((line) => line.startsWith("::warning file=")));
  assert.ok(verdict([{ ...hit, path: "::error::x" }], {}, new Date(), true).lines.every((line) => !/^\s*::error::x/.test(line)));
});

// The command itself, in a repository of its own.
const here = dirname(fileURLToPath(import.meta.url));
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "ux-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  mkdirSync(join(dir, "scripts")); mkdirSync(join(dir, "src"));
  cpSync(join(here, "ux-check.mjs"), join(dir, "scripts/ux-check.mjs"));
  writeFileSync(join(dir, "scripts/ux-check.config.mjs"), "export default { files: /^src\\//, skip: /\\.test\\./, tokens: [], gradients: 'none', rootPx: 16 };\n");
  writeFileSync(join(dir, "src/old.css"), ".old { z-index: 9999; }\n");
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "work");
  const check = (env = {}, ...args) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|UX_|TDD_|CI$)/.test(k)));
    const r = spawnSync(process.execPath, [join(dir, "scripts/ux-check.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { ...clean, ...env } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { dir, git, check, write: (path, text) => writeFileSync(join(dir, path), text) };
}
test("command: old breaks pass, a new one fails, committed or not", (t) => {
  const r = repo(t);
  assert.equal(r.check().code, 0, r.check().out);
  r.write("src/old.css", ".old { z-index: 9999; }\n.new { color: var(--a); }\n"); r.git("commit", "-qam", "fine");
  assert.equal(r.check().code, 0, r.check().out);
  r.write("src/new.css", ".n { z-index: 9999; }\n");
  assert.match(r.check().out, /src\/new\.css:1/); assert.equal(r.check().code, 1);
  r.git("add", "-A"); r.git("commit", "-qm", "break");
  assert.equal(r.check().code, 1);
  assert.doesNotMatch(r.check().out, /old\.css/);
  assert.match(r.check({}, "--all").out, /old\.css:1/);
});
test("command: a rule over several lines is new when one of its lines is", (t) => {
  const r = repo(t);
  r.write("src/t.css", ".a {\n  transition:\n    color 1s,\n    opacity 1s;\n}\n"); r.git("add", "-A"); r.git("commit", "-qm", "fine");
  r.git("branch", "-f", "main");
  r.write("src/t.css", ".a {\n  transition:\n    color 1s,\n    all 1s;\n}\n");
  assert.match(r.check().out, /src\/t\.css:2/); assert.equal(r.check().code, 1);
});
test("command: files outside the setting and tests are not read", (t) => {
  const r = repo(t);
  r.write("other.css", ".n { z-index: 9999; }\n"); r.write("src/a.test.tsx", "const s = { zIndex: 9999 };\n");
  assert.equal(r.check().code, 0, r.check().out);
});
test("command: on GitHub it compares a pull request with its base and skips a push", (t) => {
  const r = repo(t);
  r.write("src/new.css", ".n { z-index: 9999; }\n"); r.git("add", "-A"); r.git("commit", "-qm", "break");
  r.git("update-ref", "refs/remotes/origin/dev", "main"); r.git("branch", "-D", "main");
  const pull = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "dev" };
  assert.equal(r.check(pull).code, 1);
  assert.match(r.check(pull).out, /::error file=src\/new\.css,line=1/);
  assert.equal(r.check({ ...pull, GITHUB_EVENT_NAME: "push" }).code, 0);
  assert.match(r.check({ ...pull, GITHUB_EVENT_NAME: "push" }).out, /skipped/i);
});
test("command: a clone whose main repository has another name says so in its settings", (t) => {
  const r = repo(t);
  r.write("src/new.css", ".n { z-index: 9999; }\n"); r.git("add", "-A"); r.git("commit", "-qm", "break");
  r.git("update-ref", "refs/remotes/upstream/main", "HEAD");
  assert.equal(r.check().code, 1);
  r.write("scripts/ux-check.config.mjs", "export default { files: /^src\\//, skip: /\\.test\\./, tokens: [], gradients: 'none', rootPx: 16, bases: ['upstream/main', 'main'] };\n");
  assert.equal(r.check().code, 0, r.check().out);
});
test("command: a base it cannot find is a failure, never a pass", (t) => {
  const r = repo(t);
  assert.equal(r.check({ GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "nowhere" }).code, 1);
  assert.match(r.check({ UX_BASE: "nowhere" }).out, /nowhere/);
  assert.equal(r.check({ UX_BASE: "nowhere" }).code, 1);
  assert.equal(r.check({ UX_BASE: "main" }).code, 0);
});

test("command: a pull request cannot hide a file from the check", (t) => {
  const r = repo(t);
  r.write(".gitattributes", "src/** -diff\n"); r.write("src/new.css", ".n { z-index: 9999; }\n");
  r.write("src/nul.css", "/* \0 */\n.n { z-index: 9999; }\n"); r.git("add", "-A"); r.git("commit", "-qm", "hidden");
  assert.equal(r.check().code, 1);
  assert.match(r.check().out, /src\/new\.css:1/); assert.match(r.check().out, /src\/nul\.css:2/);
});
test("command: a moved file keeps its old lines; a special name is read", (t) => {
  const r = repo(t);
  r.git("mv", "src/old.css", "src/moved.css"); r.git("commit", "-qm", "move");
  assert.equal(r.check().code, 0, r.check().out);
  r.write("src/sp\u00e9 x.css", ".n { z-index: 9999; }\r\n.o { color: var(--a); }"); r.git("add", "-A"); r.git("commit", "-qm", "name");
  assert.match(r.check().out, /src\/sp\u00e9 x\.css:1/);
});
test("command: a link is not followed", (t) => {
  const r = repo(t);
  symlinkSync("../../outside.css", join(r.dir, "src/link.css")); r.git("add", "-A"); r.git("commit", "-qm", "link");
  assert.equal(r.check().code, 0, r.check().out);
});
test("command: a merge queue is checked too", (t) => {
  const r = repo(t);
  r.write("src/new.css", ".n { z-index: 9999; }\n"); r.git("add", "-A"); r.git("commit", "-qm", "break");
  assert.equal(r.check({ GITHUB_EVENT_NAME: "merge_group" }).code, 1);
});
