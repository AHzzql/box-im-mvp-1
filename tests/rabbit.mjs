// 只使用检查项目、真实 HTTP 发送与 WebSocket 接收。不暂停或清空任何队列。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { checkBroker } from './mysql.mjs';
import { root, add, register, password, call, sql } from './fixture.mjs';

checkBroker();
const monitor = async path => {
  const auth = Buffer.from('admin:' + (process.env.BOXIM_MQ_PASSWORD || '123456')).toString('base64');
  const res = await fetch('http://127.0.0.1:25675/api/' + path, {
    headers: { Authorization: 'Basic ' + auth }, redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  assert.equal(res.status,200);
  return res.json();
};
const names = ['private','group'].flatMap(k=>['im.push.'+k+'.gw01','im.result.'+k+'.im-platform']);
const queues = async () => Object.fromEntries((await monitor('queues/boxim')).map(q=>[q.name,q]));
const start = await queues();
const consumers = await monitor('consumers/boxim');
for(const name of names) {
  const q=start[name];
  assert.equal(q.type,'quorum');
  assert.ok(q.durable && q.arguments['x-single-active-consumer']);
  assert.equal(q.arguments['x-delivery-limit'],5);
  assert.equal(q.arguments['x-overflow'],'reject-publish');
  assert.equal(q.arguments['x-dead-letter-strategy'],'at-least-once');
  assert.equal(q.arguments['x-dead-letter-routing-key'], name);
  assert.ok(start[name+'.dead'].durable);
  const active=consumers.filter(c=>c.queue.name===name && c.active);
  assert.equal(active.length,1);
  assert.ok(active[0].ack_required && active[0].prefetch_count===1);
}
const channels=(await monitor('channels')).filter(c=>c.vhost==='boxim');
assert.ok(channels.length>=2 && channels.every(c=>c.confirm));
console.log('PASS 私群四条主队列和各自的隔离队列、持久化仲裁、单活、手动确认、预取 1、发布确认');

const [a,b,c]=await Promise.all(['MqA','MqB','MqC'].map(register));
await add(a,b);
await add(a,c);
const {id:groupId}=await a.request('/group/new',{userIds:[b.id,c.id]});
const sockets=[];
async function listen(user) {
  const {accessToken}=await call('/login',{userName:user.userName,password,terminal:0});
  const ws=new WebSocket(root.replace('http:', 'ws:')+'/im');
  sockets.push(ws);
  const received=[];
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('等待登录超时')),8000);
    ws.onopen=()=>ws.send(JSON.stringify({cmd:0,data:{accessToken,devId:randomUUID()}}));
    ws.onerror=()=>reject(Error('推送连接异常'));
    ws.onmessage=({data})=>{
      const frame=JSON.parse(data);
      if(frame.cmd===0){clearTimeout(timer);resolve();}
      if((frame.cmd===3 || frame.cmd===4) && frame.data.type===0) received.push(frame.data);
    };
  });
  return received;
}
try {
  const [first,second]=await Promise.all([listen(b),listen(c)]);
  const count=10;
  for(const group of [false,true]){
    const path=group?'/message/group/send':'/message/private/send';
    const items=Array.from({length:count},(_,i)=>({
      ...(group ? {groupId}:{recvId:b.id}), type:0, content:'顺序检查'+i,localId:randomUUID().replaceAll('-','')
    }));
    const result=await Promise.all([...items,items[0],items[0]].map(data=>a.request(path,data)));
    const sorted=result.slice(0,count).sort((x,y)=>x.seqNo-y.seqNo);
    assert.equal(result.at(-1).id,result[0].id);
    const selected=messages=>messages.filter(m=>!!m.groupId===group);
    for(let k=0;k<100;k++){
      if(selected(first).length>=count && (!group||selected(second).length>=count)) break;
      await wait(100);
    }
    const shape=m=>[m.id,m.localId,m.seqNo,m.content,m.sendId,m.sendTime];
    for(const client of [first,second]) {
      assert.deepEqual(selected(client).map(shape),client===first||group?sorted.map(shape):[]);
    }
    const ids=sorted.map(m=>Number(m.id)).join(',');
    const key=group?'group_message_id':'private_message_id';
    const done=()=>sql(`SELECT COUNT(*) FROM im_message_outbox WHERE ${key} IN (${ids}) AND status='PUBLISHED' AND attempts=1`);
    for(let n=0;n<25 && done()!==String(count);n++) await wait(150);
    assert.equal(done(),String(count));
    if(!group) {
      const delivered=()=>sql(`SELECT COUNT(*) FROM im_private_message WHERE id IN (${ids}) AND status=1`);
      for(let n=0;n<25 && delivered()!==String(count);n++) await wait(150);
      assert.equal(delivered(),String(count));
    }
    console.log('PASS',group?'群聊两位接收者':'私聊仅指定好友', '12 次请求、10 条消息；实际推送顺序与序号、正文、主键、发送时间一致');
  }
  let current;
  const delta=(name,field)=>(current[name].message_stats?.[field]||0)-(start[name].message_stats?.[field]||0);
  for(let n=0;n<24;n++){
    current=await queues();
    if(names.every(name=>delta(name,'ack')>=count && delta(name,'publish')===delta(name,'ack') && !current[name].messages)) break;
    await wait(750);
  }
  for(const name of names){
    const ack=delta(name,'ack');
    assert.ok(ack>=count && ack===delta(name,'publish'),name+' 发布与确认数');
    assert.equal(current[name].messages,0);
    assert.equal(current[name+'.dead'].messages,0);
    console.log('PASS', name, '新增确认',ack,'无积压、隔离队列为空');
  }
  assert.equal(first.length,2*count);
  assert.equal(second.length,count);
} finally {
  sockets.forEach(ws=>ws.close());
}
