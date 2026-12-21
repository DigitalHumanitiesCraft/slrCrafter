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
        addCode(label, group) {
            if (!append(label, group)) return false;
            try { localStorage.setItem(storage, JSON.stringify(extra)); }
            catch { error.textContent = 'Code nur für diese Sitzung verfügbar. Bitte Testdaten exportieren.'; }
            return true;
        }
    };
    window.initializePrisma();
})();
