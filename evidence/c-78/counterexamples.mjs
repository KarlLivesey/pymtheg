// SPDX-License-Identifier: MIT
// Public synthetic snapshots. Runs analysis with production dependency readers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DependencyInputs } from '../../dist/graph/dependency-inputs.js';
import { declaredGlobalNames } from '../../dist/graph/languages/typescript/project.js';
const { default: module }=await import(pathToFileURL(process.argv[2]));
const hash=text=>createHash('sha256').update(text).digest('hex');
const nodeTypes={
 'node_modules/@types/node/package.json':JSON.stringify({name:'@types/node',version:'20.0.0',types:'index.d.ts'}),
 'node_modules/@types/node/index.d.ts':'export {}; declare global { interface Console { log(...data: any[]): void } var console: Console; }',
};
const config=extra=>JSON.stringify({compilerOptions:{strict:true,target:'es2022',lib:['es2022','dom'],types:['node'],...extra},include:['src']});
const base={'package.json':JSON.stringify({devDependencies:{'@types/node':'20.0.0'}}),'tsconfig.json':config({}),'src/use.ts':'console.log("x"); export {};',...nodeTypes};
const cases={
 clean:{},
 'failed-module':{'src/bad.ts':'export const helper = ;'},
 'failed-local-module-names':{'src/bad.ts':'export const console = {log() {}}; export interface Console { log(): void } export const helper = ;'},
 'failed-other-script':{'src/bad.ts':'const unrelated = ;'},
 'failed-console-script':{'src/bad.ts':'var console = { log() {} }; const broken = ;'},
 'failed-console-interface':{'src/bad.ts':'interface Console { log(x: "special"): number } const broken = ;'},
 'failed-global-augmentation':{'src/bad.ts':'export {}; declare global { interface Console { log(x: "special"): number } } const broken = ;'},
 'failed-nested-script-binding':{'src/bad.ts':'if (true) { var console = { log() {} }; } const broken = ;'},
 'repaired-nested-script-binding':{'src/bad.ts':'if (true) { var console = { log() {} }; } const broken = 0;'},
 'readable-global-augmentation':{'src/bad.ts':'export {}; declare global { interface Console { log(x: "x"): number } }'},
 'ambiguous-receiver':{'src/use.ts':'declare const console: Console | { log(x: string): number }; console.log("x"); export {};'},
 'nested-global-module':{'src/bad.ts':'export {}; declare module "console" { global { interface Console { log(x: "x"): number } } } const broken = ;'},
 'repaired-nested-global-module':{'src/bad.ts':'export {}; declare module "console" { global { interface Console { log(x: "x"): number } } } const broken = 0;'},
 'ambient-runtime-global':{'node_modules/@types/node/index.d.ts':'declare module "console" { global { interface Console { log(...data: any[]): void } var console: Console; } export = console; }'},
 'ambient-runtime-failed-augmentation':{'node_modules/@types/node/index.d.ts':'declare module "console" { global { interface Console { log(...data: any[]): void } var console: Console; } export = console; }','src/bad.ts':'export {}; declare module "console" { global { interface Console { log(x: "x"): number } } } const broken = ;'},
 'ambient-runtime-repaired-augmentation':{'node_modules/@types/node/index.d.ts':'declare module "console" { global { interface Console { log(...data: any[]): void } var console: Console; } export = console; }','src/bad.ts':'export {}; declare module "console" { global { interface Console { log(x: "x"): number } } } const broken = 0;'},
 'clean-missing-runtime-evidence':{'package.json':'{}','tsconfig.json':config({types:[]}),...Object.fromEntries(Object.keys(nodeTypes).map(k=>[k,null])),'src/use.ts':'process.cwd(); console.log("x"); export {};'},
 'missing-node':{'node_modules/@types/node/index.d.ts':null,'node_modules/@types/node/package.json':null,'src/bad.ts':'export const helper = ;'},
 'missing-runtime-evidence':{'package.json':'{}','tsconfig.json':config({types:[]}),...Object.fromEntries(Object.keys(nodeTypes).map(k=>[k,null])),'src/bad.ts':'export const helper = ;','src/use.ts':'process.cwd(); console.log("x"); export {};'},
 'no-runtime-declaration':{'package.json':'{}','tsconfig.json':config({types:[],lib:['es2022']}),...Object.fromEntries(Object.keys(nodeTypes).map(k=>[k,null])),'src/bad.ts':'export const helper = ;'},
 'missing-base':{'tsconfig.json':JSON.stringify({extends:'./absent.json',compilerOptions:{allowJs:true},include:['src']}),'src/bad.ts':'export const helper = ;'},
};
const output=[];
for(const [name,extra] of Object.entries(cases)){
 const entries=Object.entries({...base,...extra}).filter(([,t])=>t!==null);
 const root=join(process.env.PYM_SCRATCH,'fixtures',name); mkdirSync(root,{recursive:true});
 for(const [path,text] of entries){const to=join(root,path);mkdirSync(dirname(to),{recursive:true});writeFileSync(to,text);}
 const files=entries.filter(([p])=>!p.startsWith('node_modules/')&&!p.endsWith('.json')).map(([path,text])=>({path,text,hash:hash(text),module:'typescript',version:module.version,result:{status:'clean',diagnostics:[],symbols:[],links:[]}}));
 const contextFiles=entries.filter(([p])=>!p.startsWith('node_modules/')&&p.endsWith('.json')).map(([path,text])=>({path,text,hash:hash(text),status:'clean',diagnostics:[]}));
 const modes={};
 for(const mode of ['baseline','lift','empty-names']){
  process.env.C78_MODE=mode;
  const result=await module.analyze({projectId:'c78-fixture',files,contextFiles,changedFiles:files.map(f=>f.path),changedContextFiles:contextFiles.map(f=>f.path),dependencyInputs:new DependencyInputs(root,'typescript'),firstIndex:true});
  const analyzed=Array.isArray(result)?result:result.files;
  const use=analyzed.find(f=>f.path==='src/use.ts');const links=use.result.links.filter(l=>l.kind==='calls'&&l.targetName==='console.log');assert.equal(links.length,1,name+':'+mode);
  const symbols=analyzed.flatMap(f=>f.result.symbols.map((s,i)=>({...s,id:f.path+'#'+s.key,file:f.path,module:'typescript',ordinal:i,status:f.result.status})));
  const probe={...links[0],id:'console-probe',file:'src/use.ts',module:'typescript',origin:'parse',resolution:'unresolved',candidates:[]};
  const resolved=module.resolve({symbols,links:[probe]});
  const withoutAssumptions={...probe,data:{...probe.data}};delete withoutAssumptions.data.assumes;
  const unsafe=module.resolve({symbols,links:[withoutAssumptions]});
  modes[mode]={status:use.result.status,link:links[0],resolution:resolved[0]??null,assumptionClearedResolution:unsafe[0]??null,failures:analyzed.filter(f=>f.result.status==='failed').map(f=>f.path)};
 }
 const bad=entries.find(([p])=>p==='src/bad.ts');
 output.push({case:name,failedNames:bad?declaredGlobalNames(bad[0],bad[1]):[],modes});
 console.log(JSON.stringify({case:name,modes:Object.fromEntries(Object.entries(modes).map(([m,r])=>[m,{reason:r.link.data?.reason,facts:r.link.data?.libraryFacts,targets:r.link.data?.targets,merged:r.link.data?.mergedGlobal}]))}));
}

