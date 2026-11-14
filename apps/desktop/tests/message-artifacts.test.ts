import {describe,it,expect} from 'vitest';
import {messageArtifacts} from '../src/lib/message-artifacts';
import type {Message} from '../src/lib/types';
const reply=(patch:Partial<Message>={}):Message=>({id:'m',role:'assistant',name:'Lumo',time:1,status:'completed',blocks:[],...patch});
describe('deliverables at the end of a response',()=>{
 it('includes documents and design outputs but excludes source code and removals',()=>{
  expect(messageArtifacts(reply({fileChanges:[{path:'docs/需求.md',status:'A'},{path:'成果.pptx',status:'M'},{path:'design.fig',status:'A'},{path:'index.ts',status:'M'},{path:'gone.pdf',status:'D'}]})).map(f=>f.name)).toEqual(['需求.md','成果.pptx','design.fig']);
 });
 it('deduplicates explicitly linked paths and rejects URLs, images embedded in prose, traversal and unknown files',()=>{
  const m=reply({blocks:[{id:'t',type:'text',text:'[需求](<docs/需求.md>) [again](./docs/需求.md) [远程](https://x/a.pdf) ![screen](test.png) [bad](../secret.pdf) [code](index.ts) [表格](output.xlsx)'}]});
  expect(messageArtifacts(m).map(f=>f.path)).toEqual(['docs/需求.md','output.xlsx']);
 });
 it('does not mislabel user attachments as outputs; supports team replies and Windows paths',()=>{
  expect(messageArtifacts(reply({role:'user',fileChanges:[{path:'a.pdf',status:'A'}]}))).toEqual([]);
  expect(messageArtifacts(reply({teamRunId:'team',fileChanges:[{path:'C:\\work\\brief.pdf',status:'A'}]}))[0].path).toBe('C:/work/brief.pdf');
 });
});
