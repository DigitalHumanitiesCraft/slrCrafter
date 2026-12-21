import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from '../scripts/build.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const demo = JSON.parse(read('demo/project.json'));
const page = build(demo);
assert.equal(page, build(demo));
assert(page.includes(read('editor/prisma.js')));
assert(!page.includes('<script src='));
assert(!page.includes('data/screening/ar2.json'));
assert.throws(() => build({...demo, papers:[...demo.papers,...demo.papers]}));
assert.throws(() => build({...demo, papers:[{...demo.papers[0], human:{}}]}));
assert.throws(() => build({...demo, papers:[]}));
for (const index of [-1, 999, 0.5, '0']) {
    assert.throws(() => build({...demo, comparison:{[demo.papers[0].id]:{Lesen:[index]}}}));
}
assert.throws(() => build({...demo, id:'../research'}));
assert(!build({...demo, title:'</script><script>unsafe()'}).includes('</script><script>unsafe()'));
console.log('PASS deterministic standalone build and input checks');
