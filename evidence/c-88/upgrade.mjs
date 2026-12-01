// Read a persisted old graph through ordinary explicit and warm commands.
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [root,dist,mode,out]=process.argv.slice(2),load=p=>import(pathToFileURL(join(dist,p)));
const {default:typescript}=await load('graph/languages/typescript/index.js');
if(mode==='version-warm')typescript.version+='-c88-probe';
if(mode==='old'){const {initializeWorkspace}=await load('project/workspace.js');await initializeWorkspace(root,undefined,{trust:'trusted'});}
const {executeGraph}=await load('graph/commands.js');
const {SqliteGraphStore}=await load('graph/store.js');
const {storagePath}=await load('storage/local.js');
const report=await executeGraph({root,command:mode==='old'||mode==='explicit'?'index':'search',args:mode==='old'||mode==='explicit'?[]:['run']});
const store=new SqliteGraphStore(storagePath(root,'graph'),undefined,{readOnly:true});
const calls=store.moduleLinks('typescript').filter(l=>l.kind==='calls'&&l.targetName==='(expression)');
const targets=calls.map(l=>l.targetId?store.getSymbol(l.targetId)?.identity:undefined);
store.close();assert.equal(calls.length,1);
const result={mode,rows:calls,targets,sync:report.sync.mode,resolution:calls[0].resolution,reason:calls[0].data?.reason,modules:report.modules.map(m=>({id:m.id,version:m.version,indexedVersions:m.indexedVersions}))};
writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