const byName=new Map(output.map(r=>[r.case,r]));
const data=(name,mode='baseline')=>byName.get(name).modes[mode].link.data??{};
assert.equal(data('failed-module').reason,'external');
assert.equal(data('failed-module','lift').libraryFacts.length,2);
assert.equal(data('failed-module','empty-names').libraryFacts.length,2);
assert.deepEqual(byName.get('failed-local-module-names').failedNames,[]);
assert.ok(byName.get('failed-console-script').failedNames.includes('console'));
assert.equal(data('failed-console-script').reason,'external');
assert.equal(data('failed-console-script','lift').libraryFacts.length,2);
for(const name of ['failed-console-interface','failed-global-augmentation'])for(const mode of ['baseline','lift','empty-names'])assert.equal(data(name,mode).reason,'invalid-code');
for(const name of ['ambiguous-receiver','readable-global-augmentation'])for(const mode of ['baseline','lift','empty-names']){assert.ok(data(name,mode).targets.length);assert.ok(data(name,mode).libraryFacts.length);assert.equal(data(name,mode).mergedGlobal,undefined);}
assert.equal(data('clean-missing-runtime-evidence').libraryFacts.length,2);
assert.equal(data('missing-runtime-evidence','lift').libraryFacts.length,1);
assert.equal(data('missing-runtime-evidence','empty-names').libraryFacts[0].ecosystem,'dom');
assert.equal(data('missing-node','lift').libraryFacts.length,2);
assert.equal(data('missing-node','lift').mergedGlobal,undefined);
for(const mode of ['baseline','lift','empty-names']){assert.equal(data('no-runtime-declaration',mode).reason,'no-symbol');assert.equal(data('missing-base',mode).reason,'incomplete-config');}
for(const name of ['failed-module','missing-runtime-evidence','failed-console-script'])for(const mode of ['baseline','lift','empty-names'])assert.equal(byName.get(name).modes[mode].resolution,null);
assert.equal(byName.get('missing-runtime-evidence').modes.lift.assumptionClearedResolution.library.ecosystem,'dom');
assert.equal(byName.get('clean-missing-runtime-evidence').modes.baseline.resolution.libraries.length,2);
console.log(JSON.stringify({assertions:'passed',cases:output.length,analyses:output.length*3}));
writeFileSync(process.argv[3],JSON.stringify(output,null,2)+'\n');
