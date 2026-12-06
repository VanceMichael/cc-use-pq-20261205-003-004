import type {Book} from '../foundation/book.js';
import type {Action,EventCase,FacilityEvent,Inspection,Invoice,Issue} from '../foundation/types.js';
import {id,insist,month as monthValue,prose,shape} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';
import {ledgerFor} from '../billing/position.js';

export function eventCovers(event:FacilityEvent,issue:Issue,invoice:Invoice) {
  return invoice.month===event.month&&(event.unit===null||event.unit===issue.unit);
}

function chainIds(book:Book,estate:string,start:string) {
  const all=book.rows('inspections',estate);
  const byId=new Map(all.map(r=>[r.id,r]));
  const ids=new Set<string>();
  let current=byId.get(start);
  while (current) {
    ids.add(current.id);
    current=current.supersedes?byId.get(current.supersedes):undefined;
  }
  let grown=true;
  while (grown) {
    grown=false;
    for (const row of all) {
      if (row.supersedes&&ids.has(row.supersedes)&&!ids.has(row.id)) {
        ids.add(row.id);
        grown=true;
      }
    }
  }
  return ids;
}

export function currentEventInspection(book:Book,event:FacilityEvent):Inspection {
  const all=book.rows('inspections',event.estate);
  const first=all.find(r=>r.id===event.inspection);
  insist(first,'unknown','记录不存在',404);
  let current=first;
  for (;;) {
    const next=all.find(r=>r.supersedes===current.id);
    if (!next) return current;
    current=next;
  }
}

function caseStatus(book:Book,event:FacilityEvent,entry:EventCase,issue?:Issue) {
  const row=issue??book.get('issues',entry.issue);
  if (row.state!=='open') return 'settled';
  return eventCovers(event,row,book.get('invoices',row.invoice))?'linked':'recheck';
}

export function openEvent(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['id','inspection']);
  const source=scoped(book,'inspections',d.inspection,ctx.actor.estate);
  insist(source.unit===null,'event-public','共用设施事件须基于公共区域检查',400);
  insist(source.verdict==='deficient','event-verdict','共用设施事件须基于缺损观察',400);
  const replaced=new Set(book.rows('inspections',source.estate).flatMap(x=>x.supersedes?[x.supersedes]:[]));
  insist(!replaced.has(source.id),'event-stale','须引用更正后仍有效的检查记录',400);
  const family=chainIds(book,source.estate,source.id);
  insist(!book.rows('facilityEvents',source.estate).some(e=>
    [...chainIds(book,source.estate,e.inspection)].some(x=>family.has(x))),
    'event-exists','这一公共问题已有共用设施事件');
  const row:FacilityEvent={
    id:id(d.id,'设施事件'),estate:source.estate,inspection:source.id,item:source.item,
    month:source.month,unit:null,by:ctx.actor.id,at:ctx.at,
    state:'open',confirmedBy:null,confirmedAt:null,finding:null
  };
  return book.insert('facilityEvents',row,row.estate);
}

export function attachCase(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','reviewer');
  const d=shape(raw,['id','event','issue']);
  const event=scoped(book,'facilityEvents',d.event,ctx.actor.estate);
  const issue=scoped(book,'issues',d.issue,ctx.actor.estate);
  insist(issue.state==='open','case-closed','案件已经办结');
  insist(eventCovers(event,issue,book.get('invoices',issue.invoice)),
    'event-scope','该异议不在共用事件的楼栋和服务期间内',400);
  insist(!book.rows('eventCases',event.estate).some(c=>c.issue===issue.id&&c.state==='linked'),
    'event-linked','该异议已关联共用设施事件');
  const row:EventCase={
    id:id(d.id,'关联记录'),estate:event.estate,event:event.id,issue:issue.id,
    holder:issue.holder,unit:issue.unit,month:book.get('invoices',issue.invoice).month,
    by:ctx.actor.id,at:ctx.at,state:'linked',detachedAt:null,detachWhy:null
  };
  return book.insert('eventCases',row,row.estate);
}

export function correctEvent(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['id','reason'],['month','unit']);
  const event=scoped(book,'facilityEvents',d.id,ctx.actor.estate);
  const month=d.month===undefined?event.month:monthValue(d.month);
  const unit=d.unit===undefined?event.unit:
    d.unit===null?null:scoped(book,'units',d.unit,ctx.actor.estate).id;
  insist(month!==event.month||unit!==event.unit,'event-same','更正须改变覆盖期间或范围',400);
  const reason=prose(d.reason,'更正依据',600);
  const updated=book.update('facilityEvents',{...event,month,unit,
    state:'open',confirmedBy:null,confirmedAt:null,finding:null});
  return {event:updated,reason};
}

