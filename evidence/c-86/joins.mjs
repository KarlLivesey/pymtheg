// Compare full production joins on matching captured inputs and SCIP bytes.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [input,baseDist,out]=process.argv.slice(2);
const load=(root,p)=>import(pathToFileURL(join(root,p)));
const {fileFacts,contentHash}=await load(join(process.cwd(),'dist'),'graph/identity.js');
const {readScip}=await load(join(process.cwd(),'dist'),'graph/languages/rust/scip.js');
const {joinScip}=await load(join(process.cwd(),'dist'),'graph/languages/rust/toolchain-join.js');
const {joinScip:before}=await load(baseDist,'graph/languages/rust/toolchain-join.js');
const scip=join(input,readdirSync(input).find(p=>p.endsWith('.scip'))),bytes=readFileSync(scip);
const receipt=JSON.parse(readFileSync(scip.replace(/scip$/,'json')));
const digest=createHash('sha256').update(bytes).digest('hex');assert.equal(digest,receipt.scipHash);assert.deepEqual(receipt.partial,[]);
const docs=readScip(bytes),db=new DatabaseSync(join(input,'checkout/.pymtheg/rebuildable/graph.sqlite'),{readOnly:true});
const projectId=db.prepare("SELECT value FROM graph_meta WHERE key='project'").get().value;
const get=db.prepare('SELECT body FROM graph_files WHERE path=?'),files=[];
const localKeys=['localBinding','typeParameter','typeParameterNamespace','typeParameterOwner','namespaceUnknown'];
for(const {path} of db.prepare('SELECT path FROM graph_files ORDER BY path').all()){
 const f=JSON.parse(get.get(path).body);if(f.module!=='rust'||f.result.status==='failed'||path in receipt.withheld)continue;
 const symbols=fileFacts(projectId,{...f,result:{...f.result,links:[]}}).symbols;
 f.result.links=f.result.links.map(l=>({...l,data:Object.fromEntries(localKeys.filter(k=>k in (l.data??{})).map(k=>[k,l.data[k]]))}));
 files.push({...f,symbolIds:symbols.map(s=>s.id)});
}
const base=before(docs,files,receipt.facts,true),candidate=joinScip(docs,files,receipt.facts,true);
let priorAnswers=0,priorLibraries=0,priorTraces=0;
for(const [file,group] of base.answers)for(const [i,id] of group){assert.equal(candidate.answers.get(file)?.get(i),id);priorAnswers++;}
for(const [file,group] of base.libraryAnswers)for(const [i,key] of group){assert.equal(JSON.stringify(candidate.libraryAnswers.get(file)?.get(i)),JSON.stringify(key));priorLibraries++;}
for(const [file,group] of base.traces)for(const [i,trace] of group){assert.equal(JSON.stringify(candidate.traces.get(file)?.get(i)),JSON.stringify(trace));priorTraces++;}
for(const [id,trace] of base.functionTraces)assert.equal(JSON.stringify(candidate.functionTraces.get(id)),JSON.stringify(trace));
const rows=[],gates={},bump=k=>gates[k]=(gates[k]??0)+1;
const stored=db.prepare('SELECT body,resolution FROM graph_links WHERE id=?');
for(const [file,group] of candidate.libraryAnswers){
 const added=[...group].filter(([i])=>!base.libraryAnswers.get(file)?.has(i));if(!added.length)continue;
 const f=JSON.parse(get.get(file).body);
 for(const [i,key] of added){
  assert.ok(['core','alloc'].includes(key.unit));assert.match(key.symbol,/^slice::\[T\]::[^:]+$/);assert.equal(base.reasons.get(file)[i],'unapplied:library-blanket');
  const l=f.result.links[i],d=l.data??{},id='link:'+contentHash(JSON.stringify(['v1',projectId,'rust',file,i]));
  const prev=stored.get(id);assert.ok(prev);const prior=JSON.parse(prev.body);
  const opaque=f.result.symbols.some(s=>s.data?.underOpaqueAttribute&&s.range.start<=l.range.start&&s.range.end>=l.range.end);
  const conditional=!!(d.targets?.length&&String(d.uncertainty).split(';').map(s=>s.trim()).includes('conditional-name-may-be-absent'));
  const gate=conditional?'conditional-set':opaque?'opaque-expansion':['resolved','library'].includes(prev.resolution)?'prior-definite':prev.resolution==='ambiguous'?'prior-candidates':'open-after-stored-gates';bump(gate);
  rows.push({file,index:i,name:l.targetName,range:l.range,key,gate,priorResolution:prev.resolution,priorUncertainty:prior.data?.uncertainty,guards:{receiverGap:d.receiverGap,stdFallbackBlocked:d.stdFallbackBlocked,blocked:d.blocked}});
 }
}
db.close();
writeFileSync(out+'.rows.json',JSON.stringify(rows));
const summary={scipSha256:digest,files:files.length,priorAnswers,priorLibraries,priorTraces,priorDefiniteJoinChanges:0,newSliceOffers:rows.length,storedGateClassification:gates,examples:rows.slice(0,8),baselineCounts:base.counts,candidateCounts:candidate.counts};
writeFileSync(out+'.json',JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));
