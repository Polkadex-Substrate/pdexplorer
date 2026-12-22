const matching = (rows, text) => rows.filter(row =>
    [row.name, row.address, row.group, ...row.tags].join(' ').toLowerCase().includes(text.trim().toLowerCase()));
function node(doc, tag, text) {
    const el = doc.createElement(tag);
    el.textContent = text;
    return el;
}
function action(doc, name, label, click) {
    const el = node(doc,'button',label);
    el.type = 'button'; el.className = 'ui-action';
    el.setAttribute('data-contact-' + name,'');
    el.onclick = click;
    return el;
}
const addressLine = row => 'Polkadex mainnet · ' + row.address;
export function pickContact(doc, book) {
    const dialog = doc.createElement('dialog');
    dialog.className = 'contact-picker';
    dialog.setAttribute('aria-label','Choose a contact');
    dialog.innerHTML = `<h2>Choose a contact</h2>
        <label class="scale-field">Find contact<input data-input-kind="search" autocomplete="off"></label>
        <div data-results></div><button class="ui-action" type="button" data-close>Cancel</button>`;
    doc.body.append(dialog);
    const find = dialog.querySelector('input'), results = dialog.querySelector('[data-results]');
    return new Promise(resolve => {
        function close(address) {
            dialog.close();
            dialog.remove();
            resolve(address);
        }
        dialog.querySelector('[data-close]').onclick = () => close(null);
        dialog.onkeydown = event => {
            if (event.key === 'Tab' || event.key === 'Escape') event.stopPropagation();
        };
        dialog.oncancel = event => { event.preventDefault(); close(null); };
        function draw() {
            results.replaceChildren();
            try {
                const rows = matching(book.list(),find.value);
                if (!rows.length) results.textContent = find.value ? 'No matches.' : 'Add contacts on Watchlist.';
                for (const row of rows) {
                    const button = action(doc,'choice',row.name,() => {
                        try {
                            const current = book.find(row.address);
                            if (current && current.name === row.name) return close(row.address);
                            draw(); find.focus();
                        } catch (e) { results.textContent = e.message; }
                    });
                    button.append(node(doc,'span',addressLine(row)));
                    results.append(button);
                }
            } catch (error) { results.textContent = error.message; }
        }
        find.oninput = draw; draw();
        dialog.showModal(); find.focus();
    });
}

