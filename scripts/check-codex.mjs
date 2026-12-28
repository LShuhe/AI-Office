// Explicit opt-in. Never part of npm test. No existing project, no API keys.
import { Store } from '../server/store.mjs'
import { seedTestProjects } from '../tests/fixtures.mjs'
import { Engine } from '../server/engine.mjs'
import { generate } from '../server/providers.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const db = seedTestProjects(new Store(mkdtempSync(join(tmpdir(),'ai-office-sample-'))))
const t = db.teams[0]
t.members = t.members.slice(0,3)
for (const m of t.members) m.provider='codex'
db.save('teams',t)
db.settings.timeout=120
let turns=0, maxRunning=0, underway=0
const engine = new Engine(db,()=>{},async opts=>{
  assert.equal(opts.provider,'codex')
  assert.equal(opts.cwd,t.root)
  assert(!opts.apiKey && !opts.baseUrl && ++turns<=4)
  maxRunning=Math.max(maxRunning,++underway)
  try {return await generate(opts)} finally {underway--}
})
try {
  const job=db.lookup('jobs',engine.newJob(t,{prompt:'任务清单样例的验收讨论。必须同时分给 Luna 和 Max 两人。Luna 给一条搜索验收条件，Max 给一条筛选验收条件，各限一句话。禁止工具和文件操作，仅给建议，项目负责人最终只汇总这两条。'}))
  while (['queued','running'].includes(job.status)) await delay(150)
  console.log(JSON.stringify({status:job.status,error:job.error,steps:job.steps.map(s=>[s.name,s.kind,s.status,s.output.slice(0,220)]),calls:turns,apiCalls:job.apiCalls,maxRunning,usage:[job.input,job.output],drafts:db.drafts.length},null,2))
  assert.equal(job.status,'done')
  assert.equal(job.apiCalls,0)
  assert.equal(job.steps.filter(s=>s.kind==='work'&&s.status==='done').length,2)
  assert.equal(maxRunning,2)
  assert.equal(db.drafts.length,0)
} finally {engine.close();db.close()}
