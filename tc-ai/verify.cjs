'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const demand = (ok,msg) => { if (!ok) throw Error(msg); };
const named = x => typeof x==='string' && x.trim().length>0;
const limit = 100000;
const hints = {
  'Unreal':['.uproject','.uplugin'], Unity:['projectversion.txt','unityengine.dll'],
  Godot:['project.godot'], 'C/C++':['.c','.cpp','.cc','.cxx','.hpp'],
  'C#':['.cs','.csproj'], Web:['.js','.ts','.tsx','.jsx','package.json'],
  GDScript:['.gd'], Java:['.java','pom.xml'], Go:['go.mod','.go'],
  Rust:['cargo.toml','.rs'], Python:['.py'], Lua:['.lua'], TLA:['.tla']
};
function locate(tool) {
  const override = process.env['TC_AI_'+tool.toUpperCase()];
  const exe = process.platform==='win32'?tool+'.exe':tool;
  const files = override?[override]:(process.env.PATH||'').split(path.delimiter)
    .filter(p=>path.isAbsolute(p)).map(p=>path.join(p,exe));
  return files.find(f=>{
    try { return path.isAbsolute(f) && fs.statSync(f).isFile() &&
      (fs.accessSync(f,fs.constants.X_OK),true); } catch { return false; }
  }) || null;
}
function inspect(root) {
  demand(fs.statSync(root).isDirectory(),'Expected game directory');
  const queue=[[root,0]], signals=new Set();
  let scanned=0, partial=false;
  for (const [dir,depth] of queue) {
    let entries;
    try { entries=fs.opendirSync(dir); } catch { partial=true; continue; }
    try {
      let item;
      while ((item=entries.readSync())) {
        if (scanned===12000) {partial=true; break;}
        scanned++;
        const n=item.name.toLowerCase();
        if (item.isSymbolicLink() || n.startsWith('.') ||
            /^(node_modules|_no_sync|binaries|intermediate|deriveddatacache|content|library|saved|target|build|vendor|dist|obj|bin)$/.test(n)) continue;
        if (item.isDirectory()) {
          if (depth<5) queue.push([path.join(dir,item.name),depth+1]);
          else partial=true;
        } else if (item.isFile()) {
          for (const [key,patterns] of Object.entries(hints))
            if (patterns.includes(n)||patterns.includes(path.extname(n))) signals.add(key);
        }
      }
    } finally { entries.closeSync(); }
    if (scanned===12000) {partial=true; break;}
  }
  const tools=Object.fromEntries(['z3','cbmc','tlc','java','kani','jbmc','dotnet'].map(t=>[t,locate(t)]));
  const jar=process.env.TC_AI_TLC_JAR;
  if(jar && path.isAbsolute(jar) && fs.existsSync(jar) && tools.java) tools.tlcJar=jar;
  const suggest=['integer','state'];
  for (const [signal,tool] of Object.entries({'C/C++':'cbmc',Unreal:'cbmc',TLA:'tlc',Java:'jbmc',Rust:'kani','C#':'Roslyn',Web:'fast-check'}))
    if (signals.has(signal)&&!suggest.includes(tool)) suggest.push(tool);
  return {signals:[...signals].sort(),partial,tools,suggest,scanned,os:process.platform};
}

