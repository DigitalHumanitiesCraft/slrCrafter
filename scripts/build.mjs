import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const safe = key => typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(key) && !(key in Object.prototype);

export function build(project) {
    const {schema, papers, groups} = project;
    const keys = schema.categories.map(c => c.key);
    const ids = papers.map(p => p.id);
    const assigned = [...schema.groups.object, ...schema.groups.perspective];
    if (!safe(project.id) || !project.title || groups.length !== 2 ||
        !groups.every(g => typeof g === 'string' && g.trim()) ||
        !schema.groups.object.length || !schema.groups.perspective.length ||
        keys.some(k => !safe(k) || k.startsWith('user_') || !assigned.includes(k)) ||
        new Set(keys).size !== keys.length || new Set(assigned).size !== assigned.length ||
        keys.length !== assigned.length || schema.categories.some(c => !c.label || !/^#[a-f0-9]{6}$/i.test(c.color)) ||
        !ids.length || new Set(ids).size !== ids.length || ids.some(id => !safe(id))) throw Error('Invalid project or codebook');
    for (const paper of papers) {
        if (!paper.text?.trim() || !paper.title || !paper.work_id || !paper.version_id ||
            Object.keys(paper).some(key => !['id','title','authors','author_year','year','doi','work_id','version_id','version_type','text','licence'].includes(key)))
            throw Error('Invalid portable paper: ' + paper.id);
    }
    // Comparison assignments address released excerpts, never arbitrary reviewer payloads.
    for (const [id, assignments] of Object.entries(project.comparison || {})) {
        const paper = papers.find(p => p.id === id);
        if (!paper) throw Error('Unknown comparison paper');
        const size = paper.text.split('\n\n').length;
        for (const [code, indices] of Object.entries(assignments)) {
            if (!keys.includes(code) || !Array.isArray(indices) || new Set(indices).size !== indices.length ||
                indices.some(i => !Number.isInteger(i) || i < 0 || i >= size)) throw Error('Invalid comparison assignment');
        }
    }
    const content = {
        styles: ['tokens','chips','prisma'].map(name => source('editor/' + name + '.css')).join('\n'),
        editor: source('editor/prisma.js'),
        adapter: source('editor/portable.js'),
        project: JSON.stringify({...project,terms:project.terms || {}}).replaceAll('<','\\u003c'),
        credit: papers.every(p=>p.licence === 'https://creativecommons.org/licenses/by/4.0/') ?
            '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">Textauszüge unter CC BY 4.0</a>' : ''
    };
    return source('editor/shell.html').replace(/\{\{(\w+)\}\}/g, (_, key) => content[key]) +
        '\n<!--\n' + source('LICENSE') + '-->\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [input, output] = process.argv.slice(2);
    if (!input || !output || !output.endsWith('.html')) throw Error('Usage: node scripts/build.mjs project.json output.html');
    writeFileSync(output, build(JSON.parse(readFileSync(input, 'utf8'))));
}
