// Model-only diagnostic on the retained captured snapshot and installed input.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [root,oldDist,newDist,out]=process.argv.slice(2);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const db=new DatabaseSync(join(root,'.pymtheg/rebuildable/graph.sqlite'),{readOnly:true});
const files=db.prepare('SELECT path,body FROM graph_files ORDER BY path').all().map(r=>{const f=JSON.parse(r.body);return {path:r.path,text:f.text,hash:f.hash};});
const contextRows=db.prepare('SELECT * FROM graph_contexts ORDER BY path').all(),contexts=contextRows.map(r=>JSON.parse(r.body));
const prior=JSON.parse(readFileSync(new URL('./validation.json',import.meta.url)));
const sourceInventorySha256=hash(files.map(({path,hash})=>({path,hash}))),contextInventorySha256=hash(contextRows);
const results=[];
for(const [label,dist] of [['module56-on-retained-input',oldDist],['prospective-module59-on-retained-input',newDist]]){
 const {projectModel}=await import(pathToFileURL(join(dist,'graph/languages/typescript/project.js')));
 const {DependencyInputs}=await import(pathToFileURL(join(dist,'graph/dependency-inputs.js')));
 const model=projectModel(files,contexts,new DependencyInputs(root,'typescript'));
 results.push({label,hasWorkspacePackages:model.hasWorkspacePackages,hasDenoImports:model.hasDenoImports,workspaceRoots:model.workspaceRoots.size,groups:model.groups.length,groupsSha256:hash(model.groups.map(g=>({config:g.config,roots:g.roots,limitations:g.limitations}))),groupRoots:model.groups.map(g=>({config:g.config,roots:g.roots.length})),policy:model.hasWorkspacePackages?'owned-first dependencies on demand, full warm-up retry on stack limit':'full dependency warm-up'});
}
const result={sourceInventorySha256,contextInventorySha256,sourceInventoryMatchesPriorReplay:sourceInventorySha256===prior.sourceInventorySha256,contextInventoryMatchesPriorReplay:contextInventorySha256===prior.contextInventorySha256,results};
writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));db.close();
