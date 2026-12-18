// Local Pi RPC protocol double. No network, models, auth or dependency on an installed CLI.
const fs = require('node:fs');
const readline = require('node:readline');
const path = require('node:path');
const mode = fs.readFileSync(path.join(process.cwd(), 'scenario'), 'utf8');
const log = (s) => fs.appendFileSync('trace.jsonl',JSON.stringify(s)+'\n');
log({argv:process.argv.slice(2)});
const one = {provider:'first',id:'family/model',name:'Identical label'};
const two = {provider:'second',id:'family/model',name:'Identical label'};
let model=two, level='low';
const out=f=>process.stdout.write(JSON.stringify(f)+'\n');
readline.createInterface({input:process.stdin}).on('line',raw=>{
  const c=JSON.parse(raw); log({type:c.type,provider:c.provider,modelId:c.modelId,level:c.level});
  const ack=data=>out({type:'response',id:c.id,command:c.type,success:true,data});
  switch (c.type) {
    case 'get_available_models': return ack({models:[two,one,one]});
    case 'get_state': return ack({model,thinkingLevel:level});
    case 'set_model': if (mode!=='wrong-model') model=c.provider==='first'&&c.modelId===one.id?one:two; return ack(model);
    case 'get_available_thinking_levels': return ack({levels:['off','low','high']});
    case 'set_thinking_level': if(mode!=='wrong-level') level=c.level; return ack();
    case 'abort': return ack();
    case 'prompt':
      if (mode==='handled') return ack({disposition:'handled'});
      if(mode==='hang') {ack({disposition:'started'});return;}
      if(mode==='private-only'){
        ack({disposition:'started'});
        // Private or unknown activity must not perpetually postpone the public quiet status.
        const id=setInterval(()=>out({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'PRIVATE'}}),15);
        setTimeout(()=>{
          clearInterval(id);
          out({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'公开答复'}});
          out({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'公开答复'}]}});
          out({type:'agent_settled',aborted:false});
        },2400); return;
      }
      out({type:'agent_start'});
      out({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'SECRET_THOUGHT'}});
      out({type:'tool_execution_start',toolName:'read',toolCallId:'call-1',args:{path:'/SECRET_INPUT'}});
      out({type:'tool_execution_end',toolName:'read',toolCallId:'call-1',result:{content:[{type:'text',text:'SECRET_RESULT'}]},isError:false});
      out({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'not final'}]}});
      out({type:'agent_end',willRetry:true});
      setTimeout(()=>{
        out({type:'agent_start'});
        out({type:'message_end',message:{role:'assistant',stopReason:mode==='failed'?'error':'stop',
          content:[{type:'thinking',thinking:'SECRET_REASON'},{type:'text',text:'最终结果'}],usage:{input:1,output:2,totalTokens:3,apiKey:'SECRET_USAGE'}}});
        out({type:'agent_settled',aborted:false});
        ack({disposition:'started'});
      },5); return;
  }
});
