import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {assemble,exportBundle} from '../scripts/bridge.mjs';

const config = JSON.parse(readFileSync(new URL('../demo/project.json',import.meta.url)));
const ref = {id:1,title:'Library access',type:'article-journal'};
const source = {reference:1,library:'example',item:'book',attachment:'scan',version:'excerpt',
    text:'Catalogue\n\nLibrary card'};
const create = (refs,sources) => assemble(config,refs,sources).project;
const project = create([ref],[source]);
const [paper] = project.papers;
assert.equal(project.comparison,undefined);
assert.deepEqual(create({type:ref.type,title:ref.title,id:1},[source]),project);
assert.throws(() => create([ref,ref],[source]), /duplicate/);
assert.throws(() => create(ref,[source,source]), /duplicate/);
assert.throws(() => create(ref,[{...source,text:''}]), /Missing/);

const {id,version_id,work_id} = paper;
const actor = {actor:'human',reviewer:'demo',work_id,version_id};
const pin = {...actor,paper_id:id,source_layer:'paper',snippet:'Library card',
    anchor:{start:9,end:21,prefix:'Catalogue',suffix:''}};
const [first,second] = config.schema.categories.map(c => c.key);
const third = config.schema.categories[2].key;
const record = {...actor,text_source:'raw',decision:'Unclear',categories:{[first]:2,[third]:2},
    evidence:{[first]:[pin],[second]:[pin]}};
const saved = {project:project.id,codebook:config.schema,review:{schema:'slrcrafter-reviewer/0.4',
    actor:'human',reviewer:'demo',decisions:{[id]:record}}};
const dir = mkdtempSync(join(tmpdir(),'slr-bridge-'));
const out = join(dir,'bundle');
const run = (input=saved,selected=source,csl=ref) => exportBundle(config,csl,[selected],input,out);
assert.throws(() => run(saved,{...source,text:source.text + '.'}), /version/);
assert.throws(() => run(saved,source,{...ref,title:'Other'}), /version/);
for (const edit of [{snippet:'Library desk'}, {actor:'agent'}, {anchor:{...pin.anchor,prefix:'Other'}},
    {anchor:{...pin.anchor,start:0}}, {version_id:'old'}, {source_layer:'summary'}]) {
    const changed = structuredClone(saved);
    Object.assign(changed.review.decisions[id].evidence[first][0],edit);
    assert.throws(() => run(changed), /Quote|identity|actor/);
}
assert.deepEqual(readdirSync(dir),[]);
run();
const folder = join(out,'20_distillates/publications');
assert.equal(readdirSync(folder).length,1);
const target = join(folder,readdirSync(folder)[0]);
const note = readFileSync(target,'utf8');
const [chosen,deselected] = config.schema.categories.map(c => c.label);
assert(note.includes(`coded this passage under “${chosen}”. ^s1`));
// The second code was deselected but keeps its passage. Never report it as coded.
assert(note.includes(`attached this passage to “${deselected}” without affirming the code. ^s2\n  > "Library card"`));
const {observations,unmarked} = JSON.parse(readFileSync(join(out,'observations.json')));
assert.deepEqual(observations.map(o => o.level),[2,0]);
// An affirmed code without a passage must differ from a code that was never chosen.
assert.deepEqual(unmarked.map(o => [o.code,o.level]),[[third,2]]);
assert.deepEqual(observations.map(o => o.statement),['s1','s2']);
assert.deepEqual(observations[0].anchor,pin.anchor);
writeFileSync(target,'Reviewed');
assert.throws(() => run(), /EEXIST/);
assert.equal(readFileSync(target,'utf8'),'Reviewed');
// The editor displays a line break inside a paragraph as a space.
const wrapped = {...source,text:'\r\nCatalogue\r\n \r\nLibrary\r\ncard\r\n'};
const [page] = create([ref],[wrapped]).papers;
const bound = {work_id:page.work_id,version_id:page.version_id};
const again = structuredClone(saved);
again.review.decisions = {[page.id]:{...record,...bound,evidence:{[first]:[{...pin,...bound,paper_id:page.id}]}}};
exportBundle(config,ref,[wrapped],again,join(dir,'wrapped'));
// A decision without any passage has no note, but its reference must accompany the entry.
const silent = {...ref,id:2,title:'Opening hours'};
const other = {...source,reference:2,item:'poster'};
const quiet = create([ref,silent],[source,other]).papers.find(p => p.title === silent.title);
const both = structuredClone(saved);
both.review.decisions[quiet.id] = {...record,work_id:quiet.work_id,version_id:quiet.version_id,evidence:{}};
exportBundle(config,[ref,silent],[source,other],both,join(dir,'silent'));
const references = JSON.parse(readFileSync(join(dir,'silent/references/review.json')));
assert.deepEqual(references.map(r => r.id).sort(),[1,2]);
// A decision on an earlier text stays in the browser. It is named and does not stop the rest.
const later = {...saved,name:'Anna Muster',review:{...saved.review,decisions:{...saved.review.decisions,p_earlier:record}}};
assert.deepEqual(exportBundle(config,ref,[source],later,join(dir,'later')),['p_earlier']);
const kept = JSON.parse(readFileSync(join(dir,'later/observations.json')));
assert.deepEqual([kept.name,kept.superseded,kept.observations.length],['Anna Muster',['p_earlier'],2]);
console.log('PASS CSL import, version checks, grounded quotes and overwrite protection');
