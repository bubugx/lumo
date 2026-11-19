import {expect,it} from "vitest";
import {createNavigationSelector} from "../src/lib/navigation-sessions";
import type {Session} from "../src/lib/types";

it("isolates navigation from background tokens but publishes status, activity and title changes",()=>{
  const select = createNavigationSelector();
  const session = {id:"s",name:"task",status:"thinking",created:1,messages:[{id:"m",role:"assistant",runId:"r",time:2,blocks:[{id:"b",type:"text",text:"begin"}]}]} as Session;
  const initial = select({sessions:[session]});
  const streamed = {...session,messages:[{...session.messages[0],blocks:[{...session.messages[0].blocks[0],text:"more"}]}]};
  expect(select({sessions:[streamed]})).toBe(initial);
  expect(select({sessions:[{...streamed,status:"completed"}]})).not.toBe(initial);
  expect(select({sessions:[{...streamed,name:"renamed"}]})).not.toBe(initial);
  expect(select({sessions:[{...streamed,messages:[...streamed.messages,{...streamed.messages[0],id:"new",time:3}]}]})).not.toBe(initial);
  expect(select({sessions:[]})).toEqual([]);
});
