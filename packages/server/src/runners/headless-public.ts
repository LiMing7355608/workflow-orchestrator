/** Gemini/Qwen JSONL -> the existing public Claude-shaped stream understood by core.
 * Unrecognized records, user echoes, tool I/O, reasoning and stderr never enter this adapter's log. */
import type { AgentRunRequest } from '@orchestrator/core';
import { cliFailureReason, publicCliFailure, type CliFailure } from './cli-failure.js';
import { geminiCliTokens } from '../token-usage.js';

export type HeadlessPlatform = 'gemini' | 'qwen';
const safeName = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_.:/-]{1,100}$/.test(v) ? v : undefined;
const record = (v:unknown): Record<string,unknown> => v && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : {};
export class HeadlessPublicStream {
  terminal?: {ok:true} | {ok:false;message:string};
  private buffer = '';
  private discarded = false;
  private providerHint?: CliFailure;
  private get label() { return this.platform === 'gemini' ? 'Gemini CLI' : 'Qwen Code'; }
  get failureHint(): string | undefined { return this.providerHint && publicCliFailure(this.providerHint, this.label); }
  private answer = '';
  private stopped = false;
  constructor(private readonly platform:HeadlessPlatform, private readonly emit:(line:string,progress:boolean)=>void,
    private readonly onUsage?: AgentRunRequest['onUsage'],private readonly reviewIdentity?:(model:string)=>void) {}
  private send(event:object, progress=true) {this.emit(JSON.stringify(event)+'\n',progress);}
  private fail(detail:string) {
    if(this.terminal?.ok===false) return;
    const message=this.label+'：'+detail;
    this.terminal={ok:false,message};this.stopped=true;
    this.send({type:'result',is_error:true,result:message},false);
  }
  push(chunk:string) {
    for(let start=0;start<chunk.length;) {
      const nl=chunk.indexOf('\n',start); const end=nl<0?chunk.length:nl;
      if(!this.discarded && this.buffer.length + end-start <= 8_388_608) this.buffer+=chunk.slice(start,end);
      else {this.discarded=true;this.buffer='';this.fail('单条输出超出大小限制。');}
      if(nl<0) break;
      this.finish(); start=nl+1;
    }
  }
  finish() {
    const line=this.buffer;this.buffer='';const skip=this.discarded;this.discarded=false;
    if(skip || !line.trim() || this.stopped) return;
    let raw:unknown;try{raw=JSON.parse(line);}catch{return;}
    const r=record(raw);
    if(this.reviewIdentity){
      const model=(v:unknown)=>{if(typeof v==='string'&&v.length<=256&&/^[A-Za-z0-9][A-Za-z0-9_.:/@+~-]*$/.test(v))this.reviewIdentity!(v);};
      // A selected model in argv is NOT a receipt. Only the native peer's identity
      // fields may attest a result; private reasoning/model output is never parsed.
      if(r.type==='system'&&['init','session_start'].includes(String(r.subtype))||r.type==='init')model(r.model);
      if(r.type==='assistant')model(record(r.message).model);
      if(r.type==='result')for(const id of Object.keys(record(r.modelUsage??record(r.stats).models)))model(id);
    }
    const status=(phase:string)=>this.send({type:'status',phase},phase==='tool_finished' || phase==='tool_failed');
    const begin=()=>{const session_id=safeName(r.session_id);if(session_id)this.send({type:'system',session_id},false);status('turn_start');};
    const tool=(v:unknown)=>{this.answer='';this.send({type:'assistant',message:{content:[{type:'tool_use',name:safeName(v)??'tool'}]}});};
    const update=(t:unknown)=>{if(typeof t!=='string'||!t)return;
      if(this.answer.length+t.length>8_388_608){this.fail('公开回复超出大小限制。');return;}
      this.answer+=t;this.send({type:'assistant',message:{content:[{type:'text',text:t}]}});};
    const end=(ok:boolean,stats:unknown,result?:unknown)=>{
      if(!ok){
        this.providerHint=cliFailureReason(r.error, r.errors_info, r.errors, r.result) ?? this.providerHint;
        if(this.failureHint){this.terminal={ok:false,message:this.failureHint};this.stopped=true;
          this.send({type:'result',is_error:true,result:this.failureHint},false);}
        else this.fail('CLI 返回执行失败，请在本机核对登录、权限和模型。');
        return;
      }
      const usage:Record<string,number>={};
      for(const key of ['input_tokens','output_tokens','total_tokens']){
        const n=record(stats)[key];if(typeof n==='number' && Number.isSafeInteger(n) && n>=0) usage[key]=n;
      }
      this.terminal={ok:true};this.stopped=true;
      this.send({type:'result',result:typeof result==='string' && result.trim()?result:this.answer,usage},false);
    };
    if(this.platform==='gemini') {
      if(r.type==='init')begin();
      else if(r.type==='message'&&r.role==='assistant' && r.thought!==true && r.thinking!==true)update(r.content);
      else if(r.type==='tool_use')tool(r.tool_name);
      else if(r.type==='tool_result')status(r.status==='error'?'tool_failed':'tool_finished');
      else if(r.type==='error'){
        if(r.severity==='error')this.providerHint=cliFailureReason(r.error,r.message) ?? this.providerHint;
        status('provider_notice');
      }
      else if(r.type==='result'){
        if (r.status === 'success' || r.status === 'error') {
          const tokens = geminiCliTokens(r.stats);
          const models = Object.keys(record(record(r.stats).models));
          if (Object.keys(tokens).length) this.onUsage?.({ key: 'turn', source: 'gemini', tokens,
            model: models.length === 1 ? safeName(models[0]) : undefined });
        }
        end(r.status==='success',r.stats);
      }
    } else {
      if(r.type==='assistant' && !r.parent_tool_use_id && (r.error || record(r.message).error || r.is_error === true)) {
        this.providerHint=cliFailureReason(r.error,record(r.message).error) ?? this.providerHint;return;
      }
      if(r.parent_tool_use_id) return; // nested calls are not top-level user-visible replies
      if(r.type==='system' && (r.subtype==='init'||r.subtype==='session_start'))begin();
      else if(r.type==='assistant' || r.type==='user'){
        const blocks=record(r.message).content;if(!Array.isArray(blocks))return;
        for(const val of blocks){const b=record(val);
          if(this.stopped) break;
          if(r.type==='assistant'&&b.type==='text'&&b.thought!==true&&b.thinking!==true)update(b.text);
          else if(r.type==='assistant'&&b.type==='tool_use')tool(b.name);
          else if(b.type==='tool_result')status(b.is_error===true?'tool_failed':'tool_finished');
        }
      } else if(r.type==='result')end(r.subtype==='success' && r.is_error!==true,r.usage,r.result);
    }
  }
}
