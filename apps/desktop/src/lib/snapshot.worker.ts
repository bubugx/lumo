const snapshotWorker = globalThis as unknown as { onmessage: (event: MessageEvent<{id:number;snapshot:unknown}>)=>void; postMessage: (value:unknown,transfer:Transferable[])=>void };
snapshotWorker.onmessage = ({data}) => {
  try {
    const bytes=new TextEncoder().encode(JSON.stringify(data.snapshot));
    snapshotWorker.postMessage({id:data.id,bytes:bytes.buffer},[bytes.buffer]);
  } catch { snapshotWorker.postMessage({id:data.id,error:"无法序列化客户端状态"},[]); }
};
export {};
