import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { checkBroker } from './mysql.mjs';
import { root, password, call } from './fixture.mjs';

checkBroker();
export const monitor = async path => {
  const auth = Buffer.from('admin:' + (process.env.BOXIM_MQ_PASSWORD || '123456')).toString('base64');
  const res = await fetch('http://127.0.0.1:25675/api/' + path, {
    headers: { Authorization: 'Basic ' + auth }, redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  assert.equal(res.status,200);
  return res.json();
};
export const queues = async () => Object.fromEntries((await monitor('queues/boxim')).map(q=>[q.name,q]));
export function checkQueue(start,consumers,name) {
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

export const sockets=[];
export async function listen(user,terminal=0,onFrame=()=>{}) {
  const {accessToken}=await call('/login',{userName:user.userName,password,terminal});
  const ws=new WebSocket(root.replace('http:', 'ws:')+'/im');
  sockets.push(ws);
  const received=[];
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('等待登录超时')),8000);
    ws.onopen=()=>ws.send(JSON.stringify({cmd:0,data:{accessToken,devId:randomUUID()}}));
    ws.onerror=()=>reject(Error('推送连接异常'));
    ws.onmessage=({data})=>{
      const frame=JSON.parse(data);
      onFrame(frame);
      if(frame.cmd===0){clearTimeout(timer);resolve();}
      if((frame.cmd===3 || frame.cmd===4) && frame.data.type===0) received.push(frame.data);
    };
  });
  return received;
}
