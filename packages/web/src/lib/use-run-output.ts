import { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkflowEvent, WorkflowRunDetail } from '../types/workflow';
import { subscribeRunEvents } from './api';
import { discardPriorNodeOutput, mergeRunEvents, safeLiveEvent, visibleRunEvents } from './live-run-output';

/** Install the stream while the first snapshot is in flight. Batch UI updates,
 * never issue a full GET to display an output chunk. EventSource handles replay. */
export function useRunOutput(id:string|undefined,snapshot:WorkflowRunDetail|null,reload:()=>void){
  const [borders,setBorders]=useState<{id:string;times:Map<string,string>}|null>(null);
  const snapshotRef=useRef(snapshot);snapshotRef.current=snapshot;
  const [invalidated,setInvalidated]=useState<WorkflowRunDetail|null>(null);
  const fetchRef=useRef(reload);fetchRef.current=reload;
  const [overlay,setOverlay]=useState<{id:string;rows:WorkflowEvent[]}|null>(null);
  useEffect(()=>{
    if(!id)return;
    let timer:number|undefined;
    let buffer:WorkflowEvent[]=[];
    let firstCheckpoint=true;
    const resetIds = new Map<string, string>();
    const unsubscribe=subscribeRunEvents(p=>{
      if(p.reset){
        firstCheckpoint=false; resetIds.clear(); setBorders(null); buffer=[];
        if(timer!==undefined)window.clearTimeout(timer);timer=undefined;
        setInvalidated(snapshotRef.current);setOverlay(null);fetchRef.current();return;
      }
      if(p.checkpoint && firstCheckpoint){firstCheckpoint=false;fetchRef.current();return;}
      if(p.runId!==id)return;
      if(p.raw?.type==='node.reset' && p.event?.nodeId){
        const {nodeId, id: marker} = p.event;
        if (resetIds.get(nodeId) === marker) return;
        resetIds.set(nodeId, marker);
        setBorders({id,times:new Map(resetIds)});
        buffer = discardPriorNodeOutput(buffer, nodeId);
        setOverlay(old => ({id, rows: mergeRunEvents(
          old?.id===id ? discardPriorNodeOutput(old.rows,nodeId) : [], [p.event!],
        )}));
        return;
      }
      if(p.raw?.type!=='agent.output')return;
      const event=safeLiveEvent(p.event);if(!event)return;
      buffer.push(event);
      if(timer===undefined)timer=window.setTimeout(()=>{
        const batch=buffer;buffer=[];timer=undefined;
        setOverlay(old=>({id,rows:mergeRunEvents(old?.id===id?old.rows:[],batch)}));
      },40);
    });
    return ()=>{unsubscribe();if(timer!==undefined)window.clearTimeout(timer);};
  },[id]);
  // Once rows are in the authoritative snapshot they no longer need overlay storage.
  useEffect(()=>{
    if(!id || snapshot?.id!==id)return;
    const have=new Set(snapshot.events.map(e=>e.id));
    setOverlay(old=>{
      if(!old || old.id!==id)return old;
      const rows=old.rows.filter(e=>!have.has(e.id));
      return rows.length===old.rows.length?old:{id,rows};
    });
  },[id,snapshot]);
  return useMemo(()=>snapshot && snapshot.id===id ? {...snapshot,events:visibleRunEvents(snapshot.events,overlay?.id===id?overlay.rows:[],snapshot===invalidated,borders?.id===id?borders.times:new Map())}:null,[id,snapshot,overlay,invalidated,borders]);
}
