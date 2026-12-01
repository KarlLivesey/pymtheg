// Evidence-only replay. Run after building core; inputs and caches stay outside Git.
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {writeFileSync,rmSync} from 'node:fs';
const load=p=>import(pathToFileURL(join(process.cwd(),'dist',p)));
const {executeGraph}=await load('graph/commands.js');
const {SqliteGraphStore}=await load('graph/store.js');
const {storagePath}=await load('storage/local.js');
const {writeLocalTrust}=await load('project/local-trust.js');
const root=process.argv[2], out=process.argv[3];
await writeLocalTrust(root,'trusted');
if(process.env.C81_RESET==='1') for(const suffix of ['', '-wal', '-shm']) rmSync(storagePath(root,'graph')+suffix,{force:true});
const {default:rust}=await load('graph/languages/rust/index.js');
let currentPhase='';
const analyze=rust.analyze;
rust.analyze=async context=>{
 writeFileSync(join(out,currentPhase+'-input.json'),JSON.stringify(context.files));
 const result=await analyze(context);
 writeFileSync(join(out,currentPhase+'-analyzed.json'),JSON.stringify(result));
 return result;
};
const read=()=>{const s=new SqliteGraphStore(storagePath(root,'graph'),undefined,{readOnly:true});try{return s.moduleLinks('rust');}finally{s.close();}};
const snapshots=[];
for (const phase of ['cold','warm']) {
 currentPhase=phase;
 const report=await executeGraph({command:'index',root});
 const rows=read(); snapshots.push(rows);
 writeFileSync(join(out,phase+'.json'),JSON.stringify(rows));
 console.log(JSON.stringify({phase,toolchain:Object.fromEntries(Object.entries(report.toolchain?.rust??{}).filter(([k])=>["state","cached","libraryAnswers","upgradedLinks","confirmedLinks","disagreements"].includes(k))),rows:rows.length,errors:report.sync?.report?.errors}));
}
const byId=new Map(snapshots[1].map(b=>[b.id,b]));
const changes=snapshots[0].flatMap(a=>{const b=byId.get(a.id);return JSON.stringify(a.libraries)===JSON.stringify(b?.libraries)?[]:[{cold:a,warm:b}];});
writeFileSync(join(out,'full-differences.json'),JSON.stringify(changes,null,2));
console.log(JSON.stringify({changes:changes.length}));
