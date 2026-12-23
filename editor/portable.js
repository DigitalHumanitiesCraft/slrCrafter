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
    // come before a new one. Returns how many were taken over, or -1 when both windows gave one
    // key to different codes. That takes an earlier save that failed.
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
        addCode(label, group) {
            const taken = syncCodes();
            // the same code may just have come from the other window
            if (taken > 0 && schema.categories.some(c => c.label.toLowerCase() === label.toLowerCase())) return true;
            if (taken < 0 || !append(label, group)) return false;
            try { localStorage.setItem(storage, JSON.stringify(extra)); }
            catch { error.textContent = 'Code nur für diese Sitzung verfügbar. Bitte Testdaten exportieren.'; }
            return true;
        }
    };
    window.initializePrisma();
})();