export function confirmEvent(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['id','finding']);
  const event=scoped(book,'facilityEvents',d.id,ctx.actor.estate);
  insist(event.state==='open','event-state','公共事实已确认，或更正后须重新确认');
  return book.update('facilityEvents',{...event,state:'confirmed',
    confirmedBy:ctx.actor.id,confirmedAt:ctx.at,finding:prose(d.finding,'公共事实确认',600)});
}

export function detachCase(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','reviewer');
  const d=shape(raw,['id','reason']);
  const entry=scoped(book,'eventCases',d.id,ctx.actor.estate);
  insist(entry.state==='linked','event-case-state','该关联已经解除');
  insist(book.get('issues',entry.issue).state==='open','event-settled','已办结的个案保留原关联与凭据');
  return book.update('eventCases',{...entry,state:'detached',detachedAt:ctx.at,
    detachWhy:prose(d.reason,'解除关联依据',600)});
}

function publicFacts(book:Book,event:FacilityEvent) {
  const inspection=currentEventInspection(book,event);
  const follow=book.rows('followUps',event.estate).find(f=>f.source===inspection.id)??null;
  return {
    id:event.id,item:event.item,month:event.month,unit:event.unit,state:event.state,
    finding:event.finding,confirmedAt:event.confirmedAt,
    inspection:{id:inspection.id,occurred:inspection.occurred,
      observation:inspection.observation,verdict:inspection.verdict},
    followUp:follow?{id:follow.id,due:follow.due,state:follow.state,checkedAt:follow.checkedAt}:null
  };
}

export function eventDetail(book:Book,ctx:Action,value:string) {
  const event=scoped(book,'facilityEvents',value,ctx.actor.estate);
  const entries=book.rows('eventCases',event.estate).filter(c=>c.event===event.id)
    .sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
  if (ctx.actor.role==='resident') {
    const mine=entries.filter(c=>c.state==='linked'&&c.holder===ctx.actor.id);
    insist(mine.length>0,'event-scope','没有关联本账号的共用设施事件',403);
    return {
      ...publicFacts(book,event),
      mine:mine.map(c=>{
        const issue=book.get('issues',c.issue);
        const account=ledgerFor(book,book.get('invoices',issue.invoice));
        return {
          case:c.id,issue:issue.id,state:issue.state,requested:issue.requested,
          adjustment:issue.adjustment,decidedAt:issue.decidedAt,finding:issue.finding,
          account:{payable:account.payable,onHold:account.frozen,
            refundable:account.surplus,credited:account.credited}
        };
      })
    };
  }
  permit(ctx.actor,'clerk','manager','reviewer');
  const cases=entries.map(c=>{
    const issue=book.get('issues',c.issue);
    return {
      case:c.id,issue:issue.id,holder:issue.holder,unit:issue.unit,month:c.month,
      link:c.state,detachedAt:c.detachedAt,
      status:c.state==='detached'?'detached':caseStatus(book,event,c,issue),
      issueState:issue.state,requested:issue.requested,adjustment:issue.adjustment,decidedAt:issue.decidedAt
    };
  });
  const count=(s:string)=>cases.filter(c=>c.status===s).length;
  return {
    ...publicFacts(book,event),by:event.by,confirmedBy:event.confirmedBy,cases,
    counts:{linked:count('linked'),recheck:count('recheck'),settled:count('settled'),detached:count('detached')}
  };
}

export function eventDesk(book:Book,ctx:Action) {
  permit(ctx.actor,'clerk','manager','reviewer');
  return book.rows('facilityEvents',ctx.actor.estate).map(event=>{
    const entries=book.rows('eventCases',event.estate)
      .filter(c=>c.event===event.id&&c.state==='linked');
    const statuses=entries.map(c=>caseStatus(book,event,c));
    const count=(s:string)=>statuses.filter(x=>x===s).length;
    return {
      ...publicFacts(book,event),
      linked:count('linked'),recheck:count('recheck'),settled:count('settled')
    };
  }).sort((a,b)=>a.id.localeCompare(b.id));
}
