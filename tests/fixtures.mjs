import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {teamFor} from '../server/store.mjs'

// Seed fresh, isolated test stores only. Reopen the original Store directly
// for restart tests, so lost records are never replaced by new examples.
export function seedTestProjects(db){
  const relative=path.relative(fs.realpathSync.native(os.tmpdir()),db.dir)
  assert.ok(relative&&!path.isAbsolute(relative)&&relative.split(path.sep)[0]!=='..','测试数据必须位于独立临时目录')
  assert.equal(db.teams.length,0,'首次打开数据库应为空')
  for(const name of ['示例项目 A','示例项目 B']){
    db.add('teams',teamFor(db.dir,name,'custom','',db.teams,null,true))
  }
  return db
}
