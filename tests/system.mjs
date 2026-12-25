// 只用检查栈及本次注册的账号。通过原 Java 客户端发送，网关和回调均为在运行的服务。
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { register, add } from './fixture.mjs';
import { monitor, queues, checkQueue, sockets, listen } from './broker.mjs';

const project = 'boxim-mvp-1-check';
const compose = ['compose','-f','compose.yaml','-f','deploy/compose.check.yaml','-f','deploy/compose.rabbit.yaml','-p',project];
const docker = (...args) => execFileSync('docker',args,{encoding:'utf8',maxBuffer:4*1024*1024});
const enabled = process.env.BOXIM_SYSTEM_RABBIT === 'true';
const config = JSON.parse(docker(...compose,'config','--format','json'));
const env = Object.fromEntries(Object.entries(config.services['im-platform'].environment)
  .filter(([key])=>key.startsWith('BOXIM_RABBIT_') || key.startsWith('SPRING_RABBITMQ_')));
assert.equal(env.SPRING_RABBITMQ_HOST,'rabbitmq');
assert.equal(env.BOXIM_RABBIT_SYSTEM,String(enabled));
for (const service of ['im-platform','im-server']) {
  const actual = docker('inspect','-f','{{range .Config.Env}}{{println .}}{{end}}',project+'-'+service+'-1');
  assert.ok(actual.split(/\r?\n/).includes('BOXIM_RABBIT_SYSTEM='+enabled),'开关必须与运行实例一致');
}
const names = ['im.push.system.gw01','im.result.system.im-platform'];
const before = await queues();
const consumers = await monitor('consumers/boxim');
for (const name of names) {
  if (enabled) checkQueue(before,consumers,name);
  else assert.ok(!consumers.some(c=>c.queue.name===name));
}
async function until(check, reason, attempts=60, interval=150) {
  for (let i=0;i<attempts;i++) {
    if (await check()) return;
    await wait(interval);
  }
  assert.fail(reason);
}
const [a,b,c]=await Promise.all(['SysA','SysB','SysC'].map(register));
await add(a,b);
const id = Date.now();
const web=[], phone=[], other=[];
const messages = frames=>frames.filter(f=>f.cmd===5).map(f=>f.data);
try {
  await listen(b,0,frame=>web.push(frame));
  await listen(b,1,frame=>phone.push(frame));
  await listen(c,0,frame=>other.push(frame));
  // 只取此次发送后的回调，避免此前大量离线消息的查询日志占满子进程缓冲。
  const since = new Date(Date.now()-1000).toISOString();
  const { stdout } = await promisify(execFile)('docker',[
    ...compose,'run','--rm','--no-deps','-T','--entrypoint','java',
    ...Object.keys(env).flatMap(key=>['-e',key]),'transaction-check',
    '-cp','/src/im-platform/target/test-classes:BOOT-INF/classes:BOOT-INF/lib/*',
    'com.bx.implatform.delivery.SystemPushProbe', ...[a.id,b.id,c.id,id,enabled].map(String)
  ],{env:{...process.env,...env},timeout:45000,windowsHide:true}).catch(error=>{
    console.error(error.stdout?.slice(-2600),error.stderr?.slice(-1100));
    throw Error('系统消息发送探针未完成');
  });
  assert.ok(stdout.includes('PASS system sender '+id));
  await until(()=>messages(other).length>=3,'未收到预期系统消息');
  // 管理端按周期刷新统计，回退时也要跨过一次采样，不能立即把旧计数当作本轮结果。
  if (!enabled) await wait(5500);
  let after;
  const delta = (name,field)=>(after[name]?.message_stats?.[field]||0)-(before[name]?.message_stats?.[field]||0);
  await until(async()=>{
    after=await queues();
    return names.every(name=>delta(name,'ack')===(enabled?6:0) && !after[name]?.messages);
  },'系统队列确认计数异常',32,650);
  for(const name of names) {
    assert.equal(delta(name,'publish'),enabled?6:0);
    assert.equal(delta(name,'redeliver'),0);
    assert.ok(!after[name+'.dead']?.messages);
  }
  const marker = token => docker(...compose,'exec','-T','redis','redis-cli','ttl',
    'im:rabbit:system:request:im-platform:probe-'+token).trim();
  for(const token of [id,id+1]) {
    const ttl=Number(marker(token));
    if(enabled) assert.ok(ttl>0 && ttl<=86400);
    else assert.equal(ttl,-2);
  }
  const successes = () => docker(...compose,'logs','--since',since,'--no-color','im-platform')
    .split(/\r?\n/).filter(line=>line.includes('消息送达，消息id:') && [id,id+1,id+2].some(n=>line.includes('消息id:'+n+',')));
  await until(()=>successes().length>=4,'系统消息回调未完成',10,250);
  const expected = [[id,b.id,0],[id,b.id,1],[id,c.id,0],[id+2,c.id,0]];
  const callbacks = successes();
  assert.equal(callbacks.length,expected.length);
  for(const [mid,uid,terminal] of expected){
    assert.ok(callbacks.some(s=>s.includes('消息id:'+mid+',接收者:'+uid+',终端:'+terminal)));
  }
  for(const [frames,ids] of [[web,[id,id+1]],[phone,[id]],[other,[id,id+1,id+2]]]) {
    assert.deepEqual(messages(frames),ids.map(n=>({id:n,type:21,content:'系统检查'+n})));
  }
  console.log('PASS',enabled?'RabbitMQ 同事件重复、接收集合重叠、异内容冲突拦截':'Redis 原通道、系统代理队列无新增发布和确认',
    '三条真实连接共 6 帧、4 条成功回调；离线、无需回调、无事件标识兼容');

  // 正常登录、断开、重连及同终端另一设备登录，检查原在线事件和本机互斥登录。
  const online = () => web.filter(f=>f.cmd===3 && f.data.type===82)
    .map(f=>JSON.parse(f.data.content)).filter(v=>v.userId===a.id && v.terminal===0).map(v=>v.online);
  const session=[];
  await listen(a);
  await until(()=>online().at(-1)===true,'好友上线状态');
  sockets.at(-1).close();
  await until(()=>online().at(-1)===false,'好友下线状态');
  await listen(a,0,frame=>session.push(frame));
  await until(()=>online().at(-1)===true,'重新登录上线状态');
  const replacement=[];
  await listen(a,0,frame=>replacement.push(frame));
  await until(()=>session.some(f=>f.cmd===2 && f.data.type===1),'同一终端异地登录');
  assert.ok(!replacement.some(frame=>frame.cmd===2));
  assert.equal(sockets.at(-1).readyState,WebSocket.OPEN);
  console.log('PASS 好友看见上线、下线、重连；同网关同终端异设备登录仅旧连接收到强退通知');
} finally {
  sockets.forEach(ws=>ws.close());
}
