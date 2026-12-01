import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
const [root,out]=process.argv.slice(2);mkdirSync(out,{recursive:true});
const read=p=>JSON.parse(readFileSync(join(root,p),'utf8'));
for(const name of ['ripgrep','nushell','jj']){
 const data=read(name+'-joins.json');
 if(name!=='ripgrep')data.productionOfferDecider=read(name+'-gates.json');
 const text=JSON.stringify(data,null,2);assert.ok(!/\/(home|srv|tmp)\//.test(text));writeFileSync(join(out,name+'-joins.json'),text+'\n');
}
for(const name of ['ripgrep-audit.json','controls/controls-results.json']){
 const text=JSON.stringify(read(name),null,2);assert.ok(!/\/(home|srv|tmp)\//.test(text));writeFileSync(join(out,name.split('/').at(-1)),text+'\n');
}
const upgrade=['old','no-bump','explicit','version-probe'].map(n=>read('upgrade-'+n+'.json'));
assert.deepEqual(upgrade.map(r=>r.sliceTargets),[0,0,5,5]);
assert.equal(new Set(upgrade.map(r=>r.toolchain.key)).size,1);
assert.equal(upgrade[2].toolchain.cached,true);assert.equal(upgrade[3].toolchain.cached,true);
writeFileSync(join(out,'upgrade-probe.json'),JSON.stringify({stage:'diagnostic version probe before C-81 main integration',results:upgrade},null,2)+'\n');
const summary=name=>{
 const text=readFileSync(join(root,name),'utf8'),values={};
 for(const [,key,value] of text.matchAll(/^ℹ (tests|pass|fail|cancelled|skipped|todo|duration_ms) ([0-9.]+)/gm))values[key]=Number(value);
 assert.equal(values.fail,0);assert.equal(values.cancelled,0);assert.equal(values.skipped,0);return values;
};
writeFileSync(join(out,'validation-before-integration.json'),JSON.stringify({base:'e9747455',build:'core compilation passed',focused:summary('focused-tests.log'),slices:summary('slice-tests-strict.log'),gates:summary('gate-tests.log'),scopedGatePattern:'D24|gates:|^partial:|^Sol review item 2|^local offers'},null,2)+'\n');
