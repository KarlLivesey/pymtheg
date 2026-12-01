// Same-ID cold/warm replay; source and installed dependencies are copied inputs.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdirSync} from 'node:fs';
const [root,dist,out]=process.argv.slice(2),load=p=>import(pathToFileURL(join(dist,p)));
const {indexProject,LanguageRegistry,SqliteGraphStore}=await load('graph/index.js');
const {default:typescript}=await load('graph/languages/typescript/index.js');
mkdirSync(out,{recursive:true});
const store=new SqliteGraphStore(join(out,'graph.sqlite'),'c88-material-ui');
for(const phase of ['cold','warm']){
 const report=await indexProject(root,new LanguageRegistry([typescript]),store);
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.analysisErrors,[]);assert.deepEqual(report.resolutionErrors,[]);
 console.log(JSON.stringify({phase,indexed:report.indexed,unchanged:report.unchanged,failed:report.failed,failedCount:report.failedCount,counts:store.counts()}));
 if(phase==='cold'){
  const {DatabaseSync,backup}=await import('node:sqlite');
  const reader=new DatabaseSync(join(out,'graph.sqlite'),{readOnly:true});try{await backup(reader,join(out,'cold.sqlite'));}finally{reader.close();}
 }
}
store.close();
