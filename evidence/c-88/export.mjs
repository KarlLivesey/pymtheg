// Ordinary production refresh export, including the fixed D23 merged-global rule.
import {readFileSync,writeFileSync,mkdirSync,symlinkSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {exportRefresh} from '../../scripts/sweep/coverage-refresh-export.mjs';
import {mergedGlobalLevel2} from '../../scripts/sweep/coverage-rules.mjs';
const scratch=process.argv[2],output=[];
for(const name of ['baseline','candidate-final']){
 const attempt=join(scratch,'refresh-input',name),graph=join(attempt,'checkout/.pymtheg/rebuildable');mkdirSync(graph,{recursive:true});
 const path=join(scratch,name,'graph.sqlite');if(!existsSync(join(graph,'graph.sqlite')))symlinkSync(path,join(graph,'graph.sqlite'));
 const log=JSON.parse(readFileSync(join(scratch,name==='baseline'?'baseline.log':'candidate-final.log'),'utf8').trim().split('\n').at(-1));writeFileSync(join(attempt,'warm.out'),JSON.stringify({counts:log.counts}));
 const repo={id:'mui/material-ui',language:'typescript',commit:'63c1adaf0e2713bf772f07356c568441f310ad46',outcome:'finished'};
 const out=join(scratch,`refresh-${name}.json`);exportRefresh({mode:'installed',release:{sha256:'c88-matching-input'},repos:[repo]},out,()=>attempt);
 const record=JSON.parse(readFileSync(out)).repos[0];
 const db=new DatabaseSync(path,{readOnly:true});let marked=0,proven=0,libraryCandidates=0,checkoutCandidates=0;
 const lib=db.prepare("SELECT ecosystem,unit,symbol FROM graph_library_targets WHERE link=? AND role='candidate'");const local=db.prepare('SELECT count(*) n FROM graph_candidates WHERE link=?');
 for(const row of db.prepare("SELECT id,body FROM graph_links WHERE resolution='ambiguous'").iterate()){
  const data=JSON.parse(row.body).data;if(!data?.mergedGlobal)continue;marked++;const ls=lib.all(row.id),cs=local.get(row.id).n;libraryCandidates+=ls.length;checkoutCandidates+=cs;if(mergedGlobalLevel2(data,ls,cs))proven++;
 }
 assert.equal(marked,911);assert.equal(proven,marked);assert.equal(record.counts.typescript.merged,proven);
 output.push({name,counts:record.counts,mergedControl:{marked,proven,libraryCandidates,checkoutCandidates}});db.close();
}
assert.equal(output[0].counts.typescript.level2,352141);assert.equal(output[1].counts.typescript.level2,367002);
writeFileSync(join(scratch,'refresh-totals.json'),JSON.stringify(output,null,2));console.log(JSON.stringify(output));
