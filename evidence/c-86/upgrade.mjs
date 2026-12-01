// Ordinary command-path upgrade probe against one persisted old graph.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
const [root,dist,mode,out]=process.argv.slice(2),load=p=>import(pathToFileURL(join(dist,p)));
const {executeGraph}=await load('graph/commands.js');
const {SqliteGraphStore}=await load('graph/store.js');
const {storagePath}=await load('storage/local.js');
if(mode==='old'){const {initializeWorkspace}=await load('project/workspace.js');await initializeWorkspace(root,undefined,{trust:'trusted'});}
if(mode==='version-warm'){const {default:rust}=await load('graph/languages/rust/index.js');rust.version+='-c86-probe';}
const report=await executeGraph({root,command:mode==='old'||mode==='explicit'?'index':'search',args:mode==='old'||mode==='explicit'?[]:['slice']});
const store=new SqliteGraphStore(storagePath(root,'graph'),undefined,{readOnly:true});
const functions=new Map(store.findSymbols().map(s=>[s.id,s.identity]));
const rows=store.moduleLinks('rust').filter(l=>l.kind==='calls'&&['slice_concrete','slice_generic'].includes(functions.get(l.sourceId)));
store.close();
const walk=p=>existsSync(p)?readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(p,e.name)):[join(p,e.name)]):[];
const artifacts=walk(process.env.PYMTHEG_CACHE_HOME).filter(p=>p.endsWith('.scip')).map(p=>createHash('sha256').update(readFileSync(p)).digest('hex')).sort();
const result={artifacts,mode,sync:report.sync.mode,toolchain:{state:report.toolchain?.rust?.state,reason:report.toolchain?.rust?.reason,cached:report.toolchain?.rust?.cached,key:report.toolchain?.rust?.key},calls:rows.length,sliceTargets:rows.filter(r=>r.libraries?.[0]?.symbol?.startsWith('slice::[T]::')).length};
assert.equal(result.calls,5);writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
