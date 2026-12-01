// Frozen real SCIP control: production parser, phases, indexer and store.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const load=p=>import(pathToFileURL(join(process.cwd(),'dist',p)));
const {SqliteGraphStore,LanguageRegistry,indexProject,fileFacts}=await load('graph/index.js');
const {readScip}=await load('graph/languages/rust/scip.js');
const {joinScip}=await load('graph/languages/rust/toolchain-join.js');
const {default:rust,rustPhases}=await load('graph/languages/rust/index.js');
const [root,cache,out]=process.argv.slice(2);
function search(d){return readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?search(join(d,e.name)):[join(d,e.name)]);}
const scip=search(cache).find(p=>p.endsWith('.scip'));
const documents=readScip(readFileSync(scip));
const {facts}=JSON.parse(readFileSync(scip.replace(/scip$/, 'json')));
let phase='';
const module={...rust,analyze:async ctx=>{
 const joined=joinScip(documents,ctx.files.map(f=>({...f,symbolIds:fileFacts(ctx.projectId,f).symbols.map(s=>s.id)})),facts,true);
 const mapped=ctx.files.map(f=>({...f,result:{...f.result,links:f.result.links.map((l,i)=>{
 const tcl=joined.libraryAnswers.get(f.path)?.get(i),tc=joined.answers.get(f.path)?.get(i),trace=joined.traces.get(f.path)?.get(i);
 return {...l,data:{...l.data,...(tcl?{tcl:{...tcl,scipVersion:undefined}}:{}),...(tc?{tc}:{}),...(trace?{tcTrace:trace}:{})}};
 })}}));
 // The production route omits scipVersion for std; JSON removes undefined.
 const context={projectId:ctx.projectId,files:JSON.parse(JSON.stringify(mapped)),contextFiles:ctx.contextFiles,toolchain:{rustAnalyzer:'frozen-control',configuration:'frozen-control',functionTraces:Object.fromEntries(joined.functionTraces)}};
 writeFileSync(join(out,phase+'-input.json'),JSON.stringify(context));
 const result=rustPhases.analyze(context);
 writeFileSync(join(out,phase+'-analyzed.json'),JSON.stringify(result));
 return result.files;
}};
const store=new SqliteGraphStore(join(out,'phase.sqlite'),'c81-phase');
for(phase of ['cold','warm']){
 const report=await indexProject(root,new LanguageRegistry([module]),store);
 const rows=store.moduleLinks('rust');
 writeFileSync(join(out,phase+'-rows.json'),JSON.stringify(rows));
 console.log(JSON.stringify({phase,rows:rows.length,errors:report.errors,analysisErrors:report.analysisErrors,resolutionErrors:report.resolutionErrors}));
}
store.close();
