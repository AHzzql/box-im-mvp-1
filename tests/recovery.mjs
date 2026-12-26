// 破坏性场景只允许独立检查栈；模拟故障期间不要运行其他联调或向本栈发消息。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { register, add, root, sql } from './fixture.mjs';
import { monitor, queues, sockets, listen, checkQueue } from './broker.mjs';

assert.equal(root, 'http://127.0.0.1:18085');
assert.ok(process.argv.includes('--inject'), '仅独占检查栈时传入 --inject，RabbitMQ 将短时停止服务');
const broker = 'boxim-mvp-1-check-rabbitmq-1';
const exec = (...args) => execFileSync('docker', ['exec', ...args], {timeout:30000, encoding:'utf8'});
async function until(read, label, ms=15000) {
  const end = Date.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await wait(300);
  } while (Date.now() < end);
  throw Error('等待超时: ' + label);
}
const available = () => monitor('overview').then(()=>true,()=>false);
const idle = async () => {
  const qs = await queues();
  const consumers = await monitor('consumers/boxim');
  for (const kind of ['private', 'group']) {
    for (const name of ['im.push.'+kind+'.gw01','im.result.'+kind+'.im-platform']) checkQueue(qs, consumers, name);
  }
  return Object.values(qs).every(q=>q.messages===0 && (q.name.endsWith('.dead') || q.consumers===1));
};
const empty = () => sql('SELECT COUNT(*) FROM im_message_outbox WHERE pending=1') === '0';
assert.ok(empty() && await idle(), '检查栈必须空闲，拒绝在有存量积压时注入');
const [a,b] = await Promise.all(['FaultA','FaultB'].map(register));
await add(a,b);
const {id:groupId} = await a.request('/group/new',{userIds:[b.id]});
await until(empty, '准备阶段发件箱排空');
let heartbeat;
let injected = false;
try {
  const received = await listen(b);
  heartbeat = setInterval(()=>{
    for (const ws of sockets) if (ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({cmd:1,data:{}}));
  },5000);
  assert.ok(empty() && await idle());
  // 容器内独立定时恢复，即使运行测试的终端退出也不会依赖宿主机的 finally。
  exec('-d',broker,'sh','-ec','trap "rabbitmqctl -q start_app" EXIT; rabbitmqctl -q stop_app; sleep 9');
  injected = true;
  await until(async()=>!(await available()),'代理停止',12000);
  const samples=[];
  for (const kind of ['private','group']) {
    const post = body => a.request('/message/'+kind+'/send', body);
    const request = n=>({...(kind==='group'?{groupId}:{recvId:b.id}), type:0,
      content:'故障恢复'+kind+n, localId:randomUUID().replaceAll('-','')});
    const first=request(1), second=request(2);
    const head=await post(first);
    const tail=await post(second);
    const retry=await post(first);
    assert.deepEqual([retry.id,retry.seqNo],[head.id,head.seqNo]);
    assert.ok(Number.isSafeInteger(head.id) && Number.isSafeInteger(tail.id) && head.seqNo<tail.seqNo);
    const ids = [head.id,tail.id].join(',');
    const ref = kind+'_message_id';
    const state = ()=>sql(`SELECT status,attempts,IFNULL(last_error,'-'),event_id FROM im_message_outbox
      WHERE ${ref} IN (${ids}) ORDER BY seq_no`).split(/\r?\n/).map(row=>row.split('\t'));
    const checkRows = ()=>{
      const filter = "local_id IN ('"+first.localId+"','"+second.localId+"')";
      assert.equal(sql(`SELECT COUNT(*) FROM im_${kind}_message WHERE send_id=${a.id} AND ${filter}`),'2');
      assert.equal(sql(`SELECT COUNT(*) FROM im_send_request WHERE sender_id=${a.id} AND ${filter} AND ${ref} IN (${ids})`),'2');
      assert.equal(sql(`SELECT COUNT(*) FROM im_message_outbox WHERE ${ref} IN (${ids})`),'2');
    };
    const [paused,behind] = await until(()=>{
      const rows = state();
      return rows[0][0]==='RETRY' && rows;
    },kind+' 队首进入重试',6200);
    assert.deepEqual(behind.slice(0,2),['READY','0']);
    assert.ok(Number(paused[1])>=1 && paused[2]!=='-');
    assert.match(paused[3],/^[0-9a-f-]{32,36}$/i);
    checkRows();
    console.log('断连',kind, '主键',ids,'序号',head.seqNo,tail.seqNo,'事件',paused[3],paused[2],'后继 READY/0');
    samples.push({kind,head,tail,post,first,state,checkRows,paused,behind});
  }
  assert.equal(received.length,0);
  assert.equal(sql('SELECT status FROM im_private_message WHERE id='+samples[0].head.id),'0');
  assert.equal(await available(),false,'断连窗口已结束，本轮不作证据');
  // 只对本次新建的群首条构造“已领取但工作线程消失”的持久状态。实际到期、回收、重发均由原服务执行。
  const room = samples[1];
  const token = randomUUID();
  assert.equal(sql(`UPDATE im_message_outbox SET status='CLAIMED',attempt_id='${token}',attempts=attempts+1,
    lease_until=TIMESTAMPADD(SECOND,60,CURRENT_TIMESTAMP(3)) WHERE group_message_id=${room.head.id}
    AND event_id='${room.paused[3]}' AND status='RETRY'; SELECT ROW_COUNT();`),'1');
  const claimed = room.state()[0];
  assert.equal(claimed[0],'CLAIMED');
  console.log('注入群首条孤立租约 60 秒，尝试',claimed[1]);
  await until(available,'代理恢复',35000);
  const pushed = s => received.filter(m=>s.kind==='group'?m.groupId===groupId:!m.groupId);
  for (const s of samples) {
    const done = await until(()=>{
      const rows = s.state();
      return rows.length===2 && rows.every(row=>row[0]==='PUBLISHED') && rows;
    },s.kind+' 自动重发',s===room?70000:45000);
    await until(()=>pushed(s).length>=2, s.kind+' 终端接收');
    assert.deepEqual(done.map(r=>r[3]),[s.paused[3],s.behind[3]]);
    assert.ok(Number(done[0][1])>Number(s===room?claimed[1]:s.paused[1]));
    assert.equal(done[1][1],'1');
    if (s!==room) {
      assert.equal(room.state()[0][0],'CLAIMED');
      assert.equal(pushed(room).length,0);
      await until(()=>sql(`SELECT COUNT(*) FROM im_private_message WHERE id IN (${s.head.id},${s.tail.id}) AND status=1`)==='2','真实送达');
    }
    assert.equal((await s.post(s.first)).id,s.head.id);
    s.checkRows();
    console.log('恢复',s.kind,'原事件 PUBLISHED，尝试',done[0][1],done[1][1]);
  }
  await until(idle, '消费者和队列恢复');
  for (const s of samples) {
    const shape = m => [m.id,m.seqNo,m.localId,m.content];
    assert.deepEqual(pushed(s).map(shape), [s.head,s.tail].map(shape));
  }
  assert.ok(empty());
  console.log('PASS 断连及孤立租约：私群各 4 次请求、2 组请求记录/消息/事件，终端各 2 帧局部有序，无积压');
} finally {
  clearInterval(heartbeat);
  sockets.forEach(ws=>ws.close());
  if (injected) {
    try { await until(available,'容器内自动恢复',35000); }
    catch { exec(broker, 'rabbitmqctl','-q','start_app'); await until(available,'兜底启动'); }
  }
}
