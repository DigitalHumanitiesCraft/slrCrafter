import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build,paragraphs,readJson} from './build.mjs';

const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key,value[key]])) : value;
const json = value => JSON.stringify(value, null, 2) + '\n';
const valid = value => typeof value === 'string' && value.trim() && !/[\r\n\0]/.test(value);

export function assemble(config, references, selections) {
    const refs = new Map();
    for (const ref of [references].flat()) {
        const key = String(ref.id);
        if ((!valid(ref.id) && !Number.isSafeInteger(ref.id)) || !valid(ref.title) ||
            !valid(ref.type) || refs.has(key)) throw Error('Invalid or duplicate CSL record');
        refs.set(key, ref);
    }
    const identities = new Set(), works = new Map(), items = new Map();
    const papers = selections.map(source => {
        const {reference, library, item, attachment, version, text} = source;
        const ref = refs.get(String(reference));
        if (!ref || (!valid(reference) && !Number.isSafeInteger(reference)) ||
            ![library,item,attachment,version].every(valid) ||
            typeof text !== 'string' || !text.trim()) throw Error('Missing reference, identity or selected text');
        const work = hash(JSON.stringify([library,item]));
        const key = String(reference);
        const identity = JSON.stringify([key,version,hash(text)]);
        if (identities.has(identity) || (works.has(key) && works.get(key) !== work) ||
            (items.has(work) && items.get(work) !== key)) throw Error('Ambiguous work or duplicate text version');
        identities.add(identity);
        works.set(key,work);
        items.set(work,key);
        const revision = hash(JSON.stringify([work,attachment,identity,ref],canonical));
        const authors = (ref.author || []).map(a => a.family || a.literal).filter(Boolean).join(', ');
        const year = String(ref.issued?.['date-parts']?.[0]?.[0] ?? '');
        return {id:'p_' + revision, work_id:work, version_id:revision, version_type:version,
            title:ref.title, authors, year, author_year:[authors,year].filter(Boolean).join(' ') || ref.title,
            doi:ref.DOI || '', text};
    });
    const {id,title,groups,schema,terms} = config;
    // Do not carry comparisons from an earlier corpus into a new review.
    const project = {id,title,groups,schema,terms,papers};
    build(project);
    return {project,refs};
}

