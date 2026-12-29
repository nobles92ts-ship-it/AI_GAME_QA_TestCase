'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {verify}=require('./verify.cjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'verify game '));
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const base={id:'one',tc:'A',basis:'rule 1',expected:'non-negative',kind:'integer',vars:{x:[-2,2]},assert:['>=','x',0]};
function run(...checks) {
  const file=path.join(root,'checks.json');
  fs.writeFileSync(file,JSON.stringify({build:'test',checks}));
  const result=verify(root,root,file);
  const read=f=>JSON.parse(fs.readFileSync(path.join(result.dir,f+'.json')));
  assert.equal(result.liveRuns,0);
  return {rows:read('verification').results,repro:read('repro'),result};
}
test('engine signals and no input',()=>{
  for(const [name,signal] of [['test.uproject','Unreal'],['project.godot','Godot'],['ProjectVersion.txt','Unity'],['main.ts','Web'],['lib.rs','Rust'],['go.mod','Go'],['test.java','Java']]){
    fs.writeFileSync(path.join(root,name),'');
    const r=verify(root,root);
    assert.ok(r.env.signals.includes(signal));
    assert.equal(r.checks,0);
  }
});
test('negative witness is a candidate only',()=>{
  const {repro,rows}=run(base);
  assert.equal(repro.length,1);
  assert.ok(repro[0].input.x<0);
  assert.equal(repro[0].live,'NOT_RUN');
  if(process.env.TC_AI_Z3) assert.equal(rows[0].engine,'z3');
});
test('full finite check with exact arithmetic',()=>{
  const {rows,repro}=run({...base,engine:'finite',assert:['>=',['*','x','x'],0]});
  assert.equal(rows[0].checked,5);
  assert.equal(rows[0].status,'MODEL_HOLDS');
  assert.equal(repro.length,0);
});
test('solver agrees on valid nonlinear property',()=>{
  const {rows}=run({...base,assert:['>=',['*','x','x'],0]});
  assert.equal(rows[0].status,'MODEL_HOLDS');
  if(process.env.TC_AI_Z3) assert.equal(rows[0].engine,'z3');
});
test('bad data and exhausted bounds never count as verified',()=>{
  const {result}=run({...base,assert:['eval','x',1]},
    {...base,id:'two',engine:'finite',vars:{x:[0,100001]}},
    {...base,id:'three',assert:['+','x',1]}, {...base,id:'four',kind:'unknown'});
  assert.equal(result.inconclusive,4);
  assert.throws(()=>run(base,base));
});
test('untrusted tool inputs never run',()=>{
  assert.equal(run({...base,kind:'cbmc'},{...base,id:'two',kind:'tlc'}).result.inconclusive,2);
});
test('reachable trap, unreachable trap, recovery cycle',()=>{
  const check={...base,kind:'state',start:'ready',goals:['done'],edges:[
    ['ready','go','wait'],['wait','retry','ready'],['wait','ok','done'],['lost','retry','lost']]};
  assert.equal(run(check).rows[0].status,'MODEL_HOLDS');
  check.edges.push(['wait','timeout','lost']);
  assert.deepEqual(run(check).repro[0].input.trace,[check.edges[0],check.edges[4]]);
});
test('no shell interpretation of names',()=>{
  const key='x) (exit)';
  const {repro}=run({...base,vars:{[key]:[1,1]},assert:['=',key,2]});
  assert.equal(repro[0].input[key],1);
});

test('a configuration without a TLC property is inconclusive',()=>{
  const old=process.env.TC_AI_TLC;
  process.env.TC_AI_TLC=process.execPath;
  try {
    const file=path.join(root,'empty.json');
    fs.writeFileSync(file,JSON.stringify({build:'test',checks:[{...base,kind:'tlc',source:'invalid',config:'INIT Init\nNEXT Next'}]}));
    const r=verify(root,root,file,'--trusted');
    assert.equal(r.inconclusive,1);
    assert.match(fs.readFileSync(path.join(r.dir,'verification.json'),'utf8'),/Specify an invariant/);
  } finally {
    if(old===undefined) delete process.env.TC_AI_TLC;
    else process.env.TC_AI_TLC=old;
  }
});
