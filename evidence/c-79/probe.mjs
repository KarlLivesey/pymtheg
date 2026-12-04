// SPDX-License-Identifier: MIT
import {pathToFileURL} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const {indexProject,LanguageRegistry,SqliteGraphStore}=await import(pathToFileURL(process.argv[2]));
const {default:rust}=await import(pathToFileURL(process.argv[3]));
const count=Number(process.argv[4]);
const root=join(process.env.PYM_SCRATCH,'fixture');
await mkdir(root,{recursive:true});
const modules=Array.from({length:count},(_,i)=>`mod a${i} { pub use super::*; pub fn f${i}() {} }`);
const source=[...modules,...Array.from({length:count},(_,i)=>`pub use a${i}::*;`),'pub fn entry() { missing(); f0(); }'].join('\n');
await writeFile(join(root,'lib.rs'),source);await writeFile(join(root,'Cargo.toml'),'[package]\nname="fixture"\nedition="2021"\n[lib]\npath="lib.rs"\n');
const store=new SqliteGraphStore(':memory:','fixture');
await indexProject(root,new LanguageRegistry([rust]),store);
console.log(JSON.stringify({count,counts:globalThis.__c79,links:store.links()}));
