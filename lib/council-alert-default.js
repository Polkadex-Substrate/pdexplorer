// Default selection only; subscription and email confirmation remain explicit.
export async function applyCouncilMotionDefault(form, { getContext, readMembers, isSame }) {
    const checkbox = form?.querySelector('[data-pref-path="governance.councilMotion"]');
    const start = getContext();
    if (!checkbox || !start?.address || !start.api || !form.isConnected) return false;
    let touched = false;
    const keepChoice = () => { touched = true; };
    checkbox.addEventListener('change', keepChoice);
    form.addEventListener('submit', keepChoice);
    try {
        const members = await readMembers(start), now = getContext();
        if (touched || !form.isConnected || now?.revision !== start.revision || now?.api !== start.api
            || now?.address !== start.address || !Array.isArray(members)) return false;
        if (members.some(address => isSame(address, start.address))) checkbox.checked = true;
        return checkbox.checked;
    } catch (_) {
        // Unknown membership leaves the existing visible choice alone.
        return false;
    } finally {
        checkbox.removeEventListener('change', keepChoice);
        form.removeEventListener('submit', keepChoice);
    }
}

export async function readCouncilAlertMembers({ api }) {
    for (const name of ['council', 'councilCollective', 'generalCouncil']) {
        if (api?.query?.[name]?.members) return Array.from(await api.query[name].members(), String);
    }
    return [];
}
