import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {confirmAction,createId,message} from '@lumo/ui/dom';
const dom=new JSDOM('<!doctype html><body><button id="origin">打开</button></body>',{pretendToBeVisual:true});
globalThis.document=dom.window.document;
// jsdom does not implement dialog's top-layer APIs. Exercise the action/focus lifecycle.
dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;};
test('confirmation works when randomUUID is unavailable and restores keyboard focus',async()=>{
 const original=globalThis.crypto;
 Object.defineProperty(globalThis,'crypto',{configurable:true,value:{getRandomValues:original.getRandomValues.bind(original)}});
 try {
  assert.match(createId(),/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
  const trigger=document.querySelector('#origin');trigger.focus();
  const result=confirmAction('未保存的更改',{confirmText:'放弃更改'});
  assert.equal(document.activeElement.textContent,'取消');
  document.querySelector('.lumo-confirm .primary').click();
  assert.equal(await result,true);
  assert.equal(document.querySelector('dialog'),null);
  assert.equal(document.activeElement,trigger);
 } finally {Object.defineProperty(globalThis,'crypto',{configurable:true,value:original});}
});
test('feedback stays inside an open modal, renders text safely and closes explicitly',()=>{
 const dialog=document.createElement('dialog');dialog.open=true;document.body.append(dialog);
 let closed=0;
 const dismiss=message('<img src=x onerror=alert(1)>','error',{duration:0,onClose:()=>closed++});
 assert.equal(dialog.querySelectorAll('.lumo-message').length,1);
 assert.equal(dialog.querySelector('img'),null);
 assert.equal(dialog.querySelector('[role=alert]').textContent.includes('<img'),true);
 dialog.querySelector('.lumo-message-close').click();
 assert.equal(closed,1);assert.equal(dialog.querySelector('.lumo-messages'),null);
 dismiss();dialog.remove();
});
