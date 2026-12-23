// A small brace-aware reader for nginx.conf, so that a location holding a
// nested `if` block is read whole. Comments are dropped; quoted strings are
// kept as they are, so a `;` or a brace inside one is not a delimiter.
export function parseNginx(text) {
    const tokens = text.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[^\n]*|[{};]|(?:[^\s{};"'#]|\{\d+(?:,\d*)?\})+/g) || [];
    const root = [], stack = [root];
    let words = [];
    for (const t of tokens) {
        if (t.startsWith('#')) continue;
        if (t === ';') { stack.at(-1).push({ words }); words = []; }
        else if (t === '{') { const node = { words, body: [] }; stack.at(-1).push(node); stack.push(node.body); words = []; }
        else if (t === '}') { stack.pop(); words = []; }
        else words.push(t);
    }
    return root;
}

export const render = node => node.words.join(' ') + (node.body ? ' { ' + node.body.map(render).join(' ') + ' }' : ';');

// The `server` blocks that listen on a port, and every location inside one.
export const serverOn = (tree, port) => tree.find(n => n.words[0] === 'server' &&
    n.body.some(d => d.words[0] === 'listen' && d.words[1] === String(port)));
export const locationsIn = (server, match) => server.body.filter(n => n.words[0] === 'location' && match(n.words.slice(1).join(' ')));
