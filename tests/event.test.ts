import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dec,holdings,invoice,issueDec,jan,pay,services,setup,title} from './support.js';

test('共用设施事件：三户一次维修，更正后已结、待核、无关个案分开处理',async t=>{
  const h=await setup();
  t.after(h.close);
  await holdings(h);
  await services(h);
  const bills=await issueDec(h);
  const aliceBill=invoice(bills,'n1');
  const bobBill=invoice(bills,'n2');
  const chenBill=invoice(bills,'shop');
  // 一户上期已经付清；一间房在维修开始后才交给新业主（2027-01 起）
  await h.apply('cash','payment',pay(aliceBill,aliceBill.amount,'r-alice'));
  await h.apply('counter','title-record',{...title('shop','deng','2027-01','title-shop-2'),previous:'title-shop'});
  // 共用的楼道检查记录
  h.advance(dec+100);
  await h.apply('counter','inspection-record',{id:'hall-obs',item:'light',occurred:dec+100,
    observation:'楼道照明维修迟延',verdict:'deficient'});
  // 三户各自独立登记异议
  await h.apply('alice','issue-open',{id:'iss-a',bill:aliceBill.id,amount:300,reason:'维修迟延'});
  await h.apply('bob','issue-open',{id:'iss-b',bill:bobBill.id,amount:400,reason:'维修迟延'});
  await h.apply('chen','issue-open',{id:'iss-c',bill:chenBill.id,amount:200,reason:'维修迟延'});
  // 建立共用设施事件，符合楼栋和服务期间的异议各自关联
  const event=await h.apply('counter','event-open',{id:'hall-event',inspection:'hall-obs'});
  assert.equal(event.month,'2026-12');
  assert.equal(event.unit,null);
  await h.apply('counter','event-open',{id:'dup',inspection:'hall-obs'},'event-exists');
  await h.apply('alice','event-attach',{id:'ca',event:'hall-event',issue:'iss-a'},'permission');
  await h.apply('counter','event-attach',{id:'ca',event:'hall-event',issue:'iss-a'});
  await h.apply('counter','event-attach',{id:'cb',event:'hall-event',issue:'iss-b'});
  await h.apply('review','event-attach',{id:'cc',event:'hall-event',issue:'iss-c'});
  await h.apply('counter','event-attach',{id:'cb2',event:'hall-event',issue:'iss-b'},'event-linked');
  const linked=await h.get('review','case-desk?until='+(dec+200));
  assert.equal(linked.items.find((i:any)=>i.id==='iss-c').event.state,'linked');
  // 复核员确认公共事实
  await h.apply('review','event-confirm',{id:'hall-event',finding:'楼道照明维修迟延属实'});
  await h.apply('review','event-confirm',{id:'hall-event',finding:'重复确认'},'event-state');
  // 已付清户：减免后形成溢收，按实际收款退实收
  const aliceDone=await h.apply('review','issue-conclude',{issue:'iss-a',decision:'adjusted',amount:300,
    finding:'接受确认的部分调整'});
  assert.equal(aliceDone.refundable,300);
  await h.apply('cash','refund',{id:'refund-a',receipt:'r-alice',bill:aliceBill.id,amount:300,reference:'bank-ra'});
  // 柜台催缴：未决金额不催，只按实际到期可收部分提醒
  h.advance(bobBill.dueAt+3600);
  const queued=await h.apply('counter','reminder-draft',{id:'rem1',bills:[bobBill.id]});
  assert.equal(queued.amount,bobBill.amount-400);
  // 欠费户：减免后继续交余款
  const bobDone=await h.apply('review','issue-conclude',{issue:'iss-b',decision:'adjusted',amount:400,
    finding:'接受确认的部分调整'});
  assert.equal(bobDone.payable,bobBill.amount-400);
  const mailbox=await h.get('bob','mailbox');
  assert.equal(mailbox.pending,1);
  await h.apply('bob','reminder-read',{id:queued.items[0].id});
  // 新业主的 1 月账单与公共事件无关
  h.advance(jan);
  const janBills=await h.apply('cash','bill-issue',{id:'j',month:'2027-01',tariff:'east-base'});
  const dengBill=invoice(janBills,'shop');
  assert.equal(dengBill.holder,'deng');
  await h.apply('deng','issue-open',{id:'iss-d',bill:dengBill.id,amount:100,reason:'其他问题'});
  await h.apply('counter','event-attach',{id:'cd',event:'hall-event',issue:'iss-d'},'event-scope');
  // 共用检查更正，事件覆盖期间随之更正，重新核对尚未处理的受理资格
  await h.apply('counter','inspection-record',{id:'hall-obs-2',item:'light',occurred:dec+100,
    previous:'hall-obs',observation:'更正：迟延维修实际覆盖至1月',verdict:'deficient'});
  await h.apply('counter','event-correct',{id:'hall-event',month:'2027-01',reason:'按更正后的共用检查调整'});
  await h.apply('counter','event-correct',{id:'hall-event',month:'2027-01',reason:'无变化'},'event-same');
  await h.apply('counter','event-open',{id:'dup2',inspection:'hall-obs-2'},'event-exists');
  const corrected=await h.get('review','event/hall-event');
  assert.equal(corrected.state,'open');
  assert.equal(corrected.inspection.id,'hall-obs-2');
  const found=(id:string)=>corrected.cases.find((c:any)=>c.issue===id);
  assert.equal(found('iss-a').status,'settled');
  assert.equal(found('iss-a').adjustment,300);
  assert.equal(found('iss-b').status,'settled');
  assert.equal(found('iss-c').status,'recheck');
  const desk=await h.get('review','case-desk?until='+(jan+200));
  assert.equal(desk.items.find((i:any)=>i.id==='iss-c').event.state,'recheck');
  assert.equal(desk.recheck,1);
  assert.equal(desk.items.find((i:any)=>i.id==='iss-d').event,null);
  // 待核个案先核实再办结；无关个案独立办结后继续交费
  await h.apply('review','issue-conclude',{issue:'iss-c',decision:'adjusted',amount:200,
    finding:'未经重新核实'},'event-recheck');
  const dengDone=await h.apply('review','issue-conclude',{issue:'iss-d',decision:'affirmed',amount:0,
    finding:'与公共事件无关，按原账单继续交费'});
  assert.equal(dengDone.payable,dengBill.amount);
  // 已完成的个别处置保留原判断和凭据，不可解除关联
  await h.apply('counter','event-detach',{id:found('iss-a').case,reason:'试图解除'},'event-settled');
  // 待核个案解除关联后按各自证据单独办结
  await h.apply('counter','event-detach',{id:found('iss-c').case,reason:'经核实按个案单独办理'});
  const chenDone=await h.apply('review','issue-conclude',{issue:'iss-c',decision:'adjusted',amount:200,
    finding:'单独核实后调整'});
  assert.equal(chenDone.payable,chenBill.amount-200);
  // 更正后复核员重新确认公共事实
  await h.apply('review','event-confirm',{id:'hall-event',finding:'更正后公共事实确认'});
  // 三户只发出一次实际维修复验
  await h.apply('manage','followup-assign',{id:'fix-hall',inspection:'hall-obs-2',handler:'counter',due:jan+600});
  await h.apply('manage','followup-assign',{id:'fix-2',inspection:'hall-obs-2',handler:'counter',due:jan+600},
    'followup-repeat');
  await h.apply('counter','followup-perform',{id:'fix-hall',action:'完成楼道照明维修'});
  await h.apply('review','followup-review',{id:'fix-hall',outcome:'closed',basis:'复验合格'});
  const events=await h.get('review','events');
  assert.equal(events.length,1);
  assert.equal(events[0].followUp.state,'closed');
  assert.equal(events[0].settled,2);
  const observations=await h.get('alice','inspections?month=2026-12');
  assert.equal(observations.length,1);
  assert.equal(observations[0].id,'hall-obs-2');
  assert.equal(observations[0].followUp.state,'closed');
  // 住户只看自己相关的公共事实和自己的账务结果
  const mine=await h.get('alice','event/hall-event');
  assert.equal(mine.cases,undefined);
  assert.equal(mine.mine.length,1);
  assert.equal(mine.mine[0].adjustment,300);
  assert.equal(mine.mine[0].account.refundable,0);
  assert.equal(mine.followUp.state,'closed');
  const text=JSON.stringify(mine);
  assert.ok(!text.includes('bob')&&!text.includes('chen')&&!text.includes('deng'));
  const aliceInvoice=await h.get('alice','invoice/'+aliceBill.id);
  assert.equal(aliceInvoice.accounting.refunded,300);
  const bobView=await h.get('bob','event/hall-event');
  assert.equal(bobView.mine[0].account.payable,bobBill.amount-400);
  assert.ok(!JSON.stringify(bobView).includes('alice'));
  assert.equal((await h.fetchJson('/v1/event/hall-event','chen')).status,403);
  assert.equal((await h.fetchJson('/v1/event/hall-event','deng')).status,403);
  assert.equal((await h.fetchJson('/v1/event/hall-event','wei')).status,404);
  // 柜台催缴与居民进展保持一致
  const reminders=await h.get('counter','reminders');
  assert.deepEqual(reminders.toWithdraw,[]);
  assert.equal(reminders.viewed,1);
  const desk2=await h.get('counter','collection-desk?until='+(jan+86400));
  const bobEntry=desk2.entries.find((e:any)=>e.id===bobBill.id);
  assert.equal(bobEntry.payable,bobBill.amount-400);
  assert.deepEqual(bobEntry.awaiting,[]);
  const chenEntry=desk2.entries.find((e:any)=>e.id===chenBill.id);
  assert.equal(chenEntry.payable,chenBill.amount-200);
});
