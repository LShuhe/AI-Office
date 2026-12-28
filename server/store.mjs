import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const uid = () => randomUUID();
export const stamp = () => Date.now();
export function check(test, message) { if (!test) throw new Error(message); }
export function clean(s, max = 5000, required = true) {
  const v = typeof s === 'string' ? s.trim() : '';
  check(!required || v.length, '请填写必填内容。');
  check(v.length <= max && !v.includes('\0'), '内容无效或超过 ' + max + ' 个字符。');
  return v;
}
export const colors = ['#e7b76b','#baa9df','#91b7df','#96c6ad','#f1a186','#8cc9d0','#beae92','#deb3cc'];
export const engines = ['local','codex','claude','deepseek','compatible'];
const templates = {
  custom: ['项目负责人','研究员','执行专员','评审员'],
  software: ['技术负责人','产品经理','开发工程师','测试工程师'],
  research: ['研究负责人','资料研究员','数据分析师','事实核查员'],
  writing: ['主编','研究员','撰稿人','审校员'],
  design: ['设计负责人','用户研究员','产品设计师','设计评审员']
};

export function chooseRoot(value, dir, teams) {
  check(path.isAbsolute(value) && !value.startsWith('\\\\'), '请使用本机项目文件夹的绝对路径。');
  check(fs.existsSync(value) && fs.statSync(value).isDirectory(), '找不到这个项目文件夹。');
  const root = fs.realpathSync(value);
  const norm = x => process.platform === 'win32' ? x.toLowerCase() : x;
  function inside(a,b) {
    const rel = path.relative(norm(a),norm(b));
    return !rel || (rel !== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel));
  }
  check(root !== path.parse(root).root && !inside(root, os.homedir()),'请选具体的项目，不能使用主目录或整个磁盘。');
  check(!inside(dir,root) && !inside(root,dir) && !root.split(path.sep).some(x=>x.startsWith('.')), '请使用独立的项目文件夹，不能选择软件数据或隐藏目录。');
  check(!teams.some(t=> inside(t.root, root) || inside(root,t.root)), '此目录与已有项目重叠，请检查现有项目和归档，或另选独立目录。');
  return root;
}
export function teamFor(dir, name, kind, folder, teams, source, seed = false) {
  const id = uid();
  const type = Object.hasOwn(templates,kind) ? kind : 'custom';
  const root = folder ? chooseRoot(folder,dir,teams) : path.join(dir,'projects',id);
  if (!folder) {
    fs.mkdirSync(root,{recursive:true});
    fs.writeFileSync(path.join(root,'README.md'), '# '+name+'\n\n'+(seed
      ?'为小团队设计一份可搜索的任务清单。读完需求后，可以先做一次本地巡检，再讨论方案。'
      :'在「项目文件」中查看资料和审阅草稿。')+'\n');
    if(seed)fs.writeFileSync(path.join(root,'requirements.md'),'用户可以添加任务、修改标题、按状态筛选、搜索、标为完成和删除。删除前需确认。\n');
  }
  const members = source ? source.members.map(m=>({...m,id:uid()})) :
    ['Alex','Luna','Max','Nova'].map((n,i)=>({id:uid(),name:n,role:templates[type][i],color:colors[i],provider:'local',model:'',instructions:'',review:i===3}));
  return {id, name,kind:type,root,managed:!folder,members,memory:'',created:stamp(),archived:false,example:seed};
}

