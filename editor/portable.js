// The portable workspace has no research file or network adapter.
(() => {
    'use strict';
    const project = JSON.parse(document.getElementById('project').textContent);
    const schema = project.schema;
    const storage = 'slrCrafter/' + project.id + '/codes';
    const extra = [];
    function append(label, group) {
        if (typeof label !== 'string' || !label.trim() || label.length > 55 ||
            !['object', 'perspective'].includes(group) ||
            schema.categories.some(c => c.label.toLowerCase() === label.toLowerCase())) return false;
        const key = 'user_' + (extra.length + 1);
        schema.categories.push({key, label, definition: label, color: '#236e70'});
        schema.groups[group].push(key);
        extra.push({label, group});
        return true;
    }
    // The key of a code is its place in the stored list, so the codes another window has stored
    // come before a new one. Returns how many were taken over, or -1 when no coding may be stored,
    // because the list lacks a code used here or gives its key to a different one.
    function syncCodes() {
        let stored;
        try { stored = JSON.parse(localStorage.getItem(storage)) || []; }
        catch { return 0; }
        const added = stored.slice(extra.length);
        if (extra.some((c,i) => stored[i] && (stored[i].label !== c.label || stored[i].group !== c.group)) ||
            !added.every(({label,group}) => append(label,group))) {
            error.textContent = 'Ein anderes Fenster hat andere Codes gespeichert. Bitte Testdaten exportieren und die Seite neu laden.';
            return -1;
        }
        return added.length;
    }
    // Puts codes back that the stored list lacks. Only a save does this, never a mere look at the
    // storage, because a person may have cleared it.
    function storeCodes() {
        const stored = JSON.parse(localStorage.getItem(storage) || '[]') || [];
        if (stored.length < extra.length) localStorage.setItem(storage, JSON.stringify(extra));
    }
    const error = document.getElementById('notice');
    let cached;
    try { cached = localStorage.getItem(storage); }
    catch { error.textContent = 'Browserspeicher gesperrt. Bitte Testdaten exportieren.'; }
    if (cached) {
        try {
            for (const {label,group} of JSON.parse(cached)) if (!append(label,group)) throw Error();
        } catch {
            error.textContent = 'Das lokale Codebuch ist beschädigt. Bitte die Demo in einem anderen Browserprofil öffnen.';
            return;
        }
    }
    document.getElementById('name').textContent = project.title;
    window.EC = {
        portableProject: project,
        getAllPapers: () => project.papers,
        getCategorySchema: () => schema,
        getWorkVersionContract: () => ({version_types: project.versions || []}),
        escapeHtml(value) {
            const node = document.createElement('span');
            node.textContent = value == null ? '' : String(value);
            return node.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
        },
        syncCodes,
        storeCodes,
        codesKey: storage,
        // Returns what prevents the code, or an empty text. A code is used only once it is stored,
        // since another window could otherwise give its key to a different one.
        addCode(label, group) {
            const taken = syncCodes();
            const known = schema.categories.find(c => c.label.toLowerCase() === label.toLowerCase());
            if (known && !schema.groups[group].includes(known.key)) return 'Diesen Code gibt es schon in der anderen Gruppe.';
            // the same code may just have come from the other window
            if (known && taken > 0) return '';
            if (known || !label) return 'Bitte einen neuen, eindeutigen Code eingeben.';
            if (taken < 0) return error.textContent;
            try {
                localStorage.setItem(storage, JSON.stringify([...extra, {label, group}]));
            } catch {
                return 'Der Browserspeicher ist voll oder gesperrt, der Code wurde nicht angelegt. ' +
                    'Bitte Testdaten exportieren, Speicher freigeben oder für diese Seite erlauben und erneut versuchen.';
            }
            append(label, group);
            return '';
        }
    };
    window.initializePrisma();
})();
