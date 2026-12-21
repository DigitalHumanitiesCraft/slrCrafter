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
const record = {...actor,text_source:'raw',decision:'Unclear',evidence:{[first]:[pin],[second]:[pin]}};
const saved = {project:project.id,codebook:config.schema,review:{schema:'femprompt-prisma-reviewer/0.4',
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
assert.match(readFileSync(target,'utf8'), /\^s2\n  > "Library card"/);
const observations = JSON.parse(readFileSync(join(out,'observations.json'))).observations;
assert.deepEqual(observations.map(o => o.statement),['s1','s2']);
assert.deepEqual(observations[0].anchor,pin.anchor);
writeFileSync(target,'Reviewed');
assert.throws(() => run(), /EEXIST/);
assert.equal(readFileSync(target,'utf8'),'Reviewed');
console.log('PASS CSL import, version checks, grounded quotes and overwrite protection');
