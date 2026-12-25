import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
// A file saved by an editor of Windows can begin with a byte order mark.
export const readJson = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
// The rule by which the page shows a text. A quotation stands inside one of these paragraphs.
export const paragraphs = text => text.replace(/\r\n?/g,'\n').replace(/^\s*\n|\n\s*$/g,'').split(/\n\s*\n/).map(b => b.replace(/\n/g,' '));
const filled = value => typeof value === 'string' && !!value.trim();
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const twice = list => list.find((x,i) => list.indexOf(x) !== i);
const safe = key => typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(key) && !(key in Object.prototype);

export function build(project) {
    const need = (ok, what) => { if (!ok) throw Error('Invalid project or codebook: ' + what); };
    need(object(project), 'the file holds no object');
    const {schema, papers, groups} = project, terms = project.terms || {};
    need(safe(project.id), 'id needs letters, digits, hyphens or underscores');
    need(filled(project.title), 'title is missing');
    need(object(schema) && object(schema.groups) && Array.isArray(schema.categories), 'schema needs groups and categories');
    const lists = Object.entries(schema.groups);
    need(lists.length && lists.every(([key]) => safe(key)), 'schema.groups needs a valid key for each group');
    // JavaScript puts numeric keys first, so their order would differ from the file
    need(!lists.some(([key]) => /^\d+$/.test(key)), 'a key in schema.groups must not be a number');
    for (const [key, list] of lists) need(Array.isArray(list) && list.length, 'group ' + key + ' has no category');
    need(Array.isArray(groups) && groups.length === lists.length && groups.every(filled), 'groups needs one name for each group in schema.groups');
    const assigned = lists.flatMap(([, list]) => list);
    need(twice(assigned) === undefined, 'category ' + twice(assigned) + ' is assigned twice');
    for (const c of schema.categories) {
        need(object(c) && safe(c.key) && !c.key.startsWith('user_'), 'category key ' + c?.key + ' is not valid');
        need(filled(c.label), 'category ' + c.key + ' has no label');
        need(/^#[a-f0-9]{6}$/i.test(c.color), 'category ' + c.key + ' needs a color such as #236e70');
        need(assigned.includes(c.key), 'category ' + c.key + ' belongs to no group');
    }
    const keys = schema.categories.map(c => c.key), labels = schema.categories.map(c => c.label.toLowerCase());
    need(twice(keys) === undefined, 'category key ' + twice(keys) + ' occurs twice');
    need(twice(labels) === undefined, 'category label "' + twice(labels) + '" occurs twice');
    need(assigned.every(key => keys.includes(key)), 'schema.groups names a category that is not defined');
    const reasons = schema.exclusion_reasons;
    need(Array.isArray(reasons) && reasons.length && reasons.every(filled) && twice(reasons) === undefined, 'schema.exclusion_reasons needs at least one key, each once');
    need(object(terms), 'terms needs a list for each category key');
    for (const [key, list] of Object.entries(terms)) need(keys.includes(key) && Array.isArray(list) && list.every(filled), 'terms of ' + key + ' need a known category and a list of words');
    need(Array.isArray(papers) && papers.length, 'papers is empty');
    const ids = papers.map(p => p?.id);
    need(ids.every(safe), 'an article has no valid id');
    need(twice(ids) === undefined, 'article ' + twice(ids) + ' occurs twice');
    const fields = ['id','title','authors','author_year','year','doi','work_id','version_id','version_type','text','licence'];
    for (const paper of papers) {
        const bad = what => { throw Error('Invalid portable paper: ' + paper.id + ' ' + what); };
        for (const field of ['text','title','work_id','version_id']) if (!filled(paper[field])) bad('has no ' + field);
        if (paper.text.includes('\0')) bad('contains a NUL character in its text');
        const unknown = Object.keys(paper).find(key => !fields.includes(key));
        if (unknown) bad('has the unknown field ' + unknown);
    }
    // Comparison assignments address released excerpts, never arbitrary reviewer payloads.
    for (const [id, assignments] of Object.entries(project.comparison || {})) {
        const bad = what => { throw Error('Invalid comparison assignment of ' + id + ': ' + what); };
        const paper = papers.find(p => p.id === id);
        if (!paper) bad('the project has no such article');
        if (!object(assignments)) bad('it needs a list of paragraphs for each category');
        const size = paragraphs(paper.text).length;
        for (const [code, indices] of Object.entries(assignments)) {
            if (!keys.includes(code)) bad('unknown category ' + code);
            if (!Array.isArray(indices) || new Set(indices).size !== indices.length ||
                indices.some(i => !Number.isInteger(i) || i < 0 || i >= size)) bad(code + ' needs paragraph numbers from 0 to ' + (size - 1) + ', each once');
        }
    }
    // Assessments of others are project data. A quotation must stand in the text it is meant to support.
    const reviews = project.reviews || [];
    need(Array.isArray(reviews), 'reviews needs to be a list');
    for (const {label, decisions} of reviews) {
        if (!filled(label)) throw Error('A review needs a label');
        if (reviews.filter(r => String(r.label).toLowerCase() === label.toLowerCase()).length > 1) throw Error('Two reviews have the label ' + label);
        if (!object(decisions)) throw Error('The review of ' + label + ' has no decisions');
        for (const [id, record] of Object.entries(decisions)) {
            const bad = what => { throw Error('Invalid review of ' + id + ' by ' + label + ': ' + what); };
            const paper = papers.find(p => p.id === id);
            if (!paper) bad('the project has no such article. Remove reviews of an earlier corpus.');
            if (!object(record) || !['Include','Exclude','Unclear'].includes(record.decision)) bad('decision is Include, Exclude or Unclear');
            if (record.reason && !reasons.includes(record.reason)) bad('unknown reason ' + record.reason);
            if (!object(record.categories)) bad('categories is missing');
            for (const [code, level] of Object.entries(record.categories))
                if (!keys.includes(code) || ![0,1,2].includes(level)) bad('category ' + code + ' is unknown or its level is not 0, 1 or 2');
            for (const [code, quotes] of Object.entries(record.evidence || {})) {
                if (!keys.includes(code) || !Array.isArray(quotes)) bad('evidence of ' + code + ' needs a known category and a list of quotations');
                for (const quote of quotes) if (!filled(quote) || !paragraphs(paper.text).some(block => block.includes(quote)))
                    bad('the quotation "' + String(quote).slice(0,80) + '" does not stand within one paragraph. A line break in the text counts as a space.');
            }
        }
    }
    const content = {
        styles: ['prisma','portable'].map(name => source('editor/' + name + '.css')).join('\n'),
        editor: source('editor/prisma.js'),
        adapter: source('editor/portable.js'),
        project: JSON.stringify({...project,terms:project.terms || {}}).replaceAll('<','\\u003c'),
        mark: readFileSync(new URL('../editor/dhcraft-mark.png', import.meta.url)).toString('base64'),
        credit: papers.every(p=>p.licence === 'https://creativecommons.org/licenses/by/4.0/') ?
            '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10.5 10a2 2 0 1 0 0 4"/><path d="M16 10a2 2 0 1 0 0 4"/></svg>Texte CC BY 4.0</a>' : ''
    };
    return source('editor/shell.html').replace(/\{\{(\w+)\}\}/g, (_, key) => content[key]) +
        '\n<!--\n' + source('LICENSE') + '-->\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [input, output] = process.argv.slice(2);
    if (!input || !output || !output.endsWith('.html')) throw Error('Usage: node scripts/build.mjs project.json output.html');
    writeFileSync(output, build(readJson(input)));
}
