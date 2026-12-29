#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inspect, reason, observation, compare, platforms } = require('./core.cjs');
const { render } = require('./report.cjs');
const read = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const usage = [
  'node tc-ai/tc.cjs verify DIR GAME [MODEL.json [--trusted]]',
  'node tc-ai/tc.cjs import DIR SOURCE.json BUILD',
  'node tc-ai/tc.cjs report DIR',
  'node tc-ai/tc.cjs run DIR PC|Android [--live TRUSTED.cjs ID]',
  'node tc-ai/tc.cjs record DIR RESULT.json',
  'node tc-ai/tc.cjs issue DIR TARGET ID draft|open|closed [HTTPS_URL]'
].join('\n');

async function main([command, folder, ...args]) {
  if (command === 'verify') {
    const file=path.resolve(folder,'plan.json');
    const plan=fs.existsSync(file)?read(file):null;
    function link(id,build) {
      if(!plan || plan.build!==build) return 'UNMAPPED';
      let source;
      try { source=inspect(plan.source); } catch { return 'UNMAPPED'; }
      if(source.digest!==plan.digest || JSON.stringify(source.cases)!==JSON.stringify(plan.cases)) return 'UNMAPPED';
      const c=source.cases.find(x=>x.id===id);
      if(!c) return 'UNMAPPED';
      return {digest:plan.digest,steps:c.steps,eligible:['PC','Android'].filter(p=>!reason(c,p))};
    }
    return console.log(JSON.stringify(require('./verify.cjs').verifyWith(link,folder,...args)));
  }
  if (!command || command === '--help') return console.log(usage);
  if (!folder) throw Error(usage);
  const dir = path.resolve(folder);
  if (command === 'import') fs.mkdirSync(dir,{recursive:true});
  const file = path.join(dir,'plan.json'), lock = file+'.lock';
  const fd = fs.openSync(lock,'wx');
  try {
    let state = fs.existsSync(file) ? read(file) : null;
    if (state && state.schema !== 1) throw Error('Unknown plan format');
    const save = () => {
      const temp = file+'.'+randomUUID();
      fs.writeFileSync(temp,JSON.stringify(state,null,2)+'\n',{flag:'wx'});
      fs.renameSync(temp,file);
    };
    if (command === 'import') {
      const [source,build] = args;
      if (args.length !== 2 || !build.trim()) throw Error(usage);
      const snapshot = inspect(source);
      if (['plan.json','index.html','issues.json','results.csv'].some(f =>
          path.resolve(dir,f).toLowerCase() === snapshot.source.toLowerCase()))
        throw Error('Use a separate input file');
      if (state && (snapshot.source !== state.source || state.gid !== snapshot.gid ||
          state.spreadsheetId !== snapshot.spreadsheetId || state.name !== snapshot.name))
        throw Error('Different source. Use a fresh run directory.');
      state = {schema:1,history:[],issues:[],...state,...snapshot,build};
      save();
    }
    if (!state) throw Error('Import a source first');
    const current = () => {
      const src = inspect(state.source);
      if (src.digest !== state.digest || JSON.stringify(src.cases)!==JSON.stringify(state.cases))
        throw Error('Source changed. Import again.');
    };
    if (command !== 'report') current();
    function select(id, target) {
      const c = state.cases.find(x=>x.id===id);
      if (!c) throw Error('Unknown ID ' + id);
      const hold = reason(c,target);
      if (hold) throw Error('Held: ' + hold);
      return c;
    }
    function record(r, origin) {
      if (!r || r.digest !== state.digest || r.build !== state.build)
        throw Error('Result digest or build mismatch');
      const c = select(r.id,r.target);
      current();
      const data = observation(dir,r);
      state.history.push({...data, id:c.id, steps:c.steps, target:r.target, build:state.build,
        digest:state.digest, origin, at:new Date().toISOString(),run:randomUUID()});
      save();
    }
    if (command === 'record' && args.length===1) {
      record(read(args[0]),'import');
    } else if (command === 'run') {
      const [target,live,adapter,id] = args;
      if (!platforms.includes(target) || target==='iOS') throw Error('Live and preview targets: PC, Android');
      if (args.length===1) {
        console.log('Preview only. Eligible IDs:',state.cases.filter(c=>!reason(c,target)).map(c=>c.id));
      } else {
        if (args.length!==4 || live!=='--live' || path.extname(adapter)!=='.cjs') throw Error(usage);
        const c = select(id,target);
        const run = require(path.resolve(adapter));
        if (typeof run!=='function') throw Error('Expected an adapter function');
        const request = Object.freeze({id, steps:c.steps, test:Object.freeze({...c}), target,
          digest:state.digest,build:state.build, dir});
        current();
        const result = await run(request);
        if (result?.target!==target || result?.id!==id) throw Error('Result target or ID mismatch');
        record(result,'adapter');
      }
    } else if (command === 'issue') {
      const [target,id,status,url] = args;
      if (![3,4].includes(args.length) || !['draft','open','closed'].includes(status)) throw Error(usage);
      const row = compare(dir,state).find(x=>x.id===id && x.target===target);
      if (row?.verdict!=='FAIL') throw Error('Local issue requires a verified FAIL');
      const r = state.history.slice().reverse().find(x=>x.id===id && x.target===target &&
        x.build===state.build && x.digest===state.digest);
      if (url) {
        const u = new URL(url);
        if (u.protocol!=='https:' || u.username || u.password) throw Error('Use a plain HTTPS link');
      }
      const issue = row.issue || {run:r.run, id,target,build:r.build,steps:r.steps,expected:r.expected,
        actual:r.actual,proof:r.proof};
      issue.status=status;
      if (url) issue.url = new URL(url).href;
      if (!row.issue) state.issues.push(issue);
      save();
    } else if (!['import','report'].includes(command) || (command==='report' && args.length)) {
      throw Error(usage);
    }
    const rows = compare(dir,state);
    render(dir,state,rows);
    console.log(JSON.stringify({file:path.join(dir,'index.html'),build:state.build,digest:state.digest,
      cases:state.cases.length,recorded:rows.filter(r=>r.at).length,
      held:rows.filter(r=>r.hold).length,issues:state.issues.length}));
  } finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}
main(process.argv.slice(2)).catch(err=>{console.error(err.message);process.exitCode=1;});
