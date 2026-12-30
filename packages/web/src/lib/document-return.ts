// A single, tab-local round trip to the meeting. No storage, text, account data, or last-read history.
type Position={key:string;section:number;offset:number;expanded:number[]};
let pending:Position|undefined;
export function rememberReaderPosition(key:string|undefined,section:number,offset:number,expanded:number[]=[]){
  pending=key&&Number.isSafeInteger(section)&&section>=0&&Number.isFinite(offset)?{key,section,offset,expanded:expanded.filter(i=>Number.isSafeInteger(i)&&i>=0).slice(0,160)}:undefined;
}
export function takeReaderPosition(key:string|undefined):Position|undefined{
  const p=pending;pending=undefined;return p&&p.key===key?p:undefined;
}
