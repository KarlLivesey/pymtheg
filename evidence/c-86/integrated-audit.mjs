import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const root=process.argv[2],variant=process.argv[3]??'integrated',read=p=>JSON.parse(readFileSync(join(root,p)));
const bc=read('current-main/cold.json'),bw=read('current-main/warm.json'),cc=read(variant+'/cold.json'),cw=read(variant+'/warm.json');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
assert.equal(hash(bc),hash(bw),'current main cold/warm rows differ');assert.equal(hash(cc),hash(cw),'integrated cold/warm rows differ');
const result=[];
for(const [phase,base,candidate] of [['cold',bc,cc],['warm',bw,cw]]){
 const byId=new Map(candidate.map(r=>[r.id,r]));assert.equal(base.length,candidate.length);
 let priorDefinite=0,gains=0,opaque=0,guardChecks=0;
 for(const b of base){const c=byId.get(b.id);assert.ok(c);
  if(JSON.stringify(b)===JSON.stringify(c)){if(['resolved','library'].includes(b.resolution))priorDefinite++;continue;}
  assert.equal(b.resolution,'unresolved');
  if(c.resolution==='library'){
   assert.match(c.libraries[0].symbol,/^slice::\[T\]::/);assert.ok(['core','alloc'].includes(c.libraries[0].unit));gains++;
   const off=c.data.toolchainLibrary.routeOff;
   assert.equal(JSON.stringify(off),JSON.stringify(b.data),'route-off facts differ from original open row');
   guardChecks+=Object.keys(off).length;
  }else{assert.equal(c.resolution,'unresolved');assert.equal(c.data.toolchainOutcome,'library:withheld:opaque-expansion');opaque++;}
 }
 assert.equal(gains,379);assert.equal(opaque,2);result.push({phase,rows:base.length,priorDefiniteRowsPreserved:priorDefinite,newSliceTargets:gains,opaqueWithheld:opaque,routeOffFieldChecks:guardChecks});
}
const logs=n=>readFileSync(join(root,n),'utf8').trim().split('\n').map(JSON.parse);
const baselineLogs=logs('current-main.log'),candidateLogs=logs(variant+'.log');
for(const list of [baselineLogs,candidateLogs])assert.ok(list.every(r=>r.partial.length===0));
assert.equal(baselineLogs[1].key,candidateLogs[0].key);assert.equal(candidateLogs[0].cached,true);assert.equal(candidateLogs[1].cached,true);
assert.equal(JSON.stringify(baselineLogs[1].artifacts),JSON.stringify(candidateLogs[0].artifacts));
assert.equal(JSON.stringify(candidateLogs[0].artifacts),JSON.stringify(candidateLogs[1].artifacts));
const summary={base:'959bda946ca147f1115bdb37c103a1b34870ae0b',rustModuleVersion:'56',comparisons:result,coldWarmFullRowChanges:{main:0,candidate:0},hashes:{mainCold:hash(bc),mainWarm:hash(bw),candidateCold:hash(cc),candidateWarm:hash(cw)},rawCompilerCache:{key:candidateLogs[0].key,artifacts:candidateLogs[0].artifacts,candidateColdCached:true,candidateWarmCached:true}};
writeFileSync(join(root,variant+'-audit.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));
