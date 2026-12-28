// What a crawler gets for a URL, computed from nginx.conf itself: the maps, the try_files order and the sub_filter
// lines of `location /` on one port, applied to the shells the build wrote. test/item-shells.test.js also runs the same
// questions through a real nginx when NGINX_BIN names one, so this reader is checked against the program it imitates.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseNginx, serverOn, locationsIn } from './nginx-blocks.js';

const unquote = (w) => w.replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1');
// PCRE's \z (the very end) is what `$` means in JavaScript without the m flag.
const toJs = (rx) => new RegExp(rx.replace(/\\z/g, '$'));

export function nginxServe(conf, dist, port) {
    const tree = parseNginx(conf);
    const maps = new Map(tree.filter(n => n.words[0] === 'map' && n.words[1] === '$uri').map(n => [n.words[2].slice(1), n.body]));
    const [spa] = locationsIn(serverOn(tree, port), m => m === '/');
    const dir = (name) => spa.body.filter(n => n.words[0] === name).map(n => n.words.slice(1).map(unquote));
    const tries = dir('try_files')[0];
    const filters = dir('sub_filter');
    const every = dir('sub_filter_once').some(w => w[0] === 'off');

    const vars = (uri, kept = {}) => {
        const known = { ...kept, uri };
        const expand = (s) => s.replace(/\$([a-z0-9_]+)/g, (_, v) => {
            if (!(v in known) && maps.has(v)) known[v] = value(maps.get(v));
            return known[v] ?? '';
        });
        const value = (body) => {
            let fallback = '';
            for (const { words: [key, val] } of body) {
                const k = unquote(key);
                if (k === 'default') { fallback = unquote(val); continue; }
                if (k.startsWith('~')) {
                    const m = toJs(k.slice(1)).exec(uri);
                    if (!m) continue;
                    Object.assign(known, m.groups);
                } else if (k !== uri) continue;
                return expand(unquote(val));
            }
            return expand(fallback);
        };
        return expand;
    };
    const isFile = (u) => { const f = path.join(dist, u); return existsSync(f) && statSync(f).isFile(); };

    const sets = dir('set');
    return (uri) => {
        const expand = vars(uri);
        const kept = Object.fromEntries(sets.map(([name, val]) => [name.slice(1), expand(val)]));
        const file = uri === '/' ? '/index.html'
            : tries.slice(0, -1).map(expand).find(u => u && !u.endsWith('/') && isFile(u)) || tries.at(-1);
        // try_files changes $uri to the file it found, and the body is filtered after that: only a variable `set` before
        // it still speaks of the address that was asked for.
        const later = vars(file, kept);
        let html = readFileSync(path.join(dist, file), 'utf8');
        for (const [from, to] of filters) html = every ? html.split(from).join(later(to)) : html.replace(from, () => later(to));
        return { file, html };
    };
}
