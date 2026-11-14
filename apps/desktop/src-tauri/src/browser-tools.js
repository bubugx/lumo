// Runs inside the isolated workspace webview. No native bridge is exposed to pages.
(() => {
  if(window.__lumoBrowserTools)return;
  const errors=[];
  addEventListener('error',e=>{errors.push(String(e.message).slice(0,1000));if(errors.length>40)errors.shift();});
  addEventListener('unhandledrejection',e=>{errors.push(String(e.reason?.message||e.reason).slice(0,1000));if(errors.length>40)errors.shift();});
  let seq=0;const nodes=new Map();
  window.__lumoBrowserTools={
    run(action,args){
      if(action==='snapshot'){
        nodes.clear();
        const elements=[];
        for(const element of document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"]')){
          const r=element.getBoundingClientRect();if(!r.width||!r.height)continue;
          const id=String(++seq);nodes.set(id,element);
          elements.push({id,tag:element.tagName.toLowerCase(),role:element.getAttribute('role'),name:(element.getAttribute('aria-label')||element.innerText||element.placeholder||element.title||'').slice(0,160),href:element.tagName==='A'?element.href:undefined,type:element.type,disabled:!!element.disabled});if(elements.length>=180)break;
        }
        return {url:location.href,title:document.title,viewport:{width:innerWidth,height:innerHeight},scroll:{x:scrollX,y:scrollY,height:document.documentElement.scrollHeight},horizontalOverflow:document.documentElement.scrollWidth>innerWidth,text:document.body.innerText.slice(0,18000),elements,errors:[...errors]};
      }
      if(action==='click'||action==='fill'){
        const node=nodes.get(String(args.id));if(!node||!node.isConnected)throw Error('节点已变化，请重新读取页面');
        if(node.disabled)throw Error('节点不可用');
        node.scrollIntoView({block:'center'});
        if(action==='click'){node.click();return {clicked:true};}
        if(!['INPUT','TEXTAREA','SELECT'].includes(node.tagName)||node.type==='password'||node.type==='file')throw Error('该控件不支持文本填写');
        const proto=node.tagName==='INPUT'?HTMLInputElement.prototype:node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLSelectElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(node,String(args.text||'').slice(0,20000));
        node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));return {filled:true};
      }
      if(action==='scroll'){scrollBy(0,Math.max(-4000,Math.min(4000,Number(args.pixels)||600)));return {x:scrollX,y:scrollY};}
      throw Error('不支持的浏览器动作');
    }
  };
})();
