import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../server/engine.mjs';
import { Store } from '../server/store.mjs';
import { seedTestProjects } from './fixtures.mjs';

function office(t, { local = false } = {}) {
  const base = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, 'ai-office-engine-'));
  const calls = [];
  const wait = check => t.waitFor(check, { interval: 5, timeout: 6000 });
  let db, engine;

  // Each call waits for the test to reply, so races can be exercised without sleeps.
  function generate(request) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const reply = body => resolve({
      text: typeof body === 'string' ? body : JSON.stringify(body),
      usage: { input: 11, output: 3 }
    });
    calls.push({ ...request, reply, fail: reject });
    // A late provider result after cancellation must not change the job or create a draft.
    request.signal.addEventListener('abort', () => reply({
      summary: '过期结果', edits: [{ path: 'late.md', content: '不应出现' }]
    }), { once: true });
    return promise;
  }
  function open() {
    db = new Store(dir);
    engine = new Engine(db, () => {}, generate);
  }
  async function close() {
    engine.close();
    await wait(() => assert.equal(engine.live.size, 0));
    db.close();
  }
  open();
  seedTestProjects(db);
  t.after(async () => {
    await close();
    assert.equal(path.dirname(path.resolve(dir)), base);
    assert.match(path.basename(dir), /^ai-office-engine-[a-z0-9]+$/i);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  if (!local) {
    for (const team of db.teams) {
      for (const m of team.members) Object.assign(m, { provider: 'compatible', model: m.name });
      db.save('teams', team);
    }
  }

  return {
    calls, wait,
    get db() { return db; },
    get engine() { return engine; },
    start: (team, prompt, member) => db.lookup('jobs', engine.newJob(team, { prompt, member })),
    chat: (team, prompt, member) => db.lookup('chats', engine.chat(team, { prompt, member })),
    take: (model, team) => wait(() => {
      const call = calls.find(c => !c.taken && c.model === model && (!team || c.cwd === team.root));
      assert.ok(call, '等待 ' + model + ' 的请求，现有调用 ' + calls.map(c => c.model).join(', '));
      call.taken = true;
      return call;
    }),
    settled: (job, state = 'done') => wait(() => {
      assert.equal(job.status, state, job.error || job.status);
      assert.ok(![...engine.live.values()].some(x => x.job === job.id));
    }),
    async restart() { await close(); open(); }
  };
}

const plan = { summary: '分工', plan: [{ member: 'Luna', task: '设计界面' }, { member: 'Max', task: '实现逻辑' }] };
const draft = (summary, content) => ({ summary, edits: [{ path: 'design.md', content }] });

test('拆工并行，定向调整会中断该成员的旧请求，保留同事的工作', async t => {
  const h = office(t);
  const [team] = h.db.teams;
  const job = h.start(team, '做一份任务清单');
  (await h.take('Alex')).reply({ ...plan, plan: [
    ...plan.plan, { member: team.members[1].id, task: '重复' }, { member: 'Nova', task: '错误分工' }
  ] });
  const first = await h.take('Luna');
  const peer = await h.take('Max');
  const work = job.steps.filter(s => s.kind === 'work');
  assert.deepEqual(work.map(s => s.status), ['running', 'running']);
  assert.equal(h.engine.live.size, 2);
  first.onDelta('初稿');
  assert.equal(work[0].preview, '初稿');
  h.engine.control(job, 'revise', '改为键盘操作', work[0].id);
  assert.ok(first.signal.aborted);
  assert.equal(peer.signal.aborted, false);
  const revised = await h.take('Luna');
  assert.match(revised.prompt, /改为键盘操作/);
  assert.equal(work[0].preview, '');
  revised.reply(draft('键盘界面', '方向键移动'));
  await h.wait(() => assert.equal(work[0].status, 'done'));
  assert.equal(h.calls.length, 4, '还有同事在工作时不能开始评审');
  peer.reply({ summary: '逻辑完成' });
  const review = await h.take('Nova');
  assert.match(review.prompt, /方向键移动/);
  assert.match(review.prompt, /逻辑完成/);
  assert.doesNotMatch(review.prompt, /过期结果/);
  review.reply({ summary: '验收通过' });
  const summary = await h.take('Alex');
  assert.match(summary.prompt, /验收通过/);
  summary.reply('完成，等待文件确认');
  await h.settled(job);
  assert.equal(job.result, '完成，等待文件确认');
  assert.equal(job.revision, 1);
  assert.equal(h.calls.filter(c => c.model === 'Max').length, 1);
  assert.deepEqual(h.db.drafts.map(d => d.path), ['design.md']);
  assert.equal(fs.existsSync(path.join(team.root, 'design.md')), false);
});

test('评审退回只返工一次，旧草稿作废，重复异议留给用户', async t => {
  const h = office(t);
  const [team] = h.db.teams;
  const job = h.start(team, '设计交互');
  (await h.take('Alex')).reply(plan);
  (await h.take('Luna')).reply(draft('初步方案', '旧文件内容'));
  (await h.take('Max')).reply({ summary: '同事交付物' });
  const report = { summary: '不通过', revise: { name: 'Luna', reason: '补上暂停' } };
  (await h.take('Nova')).reply(report);
  const retry = await h.take('Luna');
  assert.match(retry.prompt, /补上暂停/);
  assert.match(retry.prompt, /初步方案/);
  assert.equal(h.db.drafts[0].status, 'obsolete');
  retry.reply(draft('修改方案', '新增暂停键'));
  const check = await h.take('Nova');
  assert.match(check.prompt, /新增暂停键/);
  assert.doesNotMatch(check.prompt, /旧文件内容/);
  check.reply(report);
  const summary = await h.take('Alex');
  assert.match(summary.prompt, /同事交付物/);
  summary.reply('需人工检查');
  await h.settled(job);
  assert.ok(job.warning);
  assert.deepEqual(h.db.drafts.map(d => d.status), ['obsolete', 'pending']);
  assert.equal(h.calls.filter(c => c.model === 'Max').length, 1);
  await h.restart();
  assert.deepEqual(h.db.drafts.map(d => d.status), ['obsolete', 'pending']);
  assert.equal(h.db.content(h.db.drafts[1].id).content, '新增暂停键');
});

test('同名成员分属不同团队，工作目录、历史、团队聊天和私聊各自独立', async t => {
  const h = office(t);
  const [projectA, projectB] = h.db.teams;
  const designer = projectA.members[1].id;
  projectA.memory = '产品资料甲';
  projectB.memory = '研究资料乙';
  assert.throws(() => h.start(projectB, '跨团队点名', designer));
  assert.throws(() => h.chat(projectB, '跨团队聊天', designer));
  const a = h.start(projectA, '产品任务甲', designer);
  const b = h.start(projectB, '研究任务乙', projectB.members[1].id);
  const g = await h.take('Luna', projectA);
  const p = await h.take('Luna', projectB);
  assert.match(g.system, /产品资料甲/);
  assert.match(p.system, /研究资料乙/);
  assert.doesNotMatch(g.system + g.prompt, /研究资料乙|研究任务乙/);
  g.reply({ summary: '甲的结论' });
  p.reply({ summary: '乙的结论' });
  await Promise.all([h.settled(a), h.settled(b)]);
  const first = h.chat(projectA, '秘密讨论甲', designer);
  assert.throws(() => h.chat(projectA, '重复提交', designer), /回复/);
  const chat = await h.take('Luna', projectA);
  assert.match(chat.prompt, /甲的结论/);
  assert.doesNotMatch(chat.prompt, /乙的结论/);
  chat.reply('私聊答案');
  await h.wait(() => assert.equal(first.pending, false));
  const second = h.chat(projectA, '接上文', designer);
  const main = h.chat(projectA, '公开问题');
  const other = h.chat(projectB, '研究问题', projectB.members[1].id);
  const same = await h.take('Luna', projectA);
  assert.match(same.prompt, /秘密讨论甲/);
  assert.match(same.prompt, /私聊答案/);
  same.reply('继续');
  for (const call of [await h.take('Alex', projectA), await h.take('Luna', projectB)]) {
    assert.doesNotMatch(call.prompt, /秘密讨论甲|私聊答案/);
    call.reply('答复');
  }
  await h.wait(() => assert.ok([second, main, other].every(c => !c.pending)));
  assert.equal(h.db.jobs.length, 2);
  const next = h.start(projectA, '新任务', designer);
  const work = await h.take('Luna', projectA);
  assert.match(work.prompt, /甲的结论/);
  assert.doesNotMatch(work.prompt, /乙的结论|私聊答案/);
  work.reply({ summary: '已完成' });
  await h.settled(next);
});

test('暂停、继续及服务重启只恢复未完成步骤，不重放中断的私聊', async t => {
  const h = office(t);
  const [team] = h.db.teams;
  const job = h.start(team, '恢复任务');
  (await h.take('Alex')).reply(plan);
  (await h.take('Luna')).reply(draft('设计就绪', '持久化草稿'));
  const peer = await h.take('Max');
  await h.wait(() => assert.equal(h.db.drafts.length, 1));
  h.engine.control(job, 'pause');
  await h.settled(job, 'paused');
  assert.ok(peer.signal.aborted);
  h.engine.control(job, 'resume');
  const resumed = await h.take('Max');
  const chat = h.chat(team, '还在吗', team.members[1].id);
  await h.take('Luna');
  await h.restart();
  assert.ok(resumed.signal.aborted);
  const restored = h.db.lookup('jobs', job.id);
  assert.equal(restored.status, 'paused');
  assert.equal(h.engine.live.size, 0);
  const interrupted = h.db.lookup('chats', chat.id);
  assert.equal(interrupted.pending, false);
  assert.ok(interrupted.error);
  assert.equal(h.db.content(h.db.drafts[0].id).content, '持久化草稿');
  h.engine.control(restored, 'resume');
  (await h.take('Max')).reply({ summary: '完成剩余工作' });
  (await h.take('Nova')).reply({ summary: '通过' });
  (await h.take('Alex')).reply('全部完成');
  await h.settled(restored);
  assert.equal(h.db.drafts.length, 1);
  assert.equal(h.calls.filter(c => c.model === 'Luna').length, 2, '一次工作，一次私聊');
});

test('工具轮次计入用量，达上限停止，增加额度后手动继续，坏草稿整批拒绝', async t => {
  const h = office(t);
  const [team] = h.db.teams;
  h.db.settings.apiLimit = 2;
  fs.writeFileSync(path.join(team.root, 'requirements.md'), '暂停时停止计时。');
  const job = h.start(team, '按需求写方案', team.members[2].id);
  (await h.take('Max')).reply({ tool: 'list', path: '.' });
  const read = await h.take('Max');
  assert.match(read.prompt, /requirements\.md/);
  read.reply({ tool: 'read', path: 'requirements.md' });
  await h.settled(job, 'error');
  assert.match(job.error, /上限/);
  assert.deepEqual([h.calls.length, job.apiCalls, job.calls, job.input, job.output], [2, 2, 2, 22, 6]);
  h.db.settings.apiLimit = 5;
  h.engine.control(job, 'resume');
  (await h.take('Max')).reply({ tool: 'read', path: 'requirements.md' });
  const write = await h.take('Max');
  assert.match(write.prompt, /暂停时停止计时/);
  write.reply({ summary: '错误提交', edits: [
    { path: 'valid.md', content: '有效内容' }, { path: '../outside.md', content: '越界' }
  ] });
  await h.settled(job, 'error');
  assert.equal(h.db.drafts.length, 0);
  h.engine.control(job, 'resume');
  (await h.take('Max')).reply(draft('修正后交付', '完整方案'));
  await h.settled(job);
  assert.deepEqual([job.apiCalls, job.input, job.output], [5, 55, 15]);
  assert.equal(h.db.drafts.length, 1);
});

test('单个执行者失败会停止同批工作，重试后取消会作废未批准的草稿', async t => {
  const h = office(t);
  const job = h.start(h.db.teams[0], '故障恢复');
  (await h.take('Alex')).reply(plan);
  const luna = await h.take('Luna');
  (await h.take('Max')).fail(new Error('模拟断网'));
  await h.settled(job, 'error');
  assert.ok(luna.signal.aborted);
  assert.match(job.error, /模拟断网/);
  assert.equal(h.db.drafts.length, 0);
  h.engine.control(job, 'resume');
  (await h.take('Luna')).reply(draft('新方案', '待确认'));
  const max = await h.take('Max');
  await h.wait(() => assert.equal(h.db.drafts.length, 1));
  h.engine.control(job, 'cancel');
  await h.settled(job, 'cancelled');
  assert.ok(max.signal.aborted);
  assert.equal(h.db.drafts[0].status, 'obsolete');
  assert.throws(() => h.engine.control(job, 'resume'));
});

test('同批有其他错误时拒绝不相关的调整，任务仍可恢复',async t=>{
  const h=office(t);
  const job=h.start(h.db.teams[0],'两人协作');
  (await h.take('Alex')).reply(plan);
  (await h.take('Luna')).reply({summary:'设计已完成'});
  await h.wait(()=>assert.equal(job.steps[1].status,'done'));
  (await h.take('Max')).fail(new Error('断开连接'));
  await h.settled(job,'error');
  assert.throws(()=>h.engine.control(job,'revise','再设计一次',job.steps[1].id),/出错的步骤/);
  assert.equal(job.status,'error');
  assert.equal(job.revision,0);
  h.engine.control(job,'resume');
  (await h.take('Max')).reply({summary:'实现已完成'});
  (await h.take('Nova')).reply({summary:'通过'});
  (await h.take('Alex')).reply('完成');
  await h.settled(job);
});

test('并发已满还能发私聊，排队到下一个空闲席位，不取消手上的工作',async t=>{
  const h=office(t);
  h.db.settings.concurrency=1;
  const team=h.db.teams[0];
  const job=h.start(team,'请做设计',team.members[1].id);
  const work=await h.take('Luna');
  const chat=h.chat(team,'进度如何',team.members[1].id);
  assert.equal(chat.waiting,true);
  assert.equal(h.calls.length,1);
  assert.equal(work.signal.aborted,false);
  work.reply({summary:'已交付'});
  const msg=await h.take('Luna');
  assert.match(msg.prompt,/已交付/);
  assert.equal(chat.waiting,false);
  assert.equal(h.engine.live.size,1);
  msg.reply('刚刚交付');
  await h.wait(()=>assert.equal(chat.pending,false));
  await h.settled(job);
});

test('本地巡检只生成待审批报告，既不调用模型也不执行项目文件', async t => {
  const h = office(t, { local: true });
  const [team] = h.db.teams;
  fs.writeFileSync(path.join(team.root, 'sample.js'), '// TODO 检查暂停逻辑\nthrow Error("不应执行");');
  assert.throws(() => h.chat(team, '你好'), /本地巡检/);
  const job = h.start(team, '本地巡检');
  await h.settled(job);
  assert.equal(h.calls.length, 0);
  assert.deepEqual([job.calls, job.apiCalls], [0, 0]);
  assert.match(job.result, /sample\.js/);
  assert.match(job.result, /未完成标记/);
  assert.equal(h.db.drafts.length, 1);
  const [report] = h.db.drafts;
  assert.equal(report.status, 'pending');
  assert.match(report.path, /^reports\/.+\.md$/);
  assert.equal(h.db.content(report.id).content.trim(), job.result);
  assert.equal(fs.existsSync(path.join(team.root, report.path)), false);
});
