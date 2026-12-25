import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from '../scripts/build.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
build(JSON.parse(read('demo/project.json')));
const demo = JSON.parse(read('tests/example.json'));
const page = build(demo);
assert.equal(page, build(demo));
assert(page.includes(read('editor/prisma.js')));
assert(!page.includes('<script src='));
// Without reviews, because a review of a missing article is refused as well and would hide a broken check.
const papers = list => build({...demo, reviews:[], papers:list});
papers([demo.papers[0]]);
assert.throws(() => papers([demo.papers[0], demo.papers[0]]), /Invalid project/);
assert.throws(() => papers([{...demo.papers[0], human:{}}]), /Invalid portable paper/);
assert.throws(() => papers([]), /Invalid project/);
for (const index of [-1, 999, 0.5, '0']) {
    assert.throws(() => build({...demo, comparison:{[demo.papers[0].id]:{kategorie_5:[index]}}}));
}
const review = record => build({...demo, reviews:[{label:'A', decisions:{[demo.papers[0].id]:
    {decision:'Include', categories:{kategorie_1:2}, ...record}}}]});
review({});
for (const record of [{decision:'Maybe'}, {categories:{other:2}}, {categories:{kategorie_1:3}}, {evidence:{kategorie_1:['not in the text']}}]) {
    assert.throws(() => review(record));
}
for (const exclusion_reasons of [undefined, []]) {
    assert.throws(() => build({...demo, reviews:[], schema:{...demo.schema, exclusion_reasons}}), /Invalid project/);
}
// One group or several, but each with a name and at least one category.
const keys = demo.schema.categories.map(c => c.key);
const grouped = (groups, names) => build({...demo, groups:names, schema:{...demo.schema, groups}});
grouped({all:keys}, ['Alle']);
assert.throws(() => grouped({all:keys}, ['Alle','Leer']));
assert.throws(() => grouped({all:keys, none:[]}, ['Alle','Leer']));
// Files with which the page would not start or would show something else than the file says.
const first = demo.schema.categories[0].key;
const relabel = label => demo.schema.categories.map((c, i) => i ? c : {...c, label});
for (const [change, message] of [[{terms:{[first]:['']}}, /terms of/], [{terms:{[first]:'word'}}, /terms of/], [{terms:{[first]:[5]}}, /terms of/],
    [{terms:{other:['word']}}, /terms of/], [{schema:{...demo.schema, categories:relabel(5)}}, /no label/],
    [{schema:{...demo.schema, categories:relabel(demo.schema.categories[1].label)}}, /occurs twice/],
    [{schema:{...demo.schema, exclusion_reasons:[{}]}}, /exclusion_reasons/], [{schema:undefined}, /schema needs/], [{papers:undefined}, /papers is empty/],
    [{reviews:[demo.reviews[0], demo.reviews[0]]}, /Two reviews/], [{papers:[demo.papers[0]]}, /no such article/]]) {
    assert.throws(() => build({...demo, ...change}), message);
}
build({...demo, terms:null, reviews:null});
assert.throws(() => build({...demo, reviews:[{label:'A'}]}), /no decisions/);
assert.throws(() => build({...demo, reviews:[{label:'A', decisions:{[demo.papers[0].id]:{decision:'Include'}}}]}), /categories is missing/);
assert.throws(() => papers([{...demo.papers[0], work_id:''}]), /has no work_id/);
assert.throws(() => grouped({2020:keys}, ['Alle']), /must not be a number/);
const split = demo.papers[0].text.split('\n\n');
assert.throws(() => review({evidence:{kategorie_1:[split[0] + '\n\n' + split[1]]}}), /Invalid review/);
assert.throws(() => build({...demo, id:'../research'}));
assert(!build({...demo, title:'</script><script>unsafe()'}).includes('</script><script>unsafe()'));
console.log('PASS deterministic standalone build and input checks');
