import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {writeFileSync,mkdirSync} from 'node:fs';
const [root,dist,out,toolchain]=process.argv.slice(2);
const load=p=>import(pathToFileURL(join(dist,p)));
const {indexProject,LanguageRegistry,SqliteGraphStore}=await load('graph/index.js');
const {default:rust}=await load('graph/languages/rust/index.js');
mkdirSync(out,{recursive:true});const store=new SqliteGraphStore(join(out,'graph.sqlite'),'c86-ripgrep');
for(const phase of ['cold','warm']){
 const report=await indexProject(root,new LanguageRegistry([rust]),store,{toolchains:{rust:true},toolchainDirectory:toolchain,environment:process.env,signal:new AbortController().signal});
 assert.deepEqual([...report.errors,...report.analysisErrors,...report.resolutionErrors],[]);
 const available=report.toolchains.find(t=>t.note.status==='available')?.note;assert.ok(available);assert.deepEqual(available.partial??[],[]);
 const rows=store.moduleLinks('rust');writeFileSync(join(out,phase+'.json'),JSON.stringify(rows));
 console.log(JSON.stringify({phase,rows:rows.length,cached:available.cached,partial:available.partial??[]}));
}
store.close();
