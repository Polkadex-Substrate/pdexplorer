import { SCALE_LIMITS, scaleCalls, scaleType, scaleDefault, variantDefault } from './scale-params.js';
import { language, label as translate } from './parity-language.js';

let mountId = 0;
export function mountScaleFields(root, { registry, fields, value, importCall, onChange = () => {}, path = 'args' }) {
    const doc = root.ownerDocument, prefix = 'scale-' + (++mountId) + '-', controls = new Map();
    const locale = language(doc), tr = text => translate(locale, text);
    const controller = new doc.defaultView.AbortController();
    const handlers = new WeakMap();
    let nextId = 0, destroyed = false;
    const model = value ?? Object.fromEntries(fields.map(f => [f.name, scaleDefault(registry, f.type)]));
    const make = (tag, text, className) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; };
    const action = text => {
        const button = make('button', text, 'ui-action');
        button.type = 'button'; button.lang = locale;
        return button;
    };
    // Delegation lets removed controls and their closures be collected, and
    // ignores late events from a subtree replaced by an enum/list change.
    const listen = (el, event, fn) => { const map = handlers.get(el) || {}; map[event] = fn; handlers.set(el, map); };
    for (const event of ['input', 'change', 'click']) root.addEventListener(event, e => {
        for (let el = e.target; el && el !== root; el = el.parentElement) {
            const fn = handlers.get(el)?.[event]; if (fn) { fn(e); break; }
        }
    }, { signal: controller.signal });
    const clearErrors = () => controls.forEach(({ input, error }) => { input.removeAttribute('aria-invalid'); error.hidden = true; error.textContent = ''; });
    const changed = () => { if (!destroyed) { clearErrors(); onChange(model); } };
    function control(parent, label, p, tag = 'input', lang) {
        const wrap = make('div', undefined, 'scale-field'), id = prefix + (++nextId);
        const text = make('label', label); text.htmlFor = id;
        if (lang) text.lang = lang;
        const input = make(tag); input.id = id; input.dataset.scalePath = p;
        if (tag === 'input') { input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; }
        const error = make('p', '', 'scale-error'); error.id = id + '-error'; error.hidden = true; error.setAttribute('role', 'alert');
        input.setAttribute('aria-describedby', error.id);
        wrap.append(text, input, error); parent.append(wrap); controls.set(p, { input, error });
        return input;
    }
    const options = (select, names, selected) => {
        select.replaceChildren(...names.map(name => { const o = make('option', name); o.value = name; return o; })); select.value = selected;
    };
    const removeControls = p => { for (const key of controls.keys()) if (key === p || key.startsWith(p + '.') || key.startsWith(p + '[')) controls.delete(key); };
    const group = (parent, label) => { const fs = make('fieldset', undefined, 'scale-group'); fs.append(make('legend', label)); parent.append(fs); return fs; };
    function renderFields(parent, fs, data, p, depth, named = true) {
        fs.forEach((f, i) => render(parent, f.type, data[named ? f.name : i], v => { data[named ? f.name : i] = v; },
            named ? `${p}.${f.name}` : `${p}[${i}]`, f.name, depth + 1));
    }
    function renderVariant(parent, variant, data, set, p, depth) {
        const fs = variant.fields;
        if (!fs.length) { parent.append(make('p', 'No value required.', 'scale-hint')); return; }
        if (fs.length === 1 && !fs[0].named) render(parent, fs[0].type, data, set, p, variant.name, depth + 1);
        else renderFields(parent, fs, data, p, depth, fs[0].named);
    }
    function renderCall(parent, data, set, p, label, depth) {
        const fs = group(parent, label), all = scaleCalls(registry);
        const pallet = control(fs, 'Pallet', p + '.pallet', 'select');
        const method = control(fs, tr('Call'), p + '.method', 'select', locale);
        for (const picker of [pallet, method]) picker.setAttribute('aria-required', 'true');
        const args = make('div'); fs.append(args);
        let draft = data || { pallet: '', method: '', args: {} };
        options(pallet, ['', ...new Set(all.map(c => c.pallet))], draft.pallet);
        function draw(reset) {
            const choices = all.filter(c => c.pallet === pallet.value);
            options(method, ['', ...choices.map(c => c.method)], reset ? '' : draft.method);
            drawArgs(reset);
        }
        function drawArgs(reset) {
            removeControls(p + '.args'); args.replaceChildren();
            const c = all.find(c => c.pallet === pallet.value && c.method === method.value);
            if (reset || !draft) draft = { pallet: pallet.value, method: method.value, args: c ? Object.fromEntries(c.fields.map(f => [f.name, scaleDefault(registry, f.type)])) : {} };
            if (c) renderFields(args, c.fields, draft.args, p + '.args', depth + 1);
            set(c ? draft : null);
        }
        draw(false);
        listen(pallet, 'change', () => { draw(true); changed(); method.focus(); });
        listen(method, 'change', () => { drawArgs(true); changed(); });
    }
    function render(parent, id, data, set, p, label, depth) {
        if (root.querySelectorAll('.scale-field, .scale-group').length >= SCALE_LIMITS.nodes || depth > SCALE_LIMITS.depth) {
            parent.append(make('p', 'Editor nesting or node limit reached. Remove items or choose a simpler value.', 'scale-error')); return;
        }
        const t = scaleType(registry, id), title = `${label} · ${t.label}`;
        if (t.kind === 'alias' || t.kind === 'compact') return render(parent, t.inner, data, set, p, label, depth + 1);
        if (['integer', 'account', 'text', 'char'].includes(t.kind)) {
            const input = control(parent, title, p); input.value = data ?? '';
            input.maxLength = t.kind === 'integer' ? 80 : t.kind === 'account' ? 200 : SCALE_LIMITS.bytes;
            if (t.kind === 'integer') input.inputMode = t.signed ? 'text' : 'numeric';
            listen(input, 'input', () => { set(input.value); changed(); }); return;
        }
        if (t.kind === 'unit') { parent.append(make('p', `${label}: no value required.`, 'scale-hint')); return; }
        if (t.kind === 'bool') {
            const select = control(parent, title, p, 'select'); options(select, ['false', 'true'], String(data));
            listen(select, 'change', () => { set(select.value === 'true'); changed(); }); return;
        }
        if (t.kind === 'bytes') {
            const fs = group(parent, title), mode = control(fs, 'Input format', p + '.mode', 'select');
            const input = control(fs, t.length === undefined ? 'Bytes' : `Exactly ${t.length} bytes`, p, 'textarea');
            let draft = data || { mode: 'hex', value: '' }; input.value = draft.value; input.maxLength = SCALE_LIMITS.bytes * 2 + 2;
            options(mode, ['hex', 'text'], draft.mode);
            listen(mode, 'change', () => { draft = { mode: mode.value, value: '' }; input.value = ''; set(draft); changed(); input.focus(); });
            listen(input, 'input', () => { draft = { mode: mode.value, value: input.value }; set(draft); changed(); }); return;
        }
        if (t.kind === 'option' || t.kind === 'enum') {
            const fs = group(parent, title), select = control(fs, t.kind === 'option' ? 'Optional value' : 'Variant', p, 'select');
            const inner = make('div'); fs.append(inner);
            let draft = data || scaleDefault(registry, id);
            const names = t.kind === 'option' ? ['None', 'Some'] : t.variants.map(v => v.name);
            options(select, names, t.kind === 'option' ? (draft.some ? 'Some' : 'None') : draft.variant);
            function draw(reset) {
                for (const name of names) removeControls(p + '.' + name);
                inner.replaceChildren();
                if (t.kind === 'option') {
                    if (reset) draft = select.value === 'Some' ? { some: true, value: scaleDefault(registry, t.inner) } : { some: false };
                    if (draft.some) render(inner, t.inner, draft.value, v => { draft.value = v; }, p + '.Some', 'Some', depth + 1);
                } else {
                    const variant = t.variants.find(v => v.name === select.value);
                    if (!variant) return;
                    if (reset) draft = { variant: variant.name, value: variantDefault(registry, variant) };
                    renderVariant(inner, variant, draft.value, v => { draft.value = v; }, p + '.' + variant.name, depth + 1);
                }
                set(draft);
            }
            draw(false); listen(select, 'change', () => { draw(true); changed(); }); return;
        }
        if (t.kind === 'call') return renderCall(parent, data, set, p, title, depth + 1);
        if (t.kind === 'struct' || t.kind === 'tuple') {
            const fs = group(parent, title), draft = data || scaleDefault(registry, id);
            renderFields(fs, t.fields, draft, p, depth, t.kind === 'struct'); set(draft); return;
        }
        if (t.kind === 'vec' || t.kind === 'array') {
            const fs = group(parent, title), items = make('div'), draft = data || [];
            fs.append(items);
            const add = action(tr('Add item')); add.dataset.scaleAdd = p;
            if (t.kind === 'vec') fs.append(add);
            const calls = t.kind === 'vec' && scaleType(registry, t.inner).kind === 'call';
            let capacityWarning;
            if (calls && importCall) {
                const details = make('details'), label = make('label', tr('Call hex or exported call JSON'), 'scale-field');
                const input = make('textarea'), button = action(tr('Insert call')), error = make('p','','scale-error');
                input.dataset.batchInput = p; input.dataset.inputKind = 'code'; input.rows = 2; input.spellcheck = false;
                details.lang = locale; button.dataset.batchImport = p;
                error.dataset.batchError = p; error.setAttribute('role','alert');
                error.id = prefix + (++nextId) + '-import-error';
                input.setAttribute('aria-describedby', error.id);
                label.append(input); details.append(make('summary', tr('Import a call')), label, button, error); fs.append(details);
                const clearImportError = () => { capacityWarning = null; input.removeAttribute('aria-invalid'); error.textContent = ''; };
                listen(input, 'input', clearImportError);
                listen(button,'click',()=>{
                    clearImportError();
                    if (draft.length >= SCALE_LIMITS.items) {
                        capacityWarning = error; error.lang = locale;
                        error.textContent = tr('Remove a call before adding another.'); return;
                    }
                    let value;
                    try { value = importCall(input.value); }
                    catch (e) {
                        input.setAttribute('aria-invalid', 'true');
                        error.lang = 'en'; error.textContent = e.message;
                        input.focus(); return;
                    }
                    draft.push(value); input.value = '';
                    draw(draft.length-1); changed();
                });
            }
            function draw(focusIndex) {
                removeControls(p); items.replaceChildren();
                draft.forEach((v, i) => {
                    const item = tr('Item') + ' ' + (i + 1);
                    const row = group(items, item), itemPath = `${p}[${i}]`;
                    row.firstElementChild.lang = locale;
                    render(row, t.inner, v, next => { draft[i] = next; }, itemPath, item, depth + 1);
                    if (t.kind === 'vec') {
                        if (calls && draft.length > 1) {
                            for (const step of [-1,1]) {
                                const to = i + step, direction = step < 0 ? 'up' : 'down';
                                const move = action(tr('Move ' + direction));
                                move.disabled = to < 0 || to >= draft.length;
                                move.setAttribute('aria-label', tr('Move item {n} ' + direction).replace('{n}', String(i + 1)));
                                move.setAttribute('data-move-' + direction,String(i));
                                row.append(move);
                                listen(move,'click',()=>{
                                    if (move.disabled) return;
                                    [draft[i],draft[to]] = [draft[to],draft[i]];
                                    draw(to); changed();
                                });
                            }
                        }
                        const remove = action(tr('Remove item') + ' ' + (i + 1)); remove.dataset.scaleRemove = itemPath;
                        row.append(remove); listen(remove, 'click', () => { draft.splice(i, 1); draw(); changed(); add.focus(); });
                    }
                });
                add.disabled = draft.length >= SCALE_LIMITS.items;
                if (!add.disabled && capacityWarning) { capacityWarning.textContent = ''; capacityWarning = null; }
                set(draft);
                if (focusIndex !== undefined) items.children[focusIndex]?.querySelector('input,select,textarea,button')?.focus();
            }
            draw(); listen(add, 'click', () => { if (draft.length >= SCALE_LIMITS.items) return; draft.push(scaleDefault(registry, t.inner)); draw(draft.length - 1); changed(); }); return;
        }
        parent.append(make('p', `Unsupported type: ${t.label}. Nothing can be encoded until this field is supported.`, 'scale-error'));
    }
    root.replaceChildren(); root.classList.add('scale-fields'); renderFields(root, fields, model, path, 0);
    return {
        value: () => model,
        showErrors(errors) {
            clearErrors(); let first;
            for (const e of errors) {
                // An incomplete nested call reports its parent path. Keep a
                // selected pallet and direct the user to the missing method.
                const pallet = controls.get(e.path + '.pallet'), method = controls.get(e.path + '.method');
                const missing = pallet?.input.value && !method?.input.value ? method : pallet;
                const found = controls.get(e.path) || missing || [...controls].find(([p]) => p.startsWith(e.path + '.') || e.path.startsWith(p + '.'))?.[1];
                if (!found) continue;
                found.input.setAttribute('aria-invalid', 'true'); found.error.textContent = e.message; found.error.hidden = false;
                first ||= found.input;
            }
            first?.focus();
        },
        destroy() { destroyed = true; controller.abort(); controls.clear(); root.replaceChildren(); }
    };
}
