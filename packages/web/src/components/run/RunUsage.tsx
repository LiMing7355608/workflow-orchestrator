import { useEffect, useRef } from 'react';
import { fetchRunTokenUsage } from '../../lib/api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';

export function RunUsage({id,updated}:{id:string;updated:string}){
  const {data,refresh,loading}=useLiveSnapshot(()=>fetchRunTokenUsage(id,{}));
  const last = useRef(updated);
  useEffect(() => {
    if (last.current === updated) return;
    last.current = updated;
    refresh();
  }, [updated, refresh]);
  const tokens=data?.total;
  const input=data?.rows.find(row=>row.tokens?.input!==undefined)?.tokens?.input;
  const label=tokens===undefined?(loading?'读取用量…':data?'Token 未上报':'用量不可用'):
    tokens.toLocaleString('en-US')+' Token'+(data && data.totalsReported<data.tracked?' · 部分':'');
  return <span className="run-usage" title="累计已上报的 Token。近期输入是最近一次有记录的输入量，客户端未提供实时上下文占用比例。">
    {label}{input!==undefined && ' · 近期输入 '+input.toLocaleString('en-US')}
  </span>;
}