// Match only the built-in templates shipped before the project picker.
// Fingerprints cover the template key, project name, roles and both files, in order.
const legacyTemplates = new Set([
  '1146db4c77dd458f72b20af06c4ae86c38f692085aac171e700c604de5e4740f',
  'c72c0ebeac670107bc82e196d85bfbfdc0403769e1433d31af3295943473106e'
])
export function archiveLegacyExamples(db,templates=legacyTemplates){
  for(const project of db.teams)if(isLegacyExample(db,project,templates)){
    db.save('teams',Object.assign(project,{archived:true,example:true,legacyExample:true}))
  }
}
export function isLegacyExample(db,t,templates=legacyTemplates){
  if(t.example!==undefined||!t.managed||t.archived||t.description||t.memory||t.notes?.length||t.autoMemory===false||
    t.root!==path.join(db.dir,'projects',t.id))return false
  if(t.members.length!==4||t.members.some((m,i)=>
    m.name!==['Alex','Luna','Max','Nova'][i]||m.provider!=='local'||m.instructions||m.model||
    m.color!==colors[i]||m.review!==(i===3)))return false
  if(db.chats.some(c=>c.team===t.id)||db.jobs.some(j=>j.team===t.id&&(!j.inspection||j.status!=='done'))||
    db.drafts.some(d=>d.team===t.id&&d.status==='approved'))return false
  try{
    if(fs.realpathSync(t.root)!==t.root||fs.readdirSync(t.root).sort().join('|')!=='README.md|requirements.md')return false
    const fields=[t.kind,t.name,t.members.map(m=>m.role)]
    for(const file of ['README.md','requirements.md']){
      const target=path.join(t.root,file)
      const stat=fs.lstatSync(target)
      if(!stat.isFile()||stat.size>4096)return false
      fields.push(fs.readFileSync(target,'utf8'))
    }
    return templates.has(createHash('sha256').update(JSON.stringify(fields)).digest('hex'))
  }catch{return false}
}

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir,{recursive:true});
    this.dir=fs.realpathSync(dir);
    this.db = new DatabaseSync(path.join(dir,'office.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS items (kind TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id))');
    this.write = this.db.prepare('INSERT INTO items(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body');
    this.get = this.db.prepare('SELECT body FROM items WHERE kind=? AND id=?');
    this.remove = this.db.prepare('DELETE FROM items WHERE kind=? AND id=?');
    const read = k=>this.db.prepare('SELECT body FROM items WHERE kind=? ORDER BY rowid').all(k).map(row=>JSON.parse(row.body));
    this.teams=read('teams');
    this.jobs=read('jobs');
    this.chats=read('chats');
    this.drafts=read('drafts');
    this.settings = read('settings')[0] ?? {id:'main',concurrency:3,timeout:240,baseUrl:'http://127.0.0.1:11434/v1',compatibleModel:'',apiLimit:24};
    archiveLegacyExamples(this)
    for (const j of this.jobs) if (['running','queued'].includes(j.status)) {
      if(j.steps.length&&j.steps.every(x=>x.status==='done')){
        j.status='done';j.error='';j.result=j.steps.at(-1).output;
        this.save('jobs',j);continue;
      }
      j.status='paused';j.error='服务重启后已暂停。检查已完成的步骤，再继续未完成部分。';
      for (const s of j.steps) if (s.status==='running') {
        s.status='queued'
        for(const r of s.runs||[])if(r.status==='running'){
          r.status='cancelled';r.output='工作台退出，本次执行已中断。'
        }
      }
      this.save('jobs',j);
    }
    for(const c of this.chats) if(c.pending) { c.pending=false; c.waiting=false; c.error='会话中断，请重新发送。';this.save('chats',c); }
  }
  save(kind,obj){this.write.run(kind,obj.id,JSON.stringify(obj));return obj;}
  add(kind,obj){this.save(kind,obj);this[kind].push(obj);return obj;}
  lookup(kind,id){const obj=this[kind].find(x=>x.id===id);check(obj,'没有找到对应记录。');return obj;}
  scratch(id) {const row=this.get.get('scratch',id);return row?JSON.parse(row.body):{id,files:[],tests:[]};}
  discard(id) {this.remove.run('scratch',id);}
  removeChats(chats){
    const ids=new Set(chats.map(c=>c.id))
    this.transaction(()=>{for(const id of ids)this.remove.run('chats',id)})
    this.chats=this.chats.filter(c=>!ids.has(c.id))
  }
  removeJobs(team,jobs,project=false){
    check(jobs.every(j=>j.team===team.id),'任务不属于此项目。')
    const ids=new Set(jobs.map(j=>j.id))
    const drafts=this.drafts.filter(d=>d.team===team.id&&(project||ids.has(d.job)))
    const chats=project?this.chats.filter(c=>c.team===team.id):[]
    const notes=team.notes?.filter(n=>!n.auto||!ids.has(n.source?.job)).map(n=>{
      if(!ids.has(n.source?.job))return n
      const {source,...manual}=n
      return manual
    })
    this.transaction(()=>{
      for(const d of drafts){
        this.remove.run('contents',d.id)
        this.remove.run('drafts',d.id)
      }
      for(const j of jobs){
        for(const s of j.steps)this.discard(s.id)
        this.remove.run('jobs',j.id)
      }
      for(const c of chats)this.remove.run('chats',c.id)
      if(project)this.remove.run('teams',team.id)
      else if(notes)this.save('teams',{...team,notes})
    })
    // Reflect changes in live state only after the SQLite commit succeeds.
    this.drafts=this.drafts.filter(d=>d.team!==team.id||!project&&!ids.has(d.job))
    this.jobs=this.jobs.filter(j=>!ids.has(j.id))
    if(project){
      this.chats=this.chats.filter(c=>c.team!==team.id)
      this.teams=this.teams.filter(t=>t.id!==team.id)
    }else if(notes)team.notes=notes
  }
  removeProject(team){
    this.removeJobs(team,this.jobs.filter(j=>j.team===team.id),true)
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const value=fn();this.db.exec('COMMIT');return value;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  content(id) {const row=this.get.get('contents',id);check(row,'没有找到对应的草稿。');return JSON.parse(row.body);}
  close(){this.db.close();}
}
