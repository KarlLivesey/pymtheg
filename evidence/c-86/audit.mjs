import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.argv[2],read=p=>JSON.parse(readFileSync(join(root,p)));
const key=r=>JSON.stringify([r.resolution,r.targetId,r.candidates,r.libraries]);
const phases=[];
for(const phase of ['cold','warm']){
 const base=read('baseline/'+phase+'.json'),candidate=read('candidate/'+phase+'.json'),byId=new Map(candidate.map(r=>[r.id,r]));
 let definite=0,gains=0,metadata=0;const samples=[];
 assert.equal(base.length,candidate.length);
 for(const b of base){const c=byId.get(b.id);assert.ok(c);
  if(['resolved','library'].includes(b.resolution)){assert.equal(JSON.stringify(c),JSON.stringify(b),'prior definite row changed: '+b.file);definite++;}
  else if(key(b)!==key(c)){assert.equal(b.resolution,'unresolved');assert.equal(c.resolution,'library');assert.match(c.libraries[0].symbol,/^slice::\[T\]::/);gains++;if(samples.length<4)samples.push({file:c.file,name:c.targetName,key:c.libraries[0].symbol});}
  else if(JSON.stringify(b)!==JSON.stringify(c)){assert.equal(c.data.toolchainOutcome,'library:withheld:opaque-expansion');metadata++;}
 }
 phases.push({phase,rows:base.length,priorDefiniteRowsPreserved:definite,newLibraryTargets:gains,opaqueOutcomeOnly:metadata,samples});
}
const bc=read('baseline/cold.json'),bw=new Map(read('baseline/warm.json').map(r=>[r.id,r]));
const cc=read('candidate/cold.json'),cw=new Map(read('candidate/warm.json').map(r=>[r.id,r]));
const baseChurn=bc.filter(r=>key(r)!==key(bw.get(r.id))),candidateChurn=cc.filter(r=>key(r)!==key(cw.get(r.id)));
assert.equal(baseChurn.length,16);assert.deepEqual(candidateChurn.map(r=>r.id).sort(),baseChurn.map(r=>r.id).sort());
const baseMap=new Map(bc.map(r=>[r.id,r]));const gained=cc.filter(r=>key(r)!==key(baseMap.get(r.id)));
for(const row of gained){assert.equal(JSON.stringify(cw.get(row.id)),JSON.stringify(row));assert.ok(row.data.toolchainLibrary.routeOff.uncertainty);}
const result={base:'e9747455',phases,preExistingWarmTargetChanges:baseChurn.length,candidateWarmTargetChanges:candidateChurn.length,newTargetWarmRowChanges:0,baselineChurnNames:[...new Set(baseChurn.map(r=>r.targetName))],scope:'matching project identity, source input and raw compiler cache; no canonical ID remapping'};
writeFileSync(join(root,'ripgrep-audit.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
