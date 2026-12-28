import {check,clean} from './store.mjs'

// The caller has resolved the active project. Check ownership again for every
// record addressed by ID, including the main conversation (empty thread ID).
export function historyAction(office,team,b){
  const {db,terminals,engine}=office
  if(b.action==='job.rename'||b.action==='job.remove'){
    const job=db.lookup('jobs',b.job)
    check(job.team===team.id,'任务不属于当前项目。')
    if(b.action==='job.rename'){
      const title=clean(b.title,120)
      check(!/[\r\n]/.test(title),'任务标题请使用单行文字。')
      // Changing a display name must never change the prompt sent to a model.
      db.save('jobs',{...job,title})
      job.title=title
      return {id:job.id}
    }
    check(b.confirm===true,'请先确认删除任务。')
    check(['done','cancelled'].includes(job.status)&&![...engine.live.values()].some(x=>x.job===job.id),
      '请等待任务完成或取消后再删除。')
    const related=r=>r.team===team.id&&r.job===job.id
    const replaying=office.replay&&(!office.replayJob||office.replayJob===job.id)
    check(!terminals.history.some(r=>related(r)&&r.status==='running')&&!replaying,
      '请等待关联终端和交付复测结束后再删除。')
    db.removeJobs(team,[job])
    terminals.history=terminals.history.filter(r=>!related(r))
    return {removed:1}
  }
  check(b.action==='chat.remove'||b.action==='chat.clear','未知记录操作。')
  check(b.confirm===true,'请先确认删除会话记录。')
  // A departed member no longer has a desk, but the project's own history
  // must remain addressable. Never accept a thread from another project.
  check(typeof b.thread==='string','请选择当前项目内的会话。')
  const thread=db.chats.filter(c=>c.team===team.id&&c.thread===b.thread)
  check(thread.length,'当前项目中没有这段会话。')
  check(!thread.some(c=>c.pending),'请等待本次回复结束再删除。')
  const clear=b.action==='chat.clear'
  if(clear)check(thread.length&&thread.at(-1).id===b.last,'会话记录已经变化，请重新确认。')
  const targets=clear?thread:thread.filter(c=>c.id===b.id)
  check(targets.length,'当前会话中没有这条记录。')
  db.removeChats(targets)
  return {removed:targets.length}
}
