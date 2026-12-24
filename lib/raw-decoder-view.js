import { archiveRuntime, importedRuntime, liveRuntime, rawIdentity, decodeRaw, exportRaw } from './raw-decoder.js';

import { escapeHtml } from './html-escape.js';
import { pageHeadHtml } from './ui-parts.js';

export function decoderPageHtml(qBlock, qMethod) {
    return `
        ${pageHeadHtml({ title: 'Extrinsic decoder', esc: escapeHtml, meta: ['Decode an extrinsic or a call.'] })}
        <div class="cs-panel glass">
            <div class="cs-controls">
                <label class="cs-field">
                    <span>Block <em>number or hash</em></span>
                    <input id="dec-block" data-input-kind="ref" type="text" placeholder="e.g. 12250870 or 0x…" value="${escapeHtml(qBlock)}" autocomplete="off">
                </label>
                <label class="cs-field">
                    <span>Filter by method <em>optional</em></span>
                    <input id="dec-method" data-input-kind="search" type="text" placeholder="e.g. submit_snapshot" value="${escapeHtml(qMethod)}" autocomplete="off">
                </label>
            </div>
            <div class="cs-actions">
                <button id="dec-run" class="ui-action" type="button">Decode</button>
                <button id="dec-copy" class="validate-secondary" type="button">Copy link</button>
                <span class="cs-export" id="dec-export" hidden>
                    <span class="cs-export-label">Export</span>
                    <button id="dec-dl-json" class="validate-secondary" type="button"><i class='bx bx-download' aria-hidden="true"></i>JSON</button>
                </span>
                <span id="dec-status" class="cs-status"></span>
            </div>
            <div class="cs-docs"><i class='bx bx-info-circle'></i> Method matching ignores case and underscores: <code>submit_snapshot</code> and <code>submitSnapshot</code> both work.</div>
        </div>
        <div id="dec-raw" class="cs-panel glass"></div>
        <div id="dec-result" class="cs-result"></div>
    `;
}

