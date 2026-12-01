// Compare the real SCIP join against stored and freshly parsed sites.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const load=p=>import(pathToFileURL(join(process.cwd(),'dist',p)));
const {SqliteGraphStore}=await load('graph/store.js');
const {storagePath}=await load('storage/local.js');
const {fileFacts}=await load('graph/identity.js');
const {readScip}=await load('graph/languages/rust/scip.js');
const {joinScip}=await load('graph/languages/rust/toolchain-join.js');
const {default:rust}=await load('graph/languages/rust/index.js');
const [root,cache,out]=process.argv.slice(2);
function search(d){return readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?search(join(d,e.name)):[join(d,e.name)]);}
const scip=search(cache).find(p=>p.endsWith('.scip'));
const documents=readScip(readFileSync(scip));
const {facts}=JSON.parse(readFileSync(scip.replace(/scip$/, 'json')));
const s=new SqliteGraphStore(storagePath(root,'graph'),undefined,{readOnly:true});
const stored=s.files().filter(f=>f.module==='rust'); s.close();
const fresh=await Promise.all(stored.map(async f=>({...f,result:await rust.parse({path:f.path,text:f.text})})));
const results=[];
for(const [phase,files] of [['fresh',fresh],['stored',stored]]){
 const joined=joinScip(documents,files.map(f=>({...f,symbolIds:fileFacts('probe',f).symbols.map(s=>s.id)})),facts,true);
 const sites=files.flatMap(f=>f.result.links.flatMap((l,i)=>l.targetName==='None'?[{file:f.path,index:i,range:l.range,kind:l.kind,data:l.data,reason:joined.reasons.get(f.path)?.[i],answer:joined.libraryAnswers.get(f.path)?.get(i)}]:[]));
 results.push({phase,counts:joined.counts,sites});
}
writeFileSync(out,JSON.stringify(results,null,2));
console.log(JSON.stringify(results.map(r=>({phase:r.phase,counts:r.counts,none:r.sites.length,offered:r.sites.filter(s=>s.answer).length}))));
