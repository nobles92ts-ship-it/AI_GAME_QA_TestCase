'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const clean = x => String(x ?? '').trim();
const platforms = ['PC', 'Android', 'iOS'];
const fields = {
  id:'TC ID', group:'대분류', section:'중분류', subject:'소분류', stage:'검증단계',
  steps:'재현 스탭', platform:'플랫폼', pc:'PC 결과', mobile:'모바일 결과', note:'비고'
};
const optional = { link:'링크', owner:'담당자' };
const key = x => clean(x).replace(/\s/g, '').replace('스텝','스탭').toLowerCase();

function parse(input) {
  const rows = input.rows ?? input.values;
  if (!Array.isArray(rows) || !rows.every(Array.isArray)) throw Error('Expected rows or values');
  const headers = input.headers ?? rows[0];
  if (!Array.isArray(headers)) throw Error('Missing header row');
  const keys = headers.map(key);
  const columns = {};
  for (const [name, label] of Object.entries({...fields, ...optional})) {
    const i = keys.indexOf(key(label));
    if (i < 0 && name in fields) throw Error('Missing column ' + label);
    if (i !== keys.lastIndexOf(key(label))) throw Error('Duplicate column ' + label);
    columns[name] = i;
  }
  const seen = new Set(), cases = [];
  for (const [i,row] of rows.entries()) {
    if ((!input.headers && !i) || !row.some(clean)) continue;
    const c = {};
    for (const [k,index] of Object.entries(columns)) {
      const v = row[index] ?? '';
      if (typeof v === 'object') throw Error('Expected plain cell values');
      c[k] = String(v);
    }
    const id = clean(c.id).replace(/^TC[-_ ]?(?=\d+$)/i,'').replace(/^0+(?=\d+$)/,'');
    if (!id || seen.has(id) || !clean(c.steps)) throw Error('Empty steps or invalid/duplicate ID ' + c.id);
    seen.add(id);
    c.row = i + (input.headers ? 2 : 1);
    cases.push(c);
  }
  if (!cases.length || (input.totalRows != null && Number(input.totalRows) !== rows.length - (input.headers ? 0 : 1)))
    throw Error('Empty or incomplete TC source');
  return { name: clean(input.sheetName ?? input.title ?? input.range),
    spreadsheetId: clean(input.spreadsheetId ?? input.sheetId), gid: clean(input.gid), cases };
}

function reason(c, target) {
  if (!platforms.includes(target)) throw Error('Expected PC, Android or iOS');
  if (key(c.group) === '기본기능') return '사람 확인';
  const status = key(c.note);
  if (/업무확인사항|기획확인필요|기획확인요청/.test(status)) return '업무 확인사항';
  if (/추후구현|미구현|구현예정|마일스톤제외|범위외|제외|보류|^n\/a/.test(status)) return '범위 보류';
  const result = key(target === 'PC' ? c.pc : c.mobile);
  if (/^(n\/?a|제외|보류|미대상)$/.test(result)) return 'N/A';
  const tokens = key(c.platform).split(/[/,·+|]/);
  const names = target === 'PC' ? ['pc'] : ['모바일','mobile',target.toLowerCase()];
  if (target === 'Android') names.push('aos');
  if (!tokens.some(t => names.includes(t))) return '플랫폼 제외';
  return '';
}

function inspect(file) {
  const bytes = fs.readFileSync(file);
  return { source: path.resolve(file), digest: hash(bytes), ...parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))) };
}

function archive(dir, file) {
  const p = path.resolve(file);
  if (!fs.lstatSync(p).isFile()) throw Error('Evidence must be a regular file');
  const ext = path.extname(p).toLowerCase();
  if (!/^\.(png|jpe?g|webp|mp4|webm|log|txt|json)$/.test(ext)) throw Error('Unsupported evidence type');
  const dest = path.join(dir, 'evidence');
  fs.mkdirSync(dest, {recursive:true});
  const temp = path.join(dest, 'copy-' + require('node:crypto').randomUUID());
  try {
    fs.copyFileSync(p, temp, fs.constants.COPYFILE_EXCL);
    const digest = proofHash(temp);
    const name = digest + ext;
    fs.renameSync(temp, path.join(dest,name));
    return name;
  } finally { fs.rmSync(temp, {force:true}); }
}

function proofHash(file) {
  const fd = fs.openSync(file,'r');
  const h = createHash('sha256'), chunk = Buffer.alloc(1024 * 1024);
  let size = 0;
  try {
    for (let n; (n = fs.readSync(fd,chunk)) > 0;) {
      h.update(chunk.subarray(0,n));
      size += n;
    }
  } finally { fs.closeSync(fd); }
  if (!size) throw Error('Empty evidence');
  return h.digest('hex');
}

function verified(dir,name) {
  if (!/^[a-f0-9]{64}\.(png|jpe?g|webp|mp4|webm|log|txt|json)$/.test(name)) return false;
  try { return proofHash(path.join(dir,'evidence',name)) === name.split('.')[0]; }
  catch { return false; }
}

function observation(dir, result) {
  const { verdict, actual, expected, evidence } = result || {};
  if (!['PASS','FAIL','REVIEW','BLOCKED'].includes(verdict) || !clean(actual)) throw Error('Invalid verdict or missing observation');
  if (['PASS','FAIL'].includes(verdict) && (!clean(expected) || !clean(evidence)))
    throw Error('PASS/FAIL require an expectation and evidence');
  return {verdict, actual: clean(actual), expected: clean(expected), proof: evidence ? archive(dir,evidence) : ''};
}

function compare(dir, state) {
  const latest = new Map(), proofs = new Map();
  for (const r of state.history) if (r.digest === state.digest && r.build === state.build)
    latest.set(JSON.stringify([r.id,r.target]),r);
  return state.cases.flatMap(c => platforms.map(target => {
    const hold = reason(c,target);
    const r = latest.get(JSON.stringify([c.id,target]));
    if (r?.proof && !proofs.has(r.proof)) proofs.set(r.proof,verified(dir,r.proof));
    const bad = r && (r.proof ? !proofs.get(r.proof) : ['PASS','FAIL'].includes(r.verdict));
    const verdict = hold ? 'HOLD' : bad ? 'REVIEW' : r?.verdict || 'NOT RUN';
    const diff = target === 'PC' && /^(PASS|FAIL)$/.test(clean(c.pc).toUpperCase()) &&
      ['PASS','FAIL'].includes(verdict) && clean(c.pc).toUpperCase() !== verdict;
    return {...c,target,verdict,hold,diff,actual:bad ? 'Evidence missing or changed' : r?.actual || '',
      expected:r?.expected || '',proof:bad ? '' : r?.proof || '',at:r?.at || '',origin:r?.origin || '',
      issue:state.issues.find(x=>x.run===r?.run)};
  }));
}
module.exports = { parse, reason, inspect, observation, compare, platforms };
