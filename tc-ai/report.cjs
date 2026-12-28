'use strict';
const fs = require('node:fs');
const path = require('node:path');
const esc = s => String(s ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const csv = v => {
  const text = String(v ?? '');
  return '"' + (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" : '') + text.replace(/"/g,'""') + '"';
};
const link = url => /^https:\/\/[^\s]+$/i.test(url) ?
  '<a rel="noopener noreferrer" target="_blank" href="'+esc(url)+'">Open issue ↗</a>' : esc(url);

function render(dir,state,rows) {
  const header = ['Build','ID','Platform','Group','Section','Subject','Steps','Human PC','Human mobile','AI',
    'Hold','Expected','Observed','Evidence','Origin','Time','Issue status','Issue URL','Original link','Source hash'];
  const data = rows.map(r=>[state.build,r.id,r.target,r.group,r.section,r.subject,r.steps,r.pc,r.mobile,r.verdict,
    r.hold,r.expected,r.actual,r.proof,r.origin,r.at,r.issue?.status,r.issue?.url,r.link,state.digest]);
  fs.writeFileSync(path.join(dir,'results.csv'),'\uFEFF'+[header,...data].map(line=>line.map(csv).join(',')).join('\r\n')+'\r\n');
  fs.writeFileSync(path.join(dir,'issues.json'),JSON.stringify(state.issues,null,2)+'\n');
  const items = rows.map((r,i)=>{
    const proof = r.proof ? '<a download href="evidence/'+esc(r.proof)+'">Evidence ↓</a>' : '';
    const detail = [
      ['Source steps',esc(r.steps)],['Human · PC / Mobile',esc((r.pc||'—')+' / '+(r.mobile||'—'))],
      ['Scope',esc([r.platform,r.stage,r.note,r.hold].filter(Boolean).join(' · '))],
      ['Expected',esc(r.expected)],['Observed',esc(r.actual)],['Recorded',esc([r.at,r.origin].join(' ').trim())],
      ['Local issue',esc(r.issue?.status)+' '+link(r.issue?.url)],['Sheet link',link(r.link)],['Proof',proof]
    ].filter(x=>x[1].trim()).map(([title,value])=>'<dt>'+title+'</dt><dd>'+value+'</dd>').join('');
    const title = [r.group,r.section,r.subject].filter(Boolean).join(' / ');
    return '<article data-platform="'+r.target+'" data-status="'+esc(r.verdict)+'" data-diff="'+Boolean(r.diff)+'">'+
      '<button aria-controls="case'+i+'" aria-expanded="false"><b>'+esc(r.id)+'</b><span>'+r.target+'</span><strong>'+
      esc(title||r.steps)+'<small>'+esc(r.hold || (r.diff?'Human / AI mismatch':r.actual))+'</small></strong>'+
      '<em>'+esc(r.verdict)+'</em></button><dl hidden id="case'+i+'">'+detail+'</dl></article>';
  }).join('');
  const page = fs.readFileSync(path.join(__dirname,'board.html'),'utf8');
  const parts = {items,build:esc(state.build),name:esc(state.name||'Test cases'),hash:esc(state.digest),
    count:state.cases.length,issues:state.issues.length};
  fs.writeFileSync(path.join(dir,'index.html'),page.replace(/\{\{(\w+)\}\}/g,(_,k)=>parts[k]));
}
module.exports = {render};
