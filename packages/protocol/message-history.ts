import type { Snapshot } from './remote-types';
/** Live snapshots carry a bounded tail. Preserve loaded history by message ID, replacing streamed entries in place. */
export function mergeHistory(previous: Snapshot, incoming: Snapshot): Snapshot {
  return {...incoming, sessions: incoming.sessions.map(session => {
    const old = previous.sessions.find(item=>item.id===session.id);
    if (!old || (session.messageTotal !== undefined && old.messageTotal !== undefined && session.messageTotal < old.messageTotal)) return session;
    const latest = new Map(session.messages.map(message=>[message.id,message]));
    const messages = [...old.messages.map(message=>{const next=latest.get(message.id);latest.delete(message.id);return next||message;}),...latest.values()].sort((a,b)=>a.time-b.time);
    return {...session,messages};
  })};
}
