import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { Button } from '../ui/Button';

export function OpenLocalDelivery({runId,revision,path}:{runId:string;revision:string;path:string}) {
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const bridge=typeof window==='undefined'?undefined:window.orchestratorDesktop?.openLocalDelivery;
  async function open(){
    setBusy(true);setNotice('');
    try{
      if(bridge){
        if(!await bridge(runId,revision))setNotice('目录无法打开，可能已移走或版本已变化。');
      }else{
        await navigator.clipboard.writeText(path);
        setNotice('成品路径已复制。');
      }
    }catch{setNotice('暂时无法打开或复制，请展开下方路径手动查看。');}
    finally{setBusy(false);}
  }
  return <div className="flex flex-wrap items-center gap-2" data-open-local-delivery="">
    <Button size="sm" onClick={()=>void open()} disabled={busy}><FolderOpen className="size-4" aria-hidden="true" />
      {bridge?'打开成品文件夹':'复制成品路径'}
    </Button>
    {notice&&<span role="status" className="text-xs text-muted">{notice}</span>}
  </div>;
}