// Compile a typed data expression into both SMT-LIB and an independent BigInt evaluator.
const ops = new Map([
  ['+', (a,b)=>a+b], ['-',(a,b)=>a-b], ['*',(a,b)=>a*b],
  ['=',(a,b)=>a===b], ['<',(a,b)=>a<b], ['<=',(a,b)=>a<=b],
  ['>',(a,b)=>a>b], ['>=',(a,b)=>a>=b], ['and',(a,b)=>a&&b], ['or',(a,b)=>a||b]
]);
function compile(e,names,depth=0) {
  demand(depth<32,'Expression too deep');
  if (Number.isSafeInteger(e)) return {type:'i',s:e<0?'(- '+(-e)+')':String(e),get:()=>BigInt(e)};
  if (typeof e==='string' && names.includes(e))
    return {type:'i',s:'v'+names.indexOf(e),get:x=>BigInt(x[e])};
  demand(Array.isArray(e)&&e.length===3&&ops.has(e[0]),'Invalid binary expression');
  const [op,l,r]=e, a=compile(l,names,depth+1), b=compile(r,names,depth+1);
  demand(a.type===b.type && a.type===(['and','or'].includes(op)?'b':'i'),'Operand type mismatch');
  return {type:['+','-','*'].includes(op)?'i':'b',s:'('+op+' '+a.s+' '+b.s+')',
    get:x=>ops.get(op)(a.get(x),b.get(x))};
}
function execute(exe,args,cwd,input) {
  const r=spawnSync(exe,args,{input,cwd,encoding:'utf8',timeout:20000,windowsHide:true,maxBuffer:2000000});
  if (r.error) throw r.error;
  return r;
}
function integer(c,tools,dir) {
  demand(c.vars && typeof c.vars==='object' && !Array.isArray(c.vars) && [undefined,'auto','finite'].includes(c.engine),'Invalid variables or engine');
  const names=Object.keys(c.vars), ranges=Object.values(c.vars);
  demand(names.length>0&&names.length<=16&&names.every(named)&&ranges.every(r=>
    Array.isArray(r)&&r.length===2&&r.every(Number.isSafeInteger)&&r[0]<=r[1]),'Expected integer ranges');
  demand(JSON.stringify(c.assert??null).length<=2048,'Assertion too large');
  const expr=compile(c.assert,names);
  demand(expr.type==='b','Expected boolean assertion');
  const size=ranges.reduce((p,[a,b])=>p*(BigInt(b)-BigInt(a)+1n),1n);
  let fallback;
  if (tools.z3 && c.engine!=='finite') {
    const lit=n=>n<0?'(- '+(-n)+')':String(n);
    const smt=ranges.map(([lo,hi],i)=>'(declare-const v'+i+' Int)\n(assert (<= '+lit(lo)+' v'+i+' '+lit(hi)+'))').join('\n')+
      '\n(assert (not '+expr.s+'))\n(check-sat)\n';
    const run=suffix=>{
      const r=execute(tools.z3,['-in','-T:12'],dir,smt+suffix);
      demand(r.status===0&&!r.stderr.trim(),'Z3 execution failed');
      return r.stdout.trim();
    };
    try {
      const result=run('');
      if (result==='unsat') return {engine:'z3',status:'MODEL_HOLDS',domain:String(size)};
      demand(result==='sat','Z3 inconclusive');
      const out=run('(get-value ('+names.map((_,i)=>'v'+i).join(' ')+'))\n');
      const pairs=[...out.matchAll(/\(v(\d+)\s+(\(-\s+\d+\)|\d+)\)/g)];
      const input=Object.fromEntries(pairs.map(([,i,v])=>[names[i],Number(v.replace(/[()\s]/g,''))]));
      demand(names.every((n,i)=>Object.hasOwn(input,n)&&Number.isSafeInteger(input[n])&&
        ranges[i][0]<=input[n]&&input[n]<=ranges[i][1])&&!expr.get(input),'Unverified witness');
      return {engine:'z3',status:'CANDIDATE',input};
    } catch(e) { fallback=e.message; }
  }
  if (size>BigInt(limit)) return {status:'INCONCLUSIVE',reason:fallback||'Install Z3 or narrow ranges',domain:String(size)};
  const input=Object.create(null);
  let checked=0;
  function visit(i) {
    if (i===names.length) {checked++; return !expr.get(input);}
    for(let v=ranges[i][0];v<=ranges[i][1];v++) {
      input[names[i]]=v;
      if(visit(i+1)) return true;
    }
    return false;
  }
  const hit=visit(0);
  return {engine:'finite',status:hit?'CANDIDATE':'MODEL_HOLDS',checked,fallback,input:hit?input:undefined};
}

function state(c) {
  demand(named(c.start)&&Array.isArray(c.edges)&&c.edges.every(e=>Array.isArray(e)&&e.length===3&&e.every(named)),
    'Expected start and [from,event,to] edges');
  const graph=new Map(), reverse=new Map();
  function add(map,k,v) {
    if(!map.has(k)) map.set(k,[]);
    map.get(k).push(v);
  }
  for(const [from,event,to] of c.edges) {
    add(graph,from,[event,to]);
    add(reverse,to,from);
  }
  const prev=new Map([[c.start,null]]);
  for(const from of prev.keys()) {
    for(const [event,to] of graph.get(from)||[]) if(!prev.has(to)) prev.set(to,[from,event,to]);
  }
  demand(Array.isArray(c.goals)&&c.goals.length&&c.goals.every(named),'Missing recovery goals');
  const recover=new Set(c.goals);
  for(const to of recover) for(const from of reverse.get(to)||[]) recover.add(from);
  for(const node of prev.keys()) if(!recover.has(node)) {
    const trace=[];
    for(let edge=prev.get(node);edge;edge=prev.get(edge[0])) trace.push(edge);
    return {engine:'graph',status:'CANDIDATE',input:{node,trace:trace.reverse()}};
  }
  return {engine:'graph',status:'MODEL_HOLDS',reachable:prev.size};
}

