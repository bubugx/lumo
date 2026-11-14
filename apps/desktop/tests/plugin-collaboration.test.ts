import {expect,test} from 'vitest';
import {collaborationSnapshot} from '../src/lib/plugin-collaboration';
import type {Session,Role} from '../src/lib/types';
test('collaboration projection is scoped to a team and excludes credentials, identity, thoughts and tool arguments',()=>{
 const role={id:'r',name:'成员',color:'#aaa',identity:'SECRET IDENTITY',profileId:'SECRET PROFILE'} as Role;
 const session={id:'s',name:'群聊',mode:'team',roleIds:['r'],messages:[{id:'m',name:'成员',role:'assistant',roleId:'r',time:1,blocks:[{id:'t',type:'text',text:'可见输出'},{id:'p',type:'thought',text:'SECRET THOUGHT'},{id:'x',type:'tool',title:'读取文件',text:'SECRET ARGS'}]}]} as Session;
 expect(collaborationSnapshot(undefined,[role])).toBe(null);
 expect(collaborationSnapshot({...session,mode:'single'},[role])).toBe(null);
 const result=collaborationSnapshot(session,[role]);expect(result?.messages[0].text).toBe('可见输出');expect(JSON.stringify(result)).not.toContain('SECRET');expect(result?.roles[0]).toEqual({id:'r',name:'成员',color:'#aaa'});
});
