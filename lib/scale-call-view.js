import { scaleCalls, scaleDefault, encodeScaleCall } from './scale-params.js';
import { mountScaleFields } from './scale-params-view.js';

// Read-only workbench. It receives a registry, not a wallet or submission API.
// A stale draft is discarded, never rebound to new metadata without review.
export function mountScaleCallWorkspace(root, { getContext, writeText, watch } = {}) {
    const doc = root.ownerDocument, win = doc.defaultView;
    const controller = new win.AbortController();
    const make = (tag, text, attr) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; if (attr) el.setAttribute(attr, ''); return el; };
    const on = (el, event, fn) => el.addEventListener(event, fn, { signal: controller.signal });
    const form = make('form'); form.className = 'scale-workspace';
    const heading = make('h2', 'Encode a call'); heading.className = 'rt-h2';
    const note = make('p', 'Preview call data for the current runtime. Amounts use raw integer units. Encoding does not send a transaction or grant permission to execute it.'); note.className = 'scale-hint';
    const runtime = make('p', '', 'data-scale-runtime'); runtime.className = 'scale-hint';
    const pickers = make('div'); pickers.className = 'scale-pickers';
    function labelled(parent, label, tag, attr) { const wrap = make('label', label); wrap.className = 'scale-field'; const el = make(tag, undefined, attr); wrap.append(el); parent.append(wrap); return el; }
    const pallet = labelled(pickers, 'Pallet', 'select', 'data-scale-pallet');
    const method = labelled(pickers, 'Call', 'select', 'data-scale-method');
    const docs = make('p'); docs.className = 'scale-hint';
    const fields = make('div'), actions = make('div'); actions.className = 'scale-actions';
    const encode = make('button', 'Encode call', 'data-scale-encode'); encode.type = 'submit'; encode.className = 'ui-action';
    const reload = make('button', 'Load current runtime', 'data-scale-reload'); reload.type = 'button'; reload.className = 'ui-action';
    const status = make('p', '', 'data-scale-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const output = labelled(form, 'Encoded call (hex)', 'textarea', 'data-scale-output'); output.readOnly = true; output.rows = 3; output.spellcheck = false;
    const copy = make('button', 'Copy call data', 'data-scale-copy'); copy.type = 'button'; copy.className = 'ui-action';
    actions.append(encode, copy, reload);
    form.prepend(heading, note, runtime, pickers, docs, fields, actions, status);
    root.replaceChildren(form);
    let context = null, signature = '', editor = null, calls = [], revision = 0, destroyed = false, loadedOnce = false;
    const key = c => [c?.genesisHash, c?.specVersion, c?.transactionVersion].map(String).join(':');
    const options = (select, values) => select.replaceChildren(...['', ...values].map(v => { const o = make('option', v || 'Choose…'); o.value = v; return o; }));
    const clearOutput = () => { revision++; output.value = ''; copy.disabled = true; status.textContent = ''; };
    function invalidate(message) {
        clearOutput(); editor?.destroy(); editor = null; context = null;
        pallet.disabled = true; method.disabled = true; encode.disabled = true; docs.textContent = '';
        status.textContent = message || 'The runtime or connection changed. Load the current runtime and enter the arguments again.';
    }
    function current() {
        if (destroyed) return false;
        const now = getContext?.();
        if (!context || !now?.registry || now.error || key(now) !== signature || now.registry !== context.registry || now.metadata !== context.metadata) {
            invalidate(now?.error); return false;
        }
        return true;
    }
    function selectMethod() {
        clearOutput(); editor?.destroy(); editor = null;
        const c = calls.find(c => c.pallet === pallet.value && c.method === method.value);
        docs.textContent = c?.docs || '';
        if (c) editor = mountScaleFields(fields, { registry: context.registry, fields: c.fields,
            value: Object.fromEntries(c.fields.map(f => [f.name, scaleDefault(context.registry, f.type)])), onChange: clearOutput });
        encode.disabled = !c;
    }
    function load() {
        if (destroyed) return;
        const next = getContext?.();
        if (!next?.registry || next.error) { invalidate(next?.error || 'Waiting for the mainnet connection. Load the runtime when the connection is ready.'); return; }
        clearOutput(); editor?.destroy(); editor = null;
        context = { ...next }; signature = key(next); loadedOnce = true;
        calls = scaleCalls(next.registry);
        options(pallet, [...new Set(calls.map(c => c.pallet))]); options(method, []);
        pallet.disabled = false; method.disabled = false; encode.disabled = true;
        runtime.textContent = `Current runtime · spec ${next.specVersion} · transaction version ${next.transactionVersion}`;
        docs.textContent = ''; status.textContent = 'Choose a pallet and call to enter its arguments.';
    }
    function refresh() {
        if (destroyed) return;
        if (!loadedOnce) load();
        else if (context) current();
    }
    on(pallet, 'change', () => {
        if (!current()) return;
        options(method, calls.filter(c => c.pallet === pallet.value).map(c => c.method)); selectMethod(); method.focus();
    });
    on(method, 'change', () => { if (current()) selectMethod(); });
    on(reload, 'click', load);
    on(form, 'submit', event => {
        event.preventDefault(); if (!current() || !editor) return;
        clearOutput();
        const result = encodeScaleCall(context.registry, { pallet: pallet.value, method: method.value, args: editor.value() });
        if (!result.ok) {
            status.textContent = result.errors.map(e => `${e.path || 'Call'}: ${e.message}`).join(' ');
            editor.showErrors(result.errors); return;
        }
        editor.showErrors([]); output.value = result.hex; copy.disabled = false;
        status.textContent = `Encoded ${(result.hex.length - 2) / 2} bytes. Review the call before using it elsewhere.`;
    });
    on(copy, 'click', async () => {
        if (!current() || !output.value) return;
        const start = revision, bytes = output.value;
        try {
            await (writeText || (text => win.navigator.clipboard.writeText(text)))(bytes);
            if (revision === start && current()) status.textContent = 'Call data copied.';
        } catch (_) {
            if (revision === start && current()) { status.textContent = 'Could not copy. Select the encoded call and copy it manually.'; output.focus(); output.select(); }
        }
    });
    load();
    const stop = watch?.(refresh);
    return { refresh, destroy() { if (destroyed) return; destroyed = true; revision++; stop?.(); controller.abort(); editor?.destroy(); root.replaceChildren(); } };
}
