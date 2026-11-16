import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function verifyInteractionPerformance(page, output, phase) {
  await mkdir(output, {recursive:true});
  await page.evaluate(() => {
    const hub=window.__qa.hub, base=hub.getState().sessions[0];
    hub.setState({sessions:Array.from({length:100},(_,i)=>({...base,id:i?'perf-'+i:'qa',name:'性能会话 '+i,messages:[]})),activeSession:'qa'});
  });
  await page.waitForTimeout(600);
  const background = await page.evaluate(async () => {
    window.__perfRenders={};
    for(let i=0;i<20;i++) {
      window.__qa.hub.setState({hostEventCursor:1000+i});
      await new Promise(r=>requestAnimationFrame(r));
    }
    return {...window.__perfRenders};
  });
  const switches = await page.evaluate(async()=>{
    const values=[];
    for(let i=1;i<=12;i++) {
      const start=performance.now();
      window.__qa.hub.getState().update({activeSession:'perf-'+i});
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      values.push(performance.now()-start);
    }
    return values;
  });
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'团队角色',exact:true}).click();
  await page.getByRole('button',{name:'添加角色',exact:true}).click();
  await page.getByRole('dialog').waitFor();
  const modal = await page.evaluate(async()=>{
    window.__perfRenders={};
    const hub=window.__qa.hub;
    for(let i=0;i<20;i++) {
      hub.setState({sessions:hub.getState().sessions.map((s,j)=>j?s:{...s,updated:i})});
      await new Promise(r=>requestAnimationFrame(r));
    }
    return {...window.__perfRenders};
  });
  const dialog=page.getByRole('dialog');
  await dialog.getByRole('textbox').first().fill('性能验收角色');
  await dialog.locator('textarea').fill('负责性能验证与测试交付');
  await dialog.locator('.modal-body').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await page.screenshot({path:resolve(output,phase+'-role-dialog.png')});
  await dialog.getByRole('button',{name:'保存角色',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert(await page.evaluate(()=>window.__qa.hub.getState().roles.some(r=>r.name==='性能验收角色')));
  const report={phase,background,modal,switchPaintMs:switches,medianSwitchPaintMs:[...switches].sort((a,b)=>a-b)[6],passed:true,checkedAt:new Date().toISOString()};
  if(phase==='after') {
    assert.equal(background.App||0,0,'background host cursor must not render shell');
    assert.equal(modal.Roles||0,0,'streaming unrelated sessions must not render role catalog');
    assert.equal(modal.RoleForm||0,0,'streaming unrelated sessions must not render role editor');
  }
  await writeFile(resolve(output,phase+'.json'),JSON.stringify(report,null,2));
  console.log('INTERACTION_PERFORMANCE',JSON.stringify(report));
}
