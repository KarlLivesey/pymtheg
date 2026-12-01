// Controlled SCIP fixture isolating normalization across an unchanged write.
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const load=p=>import(pathToFileURL(join(process.cwd(),'dist',p)));
const {SqliteGraphStore,LanguageRegistry,indexProject}=await load('graph/index.js');
const {default:rust,rustPhases}=await load('graph/languages/rust/index.js');
const root=process.argv[2]; mkdirSync(join(root,'src'),{recursive:true});
const text='pub fn f(x: Option<()>) -> Option<()> { match x { None => None, Some(v) => Some(v) } }\n';
writeFileSync(join(root,'Cargo.toml'),'[package]\nname="fixture"\nversion="0.1.0"\nedition="2021"\n');
writeFileSync(join(root,'src/lib.rs'),text);
const at=text.indexOf('=> None')+3;
const results=[];
for(const mode of ['source-only','ordinary','force-write','restore-resolver']) {
 let turn=0; const inputs=[];
 const mod={...rust,analyze:async ctx=>{
  const files=ctx.files.map(f=>({...f,result:{...f.result,links:f.result.links.map(l=>l.range.start===at&&l.targetName==='None'&&mode!=='source-only'?{...l,data:{...l.data,tcl:{ecosystem:'rust-std',unit:'core',symbol:'option::Option::None'}}}:l)}}));
  const output=rustPhases.analyze({projectId:ctx.projectId,files,contextFiles:ctx.contextFiles,...(mode!=='source-only'?{toolchain:{rustAnalyzer:'controlled',configuration:'controlled',functionTraces:{}}}:{})});
  if(mode==='force-write') output.files[0].result.data={...output.files[0].result.data,probeTurn:turn};
  return output.files;
 },resolve:async ctx=>{
  const l=ctx.links.find(l=>l.range.start===at&&l.targetName==='None');
  inputs.push({turn,data:structuredClone(l.data)});
  if(mode==='restore-resolver') ctx={...ctx,links:ctx.links.map(l=>({...l,data:{...(l.data?.toolchainLibrary?.routeOff??{}),...l.data}}))};
  return rust.resolve(ctx);
 }};
 const store=new SqliteGraphStore(':memory:','minimal');const rows=[];
 for(turn=0;turn<3;turn++){
  const report=await indexProject(root,new LanguageRegistry([mod]),store);
  assert.deepEqual([...report.errors,...report.analysisErrors,...report.resolutionErrors],[]);
  const l=store.moduleLinks('rust').find(l=>l.range.start===at&&l.targetName==='None');
  rows.push({turn,resolution:l.resolution,libraries:l.libraries,data:l.data});
 }
 results.push({mode,inputs,rows});store.close();
}
assert.deepEqual(results.find(r=>r.mode==='ordinary').rows.map(r=>r.libraries?.[0]?.unit),['core','std','std']);
for(const mode of ['force-write','restore-resolver']) assert.deepEqual(results.find(r=>r.mode===mode).rows.map(r=>r.libraries?.[0]?.unit),['core','core','core']);
console.log(JSON.stringify({source:text,at,results},null,2));