function external(c,tools,dir,trusted) {
  const jar=c.kind==='tlc' && tools.tlcJar;
  const exe=jar?tools.java:tools[c.kind];
  if(!trusted || !exe) return {status:'INCONCLUSIVE',reason:!trusted?'Needs reviewed --trusted inputs':'Missing '+c.kind};
  // Only self-contained reviewed harnesses. No tool flags, paths or commands from a model.
  const cpp=c.kind==='cbmc';
  demand(named(c.source),'Missing source');
  const file=cpp?'check.cpp':'Check.tla';
  fs.writeFileSync(path.join(dir,file),c.source,{flag:'wx'});
  if(!cpp) {
    demand(named(c.config)&&/^\s*(?:INVARIANTS?|PROPERT(?:Y|IES))\s+[a-zA-Z_]/m.test(
      c.config.replace(/\(\*[\s\S]*?\*\)/g,'').replace(/\\\*[^\n]*/g,'')),
      'Specify an invariant or temporal property');
    fs.writeFileSync(path.join(dir,'Check.cfg'),c.config,{flag:'wx'});
  }
  const args=cpp?[file,'--unwind','16','--unwinding-assertions','--trace','--json-ui']:
    ['-workers','1','-config','Check.cfg',file];
  if(jar) args.unshift('-XX:+UseParallelGC','-cp',jar,'tlc2.TLC');
  const r=execute(exe,args,dir);
  const raw=r.stdout+'\n'+r.stderr;
  fs.writeFileSync(path.join(dir,'tool.log'),raw,{flag:'wx'});
  const info={engine:c.kind,args,exit:r.status,logSha256:sha(raw)};
  if(cpp) {
    const items=JSON.parse(r.stdout);
    const checks=items.flatMap(x=>x.result||[]);
    const bad=checks.filter(x=>x.status==='FAILURE'&&x.trace?.length&&!/unwind/i.test(x.property+' '+x.description));
    if(r.status===10&&bad.length) return {...info,status:'CANDIDATE',input:{properties:bad.map(x=>x.property),trace:'tool.log'}};
    if(r.status===0&&checks.some(x=>x.sourceLocation?.propertyClass==='assertion')&&checks.every(x=>x.status==='SUCCESS')&&items.some(x=>x.cProverStatus==='success'))
      return {...info,status:'MODEL_HOLDS',checked:checks.length};
  } else {
    if(r.status!==0&&/Error: (Invariant .* is violated|Deadlock reached|Temporal properties were violated)/i.test(raw)&&/State 1:/.test(raw))
      return {...info,status:'CANDIDATE',input:{trace:'tool.log'}};
    if(r.status===0&&/Model checking completed\. No error has been found/.test(raw)&&!/^Error:/m.test(raw))
      return {...info,status:'MODEL_HOLDS'};
  }
  return {...info,status:'INCONCLUSIVE',reason:'Review tool.log'};
}
function verify(folder,root,model,flag,...extra) {
  return verifyWith(null,folder,root,model,flag,...extra);
}
function verifyWith(link,folder,root,model,flag,...extra) {
  demand(named(folder)&&named(root)&&(!flag||flag==='--trusted')&&!extra.length,'verify DIR GAME [MODEL.json [--trusted]]');
  const env=inspect(path.resolve(root));
  const dir=path.resolve(folder,'verification',randomUUID());
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const results=[], candidates=[];
  const report={schema:1,at:new Date().toISOString(),env,results,liveRuns:0};
  if(model) {
    demand(fs.statSync(model).size<=1048576,'Model exceeds 1 MiB');
    const bytes=fs.readFileSync(model);
    const spec=JSON.parse(bytes.toString().replace(/^\uFEFF/,''));
    demand(named(spec.build)&&Array.isArray(spec.checks)&&spec.checks.length&&spec.checks.length<=64,'Expected build and 1..64 checks');
    report.build=spec.build;
    report.digest=sha(bytes);
    fs.writeFileSync(path.join(dir,'model.json'),bytes,{flag:'wx'});
    const seen=new Set();
    for(const [index,c] of spec.checks.entries()) {
      demand(named(c?.id)&&!seen.has(c.id)&&named(c.basis)&&named(c.expected)&&
        (c.tc===undefined||named(c.tc)),'Missing or duplicate check identity, basis or expectation');
      seen.add(c.id);
      const sub=path.join(dir,String(index));
      fs.mkdirSync(sub);
      let result;
      try {
        if(index>0 && Date.now()-Date.parse(report.at)>60000) throw Error('Run time budget reached');
        if(c.kind==='integer') result=integer(c,env.tools,sub);
        else if(c.kind==='state') result=state(c);
        else if(['cbmc','tlc'].includes(c.kind)) result=external(c,env.tools,sub,flag);
        else throw Error('Unsupported check kind');
      } catch(e) { result={status:'INCONCLUSIVE',reason:e.message}; }
      const row={id:c.id,tc:c.tc,basis:c.basis,expected:c.expected,kind:c.kind,index,...result};
      results.push(row);
      if(row.status==='CANDIDATE') candidates.push({...row,review:link && c.tc ? link(c.tc,spec.build) : 'UNMAPPED',build:spec.build,modelSha256:report.digest,live:'NOT_RUN'});
    }
  }
  for(const [file,data] of [['verification.json',report],['repro.json',candidates]])
    fs.writeFileSync(path.join(dir,file),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  return {dir,env,checks:results.length,candidates:candidates.length,
    inconclusive:results.filter(r=>r.status==='INCONCLUSIVE').length,liveRuns:0};
}
module.exports={verify,verifyWith};