export function mountContacts(root, { book, download }) {
    const doc = root.ownerDocument;
    root.setAttribute('data-private-contacts','');
    root.innerHTML = `<details class="contact-panel validate-disclosure glass">
        <summary>Private contacts</summary>
        <p class="scale-hint">Saved in this browser. Keep backups private and never include secrets.</p>
        <div class="scale-actions"><button type="button" class="ui-action" data-contact-add>Add contact</button></div>
        <form hidden>
            <div class="scale-pickers">
                <label class="scale-field">Name<input name="name" data-input-kind="text" maxlength="64" required autocomplete="off"></label>
                <label class="scale-field">Polkadex mainnet address<input name="address" data-input-kind="address" required spellcheck="false" autocomplete="off"></label>
            </div>
            <label class="scale-field">Group<input name="group" data-input-kind="text" maxlength="48" autocomplete="off"></label>
            <label class="scale-field">Tags, comma separated<input name="tags" data-input-kind="text" autocomplete="off"></label>
            <label class="scale-field">Notes<textarea name="notes" data-input-kind="text" maxlength="500" rows="2" autocomplete="off"></textarea></label>
            <div class="scale-actions">
                <button type="submit" class="ui-action" data-contact-save>Save contact</button>
                <button type="button" class="ui-action" data-contact-cancel>Cancel</button>
            </div>
        </form>
        <p role="status"></p>
        <label class="scale-field">Find by name, address, group or tag<input data-contact-filter data-input-kind="search" autocomplete="off"></label>
        <div data-contact-list></div>
        <details><summary>Backups</summary>
            <button type="button" class="ui-action" data-contact-export>Export JSON</button>
            <label class="scale-field">Import JSON<input type="file" data-contact-import accept=".json"></label>
            <div data-contact-preview></div>
        </details>
    </details>`;
    const q = s => root.querySelector(s), list = q('[data-contact-list]'), filter = q('[data-contact-filter]');
    const form = q('form'), status = q('[role="status"]'), add = q('[data-contact-add]');
    const preview = q('[data-contact-preview]'), file = q('[data-contact-import]');
    let previous = null, revision = 0;
    function reset() {
        previous = null; revision++;
        form.hidden = true; form.reset(); add.hidden = false;
        preview.replaceChildren(); file.value = ''; status.textContent = '';
    }
    function edit(row) {
        reset();
        previous = row?.address || null;
        for (const name of ['name','address','group','tags','notes']) {
            q('[name="' + name + '"]').value = name === 'tags' ? (row?.tags || []).join(', ') : row?.[name] || '';
        }
        form.hidden = false; add.hidden = true;
        q('[name="name"]').focus();
    }
    function draw() {
        list.replaceChildren();
        try {
            const rows = matching(book.list(),filter.value);
            rows.sort((a,b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
            if (!rows.length) list.textContent = filter.value ? 'No matches.' : 'No saved contacts.';
            let group = '';
            for (const row of rows) {
                if (group !== row.group) { group = row.group; list.append(node(doc,'h3',group)); }
                const line = doc.createElement('div'); line.className = 'contact-row';
                line.append(node(doc,'strong',row.name),node(doc,'p',addressLine(row)));
                if (row.tags.length) line.append(node(doc,'p',row.tags.join(' · ')));
                if (row.notes) {
                    const notes = doc.createElement('details');
                    notes.append(node(doc,'summary','Notes'),node(doc,'p',row.notes)); line.append(notes);
                }
                const controls = doc.createElement('div'); controls.className = 'scale-actions';
                controls.append(action(doc,'edit','Edit',()=>edit(row)), action(doc,'forget','Forget',()=>{
                    const confirm = action(doc,'confirm','Confirm removal',()=>{
                        try { book.forget(row.address); reset(); draw(); status.textContent = 'Contact removed.'; filter.focus(); }
                        catch (e) { status.textContent = e.message; }
                    });
                    controls.replaceChildren(confirm,action(doc,'cancel-forget','Cancel',()=>{draw();filter.focus();}));
                    confirm.focus();
                }));
                line.append(controls); list.append(line);
            }
        } catch (e) { status.textContent = e.message; }
    }
    add.onclick = () => edit(null);
    q('[data-contact-cancel]').onclick = () => { reset(); add.focus(); };
    filter.oninput = draw;
    form.onsubmit = event => {
        event.preventDefault();
        const input = Object.fromEntries(['name','address','group','tags','notes'].map(key => [key,q('[name="' + key + '"]').value]));
        input.tags = input.tags.split(',').filter(tag => tag.trim());
        try {
            book.save(input,previous);
            reset(); filter.value = ''; draw(); status.textContent = 'Contact saved.'; add.focus();
        } catch (e) { status.textContent = e.message; }
    };
    q('[data-contact-export]').onclick = () => {
        try { download('polkadex-contacts.json',book.backup(),'application/json'); }
        catch (e) { status.textContent = e.message; }
    };
    file.onchange = async () => {
        const selected = file.files?.[0], start = ++revision;
        preview.replaceChildren(); status.textContent = '';
        if (!selected) return;
        try {
            if (selected.size > 2097152) throw new Error('Choose a contacts backup up to 2 MB.');
            const text = await selected.text();
            if (start !== revision || !file.isConnected) return;
            const plan = book.preview(text);
            if (!plan.rows.length) throw new Error('This backup is empty.');
            const conflicts = plan.rows.filter(r=>r.state === 'conflict').length;
            const count = plan.rows.length;
            preview.append(node(doc,'h3','Review import'),node(doc,'p',count + (count === 1 ? ' contact' : ' contacts')
                + ' · ' + conflicts + (conflicts === 1 ? ' conflict' : ' conflicts')));
            const describe = row => [row.name, row.group, row.tags.join(', '), row.notes].filter(Boolean).join(' · ');
            for (const {state,contact,local} of plan.rows) {
                const details = doc.createElement('details');
                const label = { new:'New', same:'Unchanged', conflict:'Conflict' }[state];
                details.append(node(doc,'summary',[label,contact.name,contact.address].join(' · ')));
                if (state === 'conflict') details.append(node(doc,'p','Saved · ' + describe(local)));
                details.append(node(doc,'p','File · ' + describe(contact)));
                preview.append(details);
            }
            const policy = doc.createElement('label'); policy.className = 'scale-field'; policy.hidden = !conflicts;
            policy.innerHTML = `Conflicts<select data-contact-policy><option value="keep">Keep saved contacts</option><option value="replace">Replace with file</option></select>`;
            preview.append(policy,action(doc,'apply','Import contacts',()=>{
                try {
                    book.apply(plan,policy.querySelector('select').value);
                    reset(); filter.value = ''; draw(); status.textContent = 'Import complete.'; filter.focus();
                } catch (e) { status.textContent = e.message; }
            }),action(doc,'cancel-import','Cancel',()=>{reset();file.focus();}));
        } catch (e) { status.textContent = e.message; }
    };
    draw();
}
