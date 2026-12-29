'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {buildSnapshot} = require('../tc-team/lib/snapshot_local.js');
const {parse,reason,observation} = require('./core.cjs');
const snapshot = () => buildSnapshot([['Scope','Group','Case','정상','Check <button>','PC/모바일','']], 'Feature');
function setup(t) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'qa-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const save = (file,data) => {
    const full = path.join(dir,file);
    fs.writeFileSync(full,typeof data==='string'?data:JSON.stringify(data));
    return full;
  };
  const source = save('source.json',snapshot());
  const read = file=>fs.readFileSync(path.join(dir,file),'utf8');
  const plan = ()=>JSON.parse(read('plan.json'));
  const call = (op,...args) => {
    const r = spawnSync(process.execPath,[path.join(__dirname,'tc.cjs'),op,dir,...args],{windowsHide:true,encoding:'utf8'});
    if(r.status!==0) throw Error(r.stderr);
    return r.stdout;
  };
  call('import',source,'one');
  return {dir,save,source,read,plan,call};
}

test('S5 and Sheet values keep source text, IDs, links and human fields',()=>{
  const s = snapshot();
  const c = parse(s).cases[0];
  assert.equal(c.id,'001');
  assert.equal(c.steps,s.rows[0][5]);
  s.headers = [...s.headers];
  s.headers.splice(9,0,'링크');
  s.rows[0].splice(9,0,'issue');
  s.rows[0][10]='note';
  const row = parse({values:[s.headers,...s.rows]}).cases[0];
  assert.deepEqual(row,{...c,link:'issue',note:'note'});
  assert.deepEqual(parse({rows:[s.headers,...s.rows]}).cases[0],row);
});
test('reject ambiguous headers, duplicate IDs and missing steps',()=>{
  const s = snapshot();
  assert.throws(()=>parse({...s,headers:s.headers.concat('비고')}),/Duplicate/);
  assert.throws(()=>parse({...s,headers:s.headers.slice(0,-1)}),/Missing/);
  assert.throws(()=>parse({...s,rows:[...s.rows,['TC001',...s.rows[0].slice(1)]]}),/duplicate/);
  s.rows[0][5]=' ';
  assert.throws(()=>parse(s),/Empty/);
});
test('manual, deferred, excluded and platform holds',()=>{
  const row = parse(snapshot()).cases[0];
  for (const note of ['업무 확인사항','기획 확인 필요','추후 구현','마일스톤 제외'])
    assert.ok(reason({...row,note},'PC'));
  assert.ok(reason({...row,group:'기본기능'},'PC'));
  assert.ok(reason({...row,mobile:'N/A'},'Android'));
  assert.ok(reason({...row,pc:'N/A'},'PC'));
  assert.ok(reason({...row,platform:'PC'},'Android'));
  assert.equal(reason(row,'Android'),'');
});
test('dry run, adapter, comparison, local issue, proof tampering and refresh',t=>{
  const {dir,save,source,read,plan,call}=setup(t);
  const s=snapshot();
  s.rows[0][7]='PASS';
  s.rows[0][5]='=123</script><script>alert(1)</script>';
  save('source.json',s);
  call('import',source,'one');
  assert.match(call('run','PC'),/Preview/);
  assert.equal(plan().history.length,0);
  assert.throws(()=>call('run','iOS'),/targets/);
  const evidence=save('proof.txt','observed text');
  const adapter=save('fixture.cjs','module.exports = req => ({...req,verdict:"FAIL",expected:"visible",actual:"missing",evidence:'+JSON.stringify(evidence)+'})');
  call('run','PC','--live',adapter,'001');
  assert.match(read('index.html'),/data-diff="true"/);
  assert.doesNotMatch(read('index.html'),/<script>alert/);
  assert.match(read('results.csv'),/"'=123/);
  assert.throws(()=>call('issue','PC','001','open','javascript:void(0)'),/HTTPS/);
  call('issue','PC','001','draft');
  call('issue','PC','001','closed');
  assert.equal(plan().issues.length,1);
  assert.equal(plan().issues[0].status,'closed');
  save(path.join('evidence',plan().history[0].proof),'changed');
  call('report');
  assert.match(read('index.html'),/Evidence missing/);
  assert.throws(()=>call('issue','PC','001','open'),/verified FAIL/);
  s.rows[0][5]='new';
  s.rows[0][9]='업무 확인사항';
  save('source.json',s);
  assert.throws(()=>call('run','PC','--live',adapter,'001'),/Source changed/);
  call('import',source,'two');
  assert.throws(()=>call('run','PC','--live',adapter,'001'),/Held/);
  assert.equal(plan().history.length,1);
  assert.doesNotMatch(read('index.html'),/data-status="FAIL"/);
  assert.deepEqual(JSON.parse(read('source.json')),s);
  assert.throws(()=>observation(dir,{verdict:'PASS',actual:'x'}),/require/);
});
test('iOS imports are bound to build and source. Mobile human results stay shared',t=>{
  const {save,plan,call,read,source}=setup(t);
  const r={id:'001',target:'iOS',digest:plan().digest,build:'one',verdict:'PASS',
    expected:'shown',actual:'shown',evidence:save('proof.txt','shown')};
  for (const change of [{build:'wrong'},{digest:'wrong'},{id:'unknown'}])
    assert.throws(()=>call('record',save('record.json',{...r,...change})));
  call('record',save('record.json',r));
  assert.equal(plan().history[0].origin,'import');
  assert.match(read('index.html'),/data-platform="iOS" data-status="PASS" data-diff="false"/);
  call('import',source,'two');
  assert.doesNotMatch(read('index.html'),/data-status="PASS"/);
});

test('verify links only same-build IDs without changing the plan',t=>{
  const {dir,save,read,call,source}=setup(t);
  const before=read('plan.json');
  for(const build of ['one','two']){
    const file=save('model.json',{build,checks:[{id:'a',tc:'001',kind:'integer',basis:'test',expected:'positive',vars:{x:[0,0]},assert:['>','x',0]}]});
    const out=JSON.parse(call('verify',dir,file));
    const [row]=JSON.parse(fs.readFileSync(path.join(out.dir,'repro.json'),'utf8'));
    if(build==='one') assert.deepEqual(row.review.eligible,['PC','Android']);
    else assert.equal(row.review,'UNMAPPED');
    assert.equal(read('plan.json'),before);
    if(build==='one'){
      fs.appendFileSync(source,' ');
      const retry=JSON.parse(call('verify',dir,file));
      assert.equal(JSON.parse(fs.readFileSync(path.join(retry.dir,'repro.json'),'utf8'))[0].review,'UNMAPPED');
    }
  }
});
