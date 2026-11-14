import {afterEach,expect,test,vi} from 'vitest';
import {UsageReporter,usageMetricsEnabled} from '../src/lib/usage';
import type {UsageQueue} from '@lumo/usage';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
test('new installations opt in by default and an explicit opt-out survives upgrades',()=>{
 let value:string|null=null;vi.stubGlobal('localStorage',{getItem:()=>value});expect(usageMetricsEnabled()).toBe(true);value='false';expect(usageMetricsEnabled()).toBe(false);value='true';expect(usageMetricsEnabled()).toBe(true);
});
test('disabled reporter never sends or accumulates tasks',async()=>{
 const send=vi.fn(async()=>{}),reporter=new UsageReporter(send);reporter.record('completed');await reporter.flush();expect(send).not.toHaveBeenCalled();reporter.setEnabled(true);expect(send).toHaveBeenCalledWith({launch:1,task_completed:0,task_failed:0},expect.any(String));reporter.setEnabled(false);
});
test('task outcomes coalesce promptly and exclude approvals and cancellation',async()=>{
 vi.useFakeTimers();const send=vi.fn(async()=>{}),r=new UsageReporter(send);r.setEnabled(true);await Promise.resolve();['completed','error','completed','cancelled','approval','thinking'].forEach(s=>r.record(s));await vi.advanceTimersByTimeAsync(2000);expect(send).toHaveBeenLastCalledWith({launch:0,task_completed:2,task_failed:1},expect.any(String));r.setEnabled(false);
});
test('failed batches retry with the same id and do not consume new pending outcomes',async()=>{
 const send=vi.fn().mockRejectedValueOnce(new Error('connection dropped')).mockResolvedValue(undefined);const statuses:any[]=[];const r=new UsageReporter(send,600000,{status:s=>statuses.push(s)});r.setEnabled(true);await Promise.resolve();r.record('completed');await r.flush();expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);await r.flush();expect(send).toHaveBeenLastCalledWith({launch:0,task_completed:1,task_failed:0},expect.any(String));expect(statuses.some(s=>s.phase==='error')).toBe(true);expect(statuses.at(-1).phase).toBe('sent');r.setEnabled(false);
});
test('aggregate queue survives restart and an ambiguous request retains its batch identity',async()=>{
 let queue:UsageQueue|null=null;const send=vi.fn(async()=>{throw new Error('offline');});const first=new UsageReporter(send,600000,{persist:q=>{queue=q;}});first.setEnabled(true);await Promise.resolve();first.record('error');const saved=structuredClone(queue!);first.setEnabled(false);const retry=vi.fn(async()=>{});const next=new UsageReporter(retry,600000,{initial:saved});next.setEnabled(true);expect(retry.mock.calls[0]).toEqual(send.mock.calls[0]);await Promise.resolve();await next.flush();expect(retry).toHaveBeenLastCalledWith({launch:1,task_completed:0,task_failed:1},expect.any(String));next.setEnabled(false);
});
test('opt-out clears persisted counts and an old in-flight success cannot restore them',async()=>{
 let finish=()=>{};const persist=vi.fn();const r=new UsageReporter(()=>new Promise<void>(resolve=>{finish=resolve;}),600000,{persist});r.setEnabled(true);r.record('completed');r.setEnabled(false);finish();await Promise.resolve();expect(persist).toHaveBeenLastCalledWith(null);expect(r.enabled).toBe(false);
});
test('large batches are split at API limits while preserving remaining counts',async()=>{
 const send=vi.fn(async()=>{}),r=new UsageReporter(send);r.setEnabled(true);await Promise.resolve();for(let i=0;i<105;i++)r.record('completed');await r.flush();expect(send).toHaveBeenLastCalledWith({launch:0,task_completed:100,task_failed:0},expect.any(String));await r.flush();expect(send).toHaveBeenLastCalledWith({launch:0,task_completed:5,task_failed:0},expect.any(String));r.setEnabled(false);
});
