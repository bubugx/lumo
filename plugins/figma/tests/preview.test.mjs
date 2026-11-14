import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectDesign} from '../src/preview.js';
import {textLines} from '../src/text-layout.js';
import {emptyDocument,baseNode} from '../src/document.js';

test('new containers are transparent and text has a readable default',()=>{
 assert.equal(baseNode('FRAME').fill,'none');assert.equal(baseNode('GROUP').fill,'none');assert.equal(baseNode('TEXT').fill,'#20243B');
});
test('multiline text wraps at node width and keeps explicit newlines',()=>{
 const lines=textLines({...baseNode('TEXT'),width:40,fontSize:20,text:'中文设计\n标题'});
 assert.ok(lines.length>=3);assert.equal(lines.join(''),'中文设计标题');
});
test('preview inspection points to overflowing and overlapping text',()=>{
 const doc=emptyDocument('QA');const page=doc.pageIds[0];
 doc.nodes.frame={...baseNode('FRAME'),id:'frame',parentId:page,width:100,height:100,clip:true,children:['a','b','c']};doc.nodes[page].children=['frame'];
 doc.nodes.a={...baseNode('TEXT'),id:'a',name:'长文本',parentId:'frame',width:50,height:12,fontSize:20,text:'需要多行显示的正文'};
 doc.nodes.b={...baseNode('TEXT'),id:'b',parentId:'frame',width:50,height:20,fontSize:20,text:'标题'};
 doc.nodes.c={...baseNode('RECTANGLE'),id:'c',parentId:'frame',x:90,y:0,width:50,height:20};
 const result=inspectDesign(doc,page);
 assert.ok(result.issues.some(i=>i.code==='text_overflow'&&i.nodeId==='a'));
 assert.ok(result.issues.some(i=>i.code==='text_overlap'));
 assert.ok(result.issues.some(i=>i.code==='clipped_child'&&i.nodeId==='c'));
});
