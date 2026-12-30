// Inert native protocol peer: no network/provider/auth/project access.
const fs=require('node:fs');const [bin,flavor,marker,...args]=process.argv.slice(2);
const h=(s)=>s.split(' ').map(f=>'  '+f+(f==='--tools'?' <list> "" disables all tools':' <value>')).join('\n');
if(args.includes('--help')){
 console.log(h(bin==='qwen'?'--prompt --model --safe-mode --max-tool-calls --max-session-turns --approval-mode --exclude-tools --output-format':'--print --list-models --model --tools --strict-mcp-config --mcp-config --setting-sources --settings --permission-mode --no-session-persistence --max-turns --max-model-request-retries --output-format --reasoning-effort').replace(flavor==='unsupported'?'--safe-mode':'___','???'));process.exit();
}
if(args.includes('--list-models')){console.log(JSON.stringify({models:[{id:flavor==='missing'?'other-model':'model-v1',enabled:true,reasoning:{levels:[{id:'high'}]}}]}));process.exit();}
function flag(f,v){return args.includes(f)&&(v===undefined||args[args.indexOf(f)+1]===v);}
const locked=bin==='qwen'?flag('--safe-mode')&&flag('--max-tool-calls','0')&&flag('--max-session-turns','1')&&flag('--exclude-tools','agent,structured_output')&&flag('--approval-mode','default')&&process.env.QWEN_CODE_UNATTENDED_RETRY==='0':
 flag('--tools','')&&flag('--setting-sources','project')&&flag('--strict-mcp-config')&&JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config')+1],'utf8')).mcpServers&&JSON.parse(args[args.indexOf('--settings')+1]).disableAllHooks===true&&flag('--permission-mode','dont_ask')&&flag('--max-model-request-retries','0')&&flag('--no-session-persistence');
if(!locked||!flag('--model','model-v1')||args.includes('--resume'))process.exit(2);
let body='';process.stdin.setEncoding('utf8');process.stdin.on('data',t=>body+=t);process.stdin.on('end',()=>{
 if(!body.includes('SIGNED_MATERIAL')||body.includes('@private'))process.exit(3);
 fs.appendFileSync(marker,bin+'\n');const emit=x=>console.log(JSON.stringify(x));const model=flavor==='wrong'?'different-model':'model-v1';
 emit({type:'system',subtype:'init',session_id:'fresh-review',...(flavor==='no-id'?{}:{model})});
 if(flavor==='tool')emit({type:'assistant',message:{content:[{type:'tool_use',id:'t',name:'read'}]}});
 emit({type:'assistant',message:{...(flavor==='no-id'?{}:{model:flavor==='mixed'?'different-model':model}),content:[{type:'thinking',thinking:'HIDDEN'},{type:'text',text:'PUBLIC'}]}});
 emit({type:'result',subtype:'success',result:'PUBLIC',usage:{input_tokens:3,output_tokens:1}});
});
