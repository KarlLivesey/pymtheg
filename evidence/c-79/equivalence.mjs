// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const load=async dir=>({core:await import(pathToFileURL(dir+'/graph/index.js')),rust:await import(pathToFileURL(dir+'/graph/languages/rust/index.js')),order:await import(pathToFileURL(dir+'/graph/languages/rust/resolve.js'))});
const reference=await load(process.argv[2]),candidate=await load(process.argv[3]);
const root=join(process.env.PYM_SCRATCH,'equivalence');
await mkdir(root,{recursive:true});
const snapshot=store=>({symbols:store.findSymbols(),links:store.links(),files:store.files()});
async function run(build,n,reverse){
 build.order.rustDecisionOrder.permute=reverse?count=>Array.from({length:count},(_,i)=>count-1-i):undefined;
 const source=Array.from({length:n},(_,i)=>`mod a${i} { pub use super::*; pub fn f${i}() {} }`).concat(Array.from({length:n},(_,i)=>`pub use a${i}::*;`),'pub fn entry() { missing(); f0(); }').join('\n');
 await writeFile(join(root,'Cargo.toml'),'[package]\nname="fixture"\nedition="2021"\n[lib]\npath="lib.rs"\n');
 await writeFile(join(root,'lib.rs'),source);
 const store=new build.core.SqliteGraphStore(':memory:','fixture');
 const registry=new build.core.LanguageRegistry([build.rust.default]);
 await build.core.indexProject(root,registry,store);const cold=snapshot(store);const counts=globalThis.__c79;
 await build.core.indexProject(root,registry,store);const warm=snapshot(store);assert.deepEqual(warm,cold);
 await writeFile(join(root,'lib.rs'),source.replace('missing(); f0();','missing(); f1();'));
 await build.core.indexProject(root,registry,store);const edit=snapshot(store);
 store.close();return {cold,warm,edit,counts};
}
const results=[];
for(const n of [6,8])for(const reverse of [false,true]){
 const a=await run(reference,n,reverse),b=await run(candidate,n,reverse);
 assert.deepEqual(b.cold,a.cold);assert.deepEqual(b.warm,a.warm);assert.deepEqual(b.edit,a.edit);
 results.push({n,reverse,reference:a.counts,candidate:b.counts});
}
console.log(JSON.stringify(results));
