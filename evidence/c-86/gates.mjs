// Invoke the unchanged production offer decider over the verified stored
// analysis facts. This measures offers, not a replacement corpus score.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
const [input,addedFile,out]=process.argv.slice(2);
const {decideToolchain}=await import(pathToFileURL(join(process.cwd(),'dist/graph/languages/rust/index-probe.js')));
const {fileFacts}=await import(pathToFileURL(join(process.cwd(),'dist/graph/identity.js')));
const rows=JSON.parse(readFileSync(addedFile)),db=new DatabaseSync(join(input,'checkout/.pymtheg/rebuildable/graph.sqlite'),{readOnly:true});
const projectId=db.prepare("SELECT value FROM graph_meta WHERE key='project'").get().value,get=db.prepare('SELECT body FROM graph_files WHERE path=?');
const groups=new Map();for(const r of rows){let g=groups.get(r.file);if(!g)groups.set(r.file,g=[]);g.push(r);}
const files=[],originals=[];
for(const [path,group] of groups){const f=JSON.parse(get.get(path).body);f.result.links=group.map(r=>{
 const l=f.result.links[r.index],data={...l.data};originals.push(data);
 return {...l,data:{...data,tcl:{ecosystem:r.key.ecosystem,unit:r.key.unit,symbol:r.key.symbol}}};});files.push(f);}
const facts=files.map(f=>fileFacts(projectId,f));
const byPath=new Map(files.map(f=>[f.path,{result:structuredClone(f.result)}]));
const decision=decideToolchain(files,facts,byPath,new Map(),{rustAnalyzer:'verified-artifact',configuration:'stored-analysis-facts',functionTraces:{}});
let n=0,offered=0,withheld=0,guardChecks=0;
for(const f of files)for(const l of byPath.get(f.path).result.links){const original=originals[n++],d=l.data;
 if(d.toolchainLibrary){offered++;for(const key of ['blocked','receiverGap','stdFallbackBlocked','uncertainty','targets','targetCount'])if(key in original){assert.equal(JSON.stringify(d.toolchainLibrary.routeOff[key]),JSON.stringify(original[key]));guardChecks++;}}
 else{assert.equal(d.toolchainOutcome,'library:withheld:opaque-expansion');withheld++;}
}
assert.equal(offered+withheld,rows.length);
const result={calls:rows.length,productionOffers:offered,opaqueWithheld:withheld,retainedGuardChecks:guardChecks,productionDecisionCounts:decision.counts,scope:'unchanged production offer decider on stored analysis facts; no source lookup or corpus score recomputed'};
writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));db.close();
