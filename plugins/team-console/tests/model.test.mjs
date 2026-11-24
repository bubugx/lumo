import {test} from 'node:test';
import assert from 'node:assert/strict';
import {consoleView} from '../src/model.mjs';
test('console distinguishes upstream failure, task wait and verified acceptance',()=>{
 const snapshot={roles:[],messages:[{taskId:'plan',health:{state:'retrying',detail:'HTTP 502'},configuration:{model:'configured',reasoningEffort:'medium'}},{taskId:'build',text:'真实文件未通过'}],run:{status:'active',tasks:[{id:'plan',status:'running',roleId:'lead'},{id:'build',status:'error',roleId:'dev'},{id:'later',status:'pending',dependsOn:['build']}],requirements:[{id:'r',description:'完整交付',taskIds:['build']}],review:{checks:[{requirementId:'r',passed:false,evidence:'缺少测试'}]}}};
 const view=consoleView(snapshot,1000);assert.equal(view.alerts.length,2);assert.equal(view.alerts[0].detail,'HTTP 502');assert.equal(view.alerts[1].detail,'真实文件未通过');assert.equal(view.summary.completed,0);assert.equal(view.checks[0].passed,false);assert.equal(view.latest.get('plan').configuration.reasoningEffort,'medium');
 assert.equal(consoleView(null).tasks.length,0);
});