export function mountRawDecoder(root, { getApi, watch, download }) {
    const doc = root.ownerDocument;
    root.innerHTML = `<details class="validate-disclosure raw-panel">
        <summary>Decode raw data</summary>
        <form>
            <div class="scale-pickers">
                <div class="scale-field"><label for="raw-kind">Data type</label><select id="raw-kind" data-raw-kind>
                    <option value="">Choose type</option>
                    <option value="call">Call</option>
                    <option value="unsigned">Unsigned extrinsic</option>
                    <option value="signed">Signed extrinsic</option>
                    <option value="payload">Signing payload (v4)</option>
                    <option value="encoded-payload">Signing payload (v4, length-prefixed call)</option>
                </select></div>
                <div class="scale-field"><label for="raw-source">Metadata</label><select id="raw-source" data-raw-source>
                    <option value="live">Current runtime</option>
                    <option value="archive">Historical block</option>
                    <option value="import">Import metadata</option>
                </select></div>
            </div>
            <div data-archive hidden><label class="scale-field">Block number or hash<input data-raw-block data-input-kind="ref" autocomplete="off"></label></div>
            <div data-import hidden><label class="scale-field">Metadata capture (JSON)<input type="file" accept=".json" data-raw-metadata></label></div>
            <label class="scale-field">Hex or exported JSON<textarea rows="4" data-raw-input data-input-kind="code" autocomplete="off" spellcheck="false"></textarea></label>
            <details><summary>Load a file</summary><label class="scale-field">Transaction file<input type="file" accept=".hex,.txt,.json" data-raw-file></label></details>
            <p class="scale-hint">Raw hex uses the selected metadata. Check the network and spec.</p>
            <div class="scale-actions"><button type="submit" class="ui-action" data-raw-run>Decode data</button></div>
            <p role="status" data-raw-status></p>
        </form>
        <div data-raw-output></div>
    </details>`;
    const q = s => root.querySelector(s);
    const form = q('form'), input = q('[data-raw-input]'), source = q('[data-raw-source]');
    const kind = q('[data-raw-kind]'), status = q('[data-raw-status]'), output = q('[data-raw-output]');
    const metadata = q('[data-raw-metadata]'), file = q('[data-raw-file]'), run = q('[data-raw-run]');
    let revision = 0;
    const reset = () => {
        revision++;
        output.replaceChildren();
        status.textContent = '';
        run.disabled = false;
        q('[data-archive]').hidden = source.value !== 'archive';
        q('[data-import]').hidden = source.value !== 'import';
    };
    const clear = event => { if (event.target !== file) reset(); };
    form.oninput = form.onchange = clear;
    const stop = watch(reset);
    file.onchange = async () => {
        reset();
        const start = revision, selected = file.files?.[0];
        if (!selected) return;
        input.value = '';
        file.value = '';
        try {
            if (selected.size > 134000) throw new Error();
            const text = await selected.text();
            if (revision === start) input.value = text;
        } catch {
            if (revision === start) status.textContent = 'Choose a small hex or JSON file.';
        }
    };
    async function runtime(api) {
        if (source.value === 'archive') {
            try { return await archiveRuntime(api, q('[data-raw-block]').value.trim()); }
            catch { throw new Error('Could not load historical metadata. Check the block and archive access.'); }
        }
        if (source.value === 'import') {
            const capture = metadata.files?.[0];
            if (!capture || capture.size > 8388608) throw new Error('Select a metadata capture up to 8 MB.');
            let data;
            try { data = JSON.parse(await capture.text()); }
            catch { throw new Error('Choose a valid metadata JSON capture.'); }
            return importedRuntime(data, api);
        }
        return liveRuntime(api);
    }
    function render(o, ctx) {
        const make = (tag, text) => { const e = doc.createElement(tag); e.textContent = text; return e; };
        const title = make('h3', o.call.pallet + '.' + o.call.method);
        title.tabIndex = -1;
        output.append(title, make('p', 'Polkadex mainnet · Spec ' + ctx.specVersion + ' · Transaction version ' + ctx.transactionVersion));
        if (o.kind === 'signed') output.append(make('p', 'Signed extrinsic. Signature and execution are unverified.'));
        else if (o.kind.endsWith('payload')) output.append(make('p', 'Signing payload. No signature included.'));
        const section = (label, data, open = false) => {
            const details = doc.createElement('details');
            details.open = open;
            details.append(make('summary', label), make('pre', JSON.stringify(data, null, 2)));
            output.append(details);
        };
        section('Arguments', o.call.args, true);
        if (o.details) section('Fields and extensions', { ...o.details, extensions:o.extensions });
        section('Runtime and bytes', { ...o.runtime, blockHash:ctx.blockHash, version:o.version, call:o.callHex, original:o.hex });
        const actions = doc.createElement('div');
        actions.className = 'scale-actions';
        let match = false;
        try {
            const current = rawIdentity(liveRuntime(getApi()));
            match = Object.keys(current).every(k => current[k] === o.runtime[k]);
        } catch { /* Imported data can be inspected offline. */ }
        if (match && o.fragment.length < 8100) {
            const edit = make('a', 'Edit call only');
            edit.dataset.rawEdit = ''; edit.className = 'ui-action'; edit.target = '_blank';
            edit.rel = 'noopener noreferrer'; edit.href = '/runtime' + o.fragment;
            actions.append(edit);
        } else output.append(make('p', match ? 'Call too large for a link.' : 'Editing requires matching live metadata.'));
        for (const format of ['json','hex']) {
            const button = make('button', 'Download ' + format.toUpperCase());
            button.type = 'button'; button.className = 'ui-action'; button.setAttribute('data-raw-' + format, '');
            button.onclick = () => download('polkadex-' + o.kind + '.' + format, exportRaw(o, format),
                format === 'json' ? 'application/json' : 'text/plain');
            actions.append(button);
        }
        output.append(actions); title.focus();
    }
    form.onsubmit = async event => {
        event.preventDefault();
        reset();
        const start = revision;
        if (!kind.value) { status.textContent = 'Select a data type.'; kind.focus(); return; }
        run.disabled = true;
        status.textContent = 'Decoding…';
        try {
            const ctx = await runtime(getApi());
            if (revision !== start) return;
            const result = decodeRaw(ctx, kind.value, input.value);
            status.textContent = '';
            render(result, ctx);
        } catch (e) {
            if (revision === start) status.textContent = e.message;
        } finally { if (revision === start) run.disabled = false; }
    };
    return { destroy() { revision++; stop(); root.replaceChildren(); } };
}
