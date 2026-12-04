// SPDX-License-Identifier: MIT
// Compare complete analysis records; all paths are public synthetic fixture paths.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const { default: module, statistics } = await import(pathToFileURL(process.argv[2]));
const texts = {
  'base.ts': 'export class Box { go() { return 1; } }\nexport function make() { return new Box(); }\n',
  'use.ts': 'import { make, Box } from "./base";\nmake().go();\nconst box: Box = make(); box.go();\nlet opaque: unknown; opaque.go();\n',
  'self.ts': 'interface Handler { tag: string }\nexport class Box { go() { return 1; } }\nconst handlers = { get(this: Handler & typeof handlers) { return new Box(); }, call(this: Handler & typeof handlers) { return this.get(); } };\nconst receiver = Object.assign(handlers, {tag: "x"}); receiver.call().go();\n',
  'broken.js': 'const n: number = 1;\n',
  'global-a.js': 'function shared(x) { return x; }\nvar marker = {run() { return 1; }}; marker.run();\n',
  'global-b.js': 'function shared(x) { return {other: x}; }\nshared(1);\n',
  'sibling.ts': 'import { Box } from \"./base\"; const spec = { get() { return new Box(); } }; const loose = { ...spec, call(this: {get(): Box} & typeof spec) { return this.get(); } }; loose.call().go();',
  'chain.ts': 'export class Leaf { go() { return 1; } }\nexport function f0() { return new Leaf(); }\n'+Array.from({length:1000},(_,i)=>`export function f${i+1}() { return f${i}(); }`).join('\n')+'\nf1000().go();\n',
};
process.env.C76_ALL_GROUPS='1';
delete process.env.C76_STOP;
const context = {
  projectId:'c76-controls',
  files:Object.entries(texts).map(([path,text])=>({path,text,hash:createHash('sha256').update(text).digest('hex'),module:'typescript',version:module.version,result:{status:'clean',diagnostics:[],symbols:[],links:[]}})),
  contextFiles:[],changedFiles:Object.keys(texts),changedContextFiles:[],firstIndex:true,
};
process.env.C76_ALL_GROUPS='1'; delete process.env.C76_STOP;
delete process.env.C76_FRESH_LIB; delete process.env.C76_DEFER_TYPEOF_THIS;
const before=await module.analyze(context);
process.env.C76_FRESH_LIB='1';

const after=await module.analyze(context);
assert.deepEqual(after,before);
let comparisons=['fresh-library'];
if(process.argv.includes('defer')) {
  delete process.env.C76_FRESH_LIB;
  process.env.C76_DEFER_TYPEOF_THIS='1';
  const deferred=await module.analyze(context);
  assert.deepEqual(deferred,before);
  comparisons.push('defer-typeof-this');
}
const files=Array.isArray(after)?after:after.files;
const use=files.find(f=>f.path==='use.ts').result;
const broken=files.find(f=>f.path==='broken.js').result;
assert.equal(broken.status,'failed');
assert.match(JSON.stringify(broken.diagnostics),/Type annotations/);
const calls=use.links.filter(l=>l.kind==='calls');
assert.ok(calls.some(l=>l.data?.targets?.some(t=>t.file==='base.ts' && t.key==='method:Box.go')));
assert.ok(calls.some(l=>l.targetName==='opaque.go' && l.data?.reason==='unknown-receiver'));
assert.ok(files.find(f=>f.path==='chain.ts').result.links.some(l=>l.data?.targets?.some(t=>t.key==='method:Leaf.go')));
assert.equal(statistics.programs,process.argv.includes('defer')?6:4);
assert.ok(files.find(f=>f.path==='sibling.ts').result.links.some(l=>l.data?.targets?.some(t=>t.key==='method:Box.go')));
assert.ok(files.find(f=>f.path==='self.ts').result.links.some(l=>l.data?.targets?.some(t=>t.key==='method:Box.go')));
const output={equal:true,comparisons,files:files.length,links:files.reduce((n,f)=>n+f.result.links.length,0),programs:statistics.programs,syntaxFailurePreserved:true,typedReceiverPreserved:true,unknownReceiverUnresolved:true,deepReturnChainPreserved:true};
console.log(JSON.stringify(output));
if(process.argv[3])writeFileSync(process.argv[3],JSON.stringify(output,null,2)+'\n');
