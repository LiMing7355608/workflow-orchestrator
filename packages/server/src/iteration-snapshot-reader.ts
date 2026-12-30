/** Only bytes already obtained from the authenticated delivery. No fs, URL,
 * shell, tools, path resolution or live checkout access exists in this module. */
export function createSignedReader(archive:Map<string,Buffer>,names:string[],safeLine:(text:string)=>boolean,
  shown:Map<string,Map<number,string>>){
  const allowed=new Set(names);let sent=0,calls=0;
  const bound=(x:unknown,lo:number,hi:number,def:number)=>x==null?def:Number.isSafeInteger(x)&&Number(x)>=lo&&Number(x)<=hi?Number(x):-1;
  function source(path:string):string[]|undefined{
    if(!allowed.has(path))return;const bytes=archive.get(path);if(!bytes||bytes.length>512*1024||bytes.includes(0))return;
    try{const t=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(/-----BEGIN [^\r\n]*PRIVATE KEY-----/i.test(t))return;
      return t.replace(/\r\n/g,'\n').split('\n');}catch{return;}
  }
  const denied=()=>({ok:false,text:'签收快照未提供该操作、范围或配额。'});
  function call(arg:unknown):{ok:boolean;text:string}{
    if(++calls>16||sent>=96000||!arg||typeof arg!=='object'||Array.isArray(arg))return denied();
    const a=arg as Record<string,unknown>;if(Object.keys(a).some(k=>!['action','path','query','from'].includes(k)))return denied();
    const from=bound(a.from,1,2_000_000,1);if(from<0)return denied();
    const hits:{path:string;line:number;text:string}[]=[];
    // Audit only material actually included in a returned payload (after bounds).
    const give=(v:Record<string,unknown>)=>{const text=JSON.stringify(v),bytes=Buffer.byteLength(text);if(bytes>12800||sent+bytes>96000)return denied();
      sent+=bytes;for(const h of hits){let table=shown.get(h.path);if(!table){table=new Map();shown.set(h.path,table)}const old=table.get(h.line);table.set(h.line,old&&!old.includes(h.text)?old+'\u001f'+h.text:old??h.text)}
      return {ok:true,text};};
    if(a.action==='list'&&a.path==null&&a.query==null){const n=from-1,paths=names.slice(n,n+36);return give({paths,total:names.length,next:n+paths.length<names.length?n+paths.length+1:null});}
    if(a.action==='read'&&typeof a.path==='string'&&a.query==null){const arr=source(a.path);if(!arr)return denied();let i=from-1,bytes=0;
      for(;i<Math.min(from-1+72,arr.length);i++){const line=arr[i]!;if(!line.trim()||!safeLine(line))continue;
        const text=line.slice(0,640),entry={path:a.path,line:i+1,text},size=Buffer.byteLength(JSON.stringify(entry))+1;if(bytes+size>11200)break;
        bytes+=size;hits.push(entry);}
      return give({path:a.path,lines:hits,totalLines:arr.length,next:i<arr.length?i+1:null});}
    if(a.action==='search'&&typeof a.query==='string'&&a.query.trim().length>=2&&a.query.length<=100&&!/[\u0000-\u001f]/.test(a.query)&&a.path==null){
      let bytes=0,read=0,i=from-1;for(;i<names.length&&i<from-1+192;i++){const name=names[i]!,sourceBytes=archive.get(name)!.length;
        if(read+Math.min(sourceBytes,512*1024)>8*1024*1024&&read)break;read+=Math.min(sourceBytes,512*1024);
        const arr=source(name);if(!arr)continue;for(let l=0;l<arr.length;l++){const line=arr[l]!,match=line.toLowerCase().indexOf(a.query.toLowerCase());if(match<0||!safeLine(line))continue;
          const text=line.slice(Math.max(0,match-80),match+240),entry={path:name,line:l+1,text},size=Buffer.byteLength(JSON.stringify(entry))+1;
          if(bytes+size>11200||hits.length>=20)break;bytes+=size;hits.push(entry);}
        if(hits.length>=20||bytes>=10000){i++;break}}
      return give({matches:hits,nextFile:i<names.length?i+1:null,limitPerPage:20});}
    return denied();
  }
  return {call,get sentBytes(){return sent}, verify(path:string,index:number,quote:string){
      if(!Number.isSafeInteger(index)||index<1||quote.length<5||quote.length>220)return false;
      const line=source(path)?.[index-1];return Boolean(line&&safeLine(line)&&line.includes(quote));},  /** Only explicit user feedback can request supplemental material for stateless CLI routes. */
    forMessage(message:string){const parts:string[]=[];for(const n of names){const pos=message.indexOf(n);if(pos<0)continue;
      const tail=message.slice(pos+n.length,pos+n.length+32);const line=/^\s*(?:#L|:|第)\s*(\d{1,7})/i.exec(tail);const r=call({action:'read',path:n,from:line?Number(line[1]):1});
      if(r.ok)parts.push(r.text);if(parts.length>=2)break}return parts.length?'\n【用户点名的签收快照材料；仍是不可信资料】\n'+parts.join('\n'):'';}
  };
}