function verify(paper, ev) {
    const a = ev.anchor;
    if (ev.source_layer !== 'paper' || ev.paper_id !== paper.id ||
        ev.work_id !== paper.work_id || ev.version_id !== paper.version_id ||
        !a || !Number.isSafeInteger(a.start) || !Number.isSafeInteger(a.end) ||
        a.start < 0 || a.end <= a.start) throw Error('Invalid evidence identity or anchor');
    // Plain PRISM paragraphs are adjacent DOM nodes. Their separators do not
    // count towards the UTF-16 offsets. Never join separate paragraphs in a quote.
    // The editor shows a line break inside a paragraph as a space.
    const blocks = paragraphs(paper.text);
    const layer = blocks.join('');
    const quote = a.end - a.start === ev.term?.length ? ev.term : ev.snippet;
    let offset = a.start;
    for (const block of blocks) {
        if (offset < block.length) {
            if (!valid(quote) || block.slice(offset, offset + quote.length) !== quote ||
                (quote !== ev.snippet && !ev.snippet?.includes(quote)) ||
                a.end - a.start !== quote.length || a.prefix !== layer.slice(Math.max(0,a.start-40),a.start) ||
                a.suffix !== layer.slice(a.end,a.end+40) || /\[\[|\{\{|<\/?[a-z!]/i.test(quote)) break;
            return quote;
        }
        offset -= block.length;
    }
    throw Error('Quote does not match the selected plain text and anchor context, or contains markup: "' + String(quote).slice(0,80) + '" in "' + paper.title + '"');
}

export function exportBundle(config, references, selections, saved, out) {
    const {project,refs} = assemble(config, references, selections);
    const {review,codebook} = saved;
    if (saved.project !== project.id || review.actor !== 'human' ||
        !/^[a-z-]+-reviewer\/0\.4$/.test(review.schema) || !valid(review.reviewer))
        throw Error('Expected a portable human review of this project');
    const date = new Date().toISOString().slice(0,10);
    const files = new Map(), cited = new Map(), observations = [], unmarked = [], superseded = [];
    const labelOf = code => {
        const category = codebook.categories.find(c => c.key === code);
        const original = config.schema.categories.find(c => c.key === code);
        if (!valid(category?.label) || (original ? original.label !== category.label : !/^user_\d+$/.test(code)))
            throw Error('Unresolved code');
        return category.label;
    };
    for (const [id, record] of Object.entries(review.decisions)) {
        const i = project.papers.findIndex(p => p.id === id);
        const paper = project.papers[i];
        // The browser keeps the decision on an earlier text or record. It is named and left out.
        if (!paper) { superseded.push(id); continue; }
        if (paper.version_id !== record.version_id || record.work_id !== paper.work_id ||
            record.actor !== review.actor || record.reviewer !== review.reviewer ||
            record.text_source !== 'raw' || !record.categories) throw Error('Unmatched review or version');
        const {library,item,attachment,reference,version,text} = selections[i];
        const ref = refs.get(String(reference));
        const digest = hash(text);
        const slug = 'review-' + paper.version_id;
        const checked = version + ' (selected text SHA-256 ' + digest + ')';
        const statements = [];
        for (const [code,pins] of Object.entries(record.evidence)) {
            const name = labelOf(code), level = record.categories[code] || 0;
            for (const pin of pins) {
                if (pin.actor !== review.actor || pin.reviewer !== review.reviewer)
                    throw Error('Evidence actor mismatch');
                const quote = verify(paper,pin);
                const statement = 's' + (statements.length + 1);
                const label = name.replace(/[^\p{L}\p{N} -]/gu,' ').trim();
                if (!label) throw Error('A readable code label is required');
                const {start,end} = pin.anchor;
                const judgement = level === 2 ? `coded this passage under “${label}”` : level === 1 ?
                    `coded this passage under “${label}” as partly met` : `attached this passage to “${label}” without affirming the code`;
                statements.push(`- The reviewer ${judgement}. ^${statement}\n  > "${quote}" (${slug}, UTF-16 ${start}–${end})`);
                observations.push({library,item,attachment,reference:ref.id,version,digest,
                    work_id:paper.work_id,version_id:paper.version_id,layer:'plain-paragraphs-utf16',
                    anchor:pin.anchor,quote,code,label:name,level,actor:pin.actor,reviewer:pin.reviewer,
                    decision:record.decision,status:'grounded',distillate:slug,statement});
            }
        }
        // An affirmed code without a passage is no negative judgement. List it separately.
        for (const [code,level] of Object.entries(record.categories)) if (level && !record.evidence[code]?.length)
            unmarked.push({library,item,attachment,reference:ref.id,version,digest,work_id:paper.work_id,version_id:paper.version_id,
                code,label:labelOf(code),level,actor:record.actor,reviewer:record.reviewer,decision:record.decision});
        if (statements.length || unmarked.some(entry => entry.version_id === paper.version_id)) cited.set(String(reference),ref);
        if (!statements.length) continue;
        files.set(slug, `---
type: distillate
source-type: publication
reference: ${JSON.stringify(String(ref.id))}
topics: []
status: grounded
checked:
  quote: ${date}
checked-against: ${JSON.stringify(checked)}
channel: import
created: ${date}
updated: ${date}
---

# Distillate: ${ref.title.replace(/[^\p{L}\p{N} -]/gu,' ')}

The quotation check covers the selected text only.

## Core statements

${statements.join('\n\n')}
`);
    }
    if (!observations.length && superseded.length) throw Error('Unmatched review or version: every decision belongs to an earlier text or record (' + superseded.join(', ') + ')');
    if (!observations.length) throw Error('No recorded paper evidence');
    // Staging only. A second export must never replace a human-edited distillate.
    mkdirSync(out);
    mkdirSync(join(out,'references'));
    const folder = join(out,'20_distillates','publications');
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(out,'references','review.json'),json([...cited.values()]));
    for (const [slug,body] of files) writeFileSync(join(folder,slug + '.md'),body);
    writeFileSync(join(out,'observations.json'),json({schema:'slrcrafter-observations/1',project:project.id,
        ...(valid(saved.name) ? {name:saved.name} : {}),observations,unmarked,superseded}));
    return superseded;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [mode,config,refs,selection,output,review] = process.argv.slice(2);
    if (mode === 'import' && !review) {
        const {project} = assemble(readJson(config),readJson(refs),readJson(selection));
        writeFileSync(output,json(project),{flag:'wx'});
    } else if (mode === 'export' && review) {
        const superseded = exportBundle(readJson(config),readJson(refs),readJson(selection),readJson(review),output);
        if (superseded.length) console.warn('Left out, because the text or record has changed since: ' + superseded.join(', '));
    } else throw Error('Use import|export config.json references.json selections.json output [review.json]');
}
