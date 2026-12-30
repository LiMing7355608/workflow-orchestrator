import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { modelPresentation, modelConnection } from '../src/lib/model-presentation';
import { modelArtwork } from '../src/lib/model-artwork';
import { ClientSource, ModelMark, ModelDisplay } from '../src/components/agents/ModelIdentity';
import { MonitorAgents } from '../src/components/monitor/MonitorAgents';
import type { MonitorAgent } from '../src/components/monitor/monitor-data';
import { MeetingMembers } from '../src/components/meetings/MeetingWorkspacePanels';
import type { MeetingView, AgentInterval } from '../src/types/operations';

const models = [
  ['opencode-go/gpt-6-luna', 'GPT-6 Luna', 'gpt', 'GPT', 'opencode-go'],
  ['opencode-go/minimax-m4', 'MiniMax M4', 'minimax', 'MX', 'opencode-go'],
  ['opencode/muse-ember-1.1-free', 'Muse Ember 1.1 Free', 'muse', 'ME', 'opencode'],
  ['opencode-go/deepseek-v4.1-flash-fast', 'DeepSeek V4.1 Flash Fast', 'deepseek', 'DS', 'opencode-go'],
  ['["deepseek-official","deepseek-v4-flash"]', 'DeepSeek V4 Flash', 'deepseek', 'DS', 'deepseek-official'],
] as const;

it.each(models)('presents exact explicit model-family ID %s without changing it', (raw,name,family,monogram,qualifier) => {
  expect(modelPresentation(raw)).toMatchObject({raw,name,family,monogram,qualifier});
  const html=renderToStaticMarkup(<><ModelMark raw={raw}/><ModelDisplay raw={raw}/></>);
  expect(html).toContain('data-model-family="'+family+'"');
  expect(html).toContain(name);
  expect(html).toContain('model-mark-fallback');
  expect(html).toContain('模型 ID：');
  if(family==='deepseek') expect(html).toContain('/model-marks/deepseek-official-icon.svg');
  else expect(html).not.toContain('/logos/');
  expect(html).not.toContain('/logos/opencode.svg');
});

it('uses the same official white OpenAI Blossom for every GPT variant without changing exact model names or raw IDs', () => {
  const gpts=['gpt-6-luna','gpt-6-astra','gpt-6-sol','gpt-6.1-sol','gpt-6.1-terra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.3-astra','gpt-5.6-sol','gpt-6-luna-unverified'];
  const names=new Set<string>();
  for(const id of gpts) {
    const raw='opencode-go/'+id;
    const model=modelPresentation(raw); names.add(model.name);
    expect(model.raw).toBe(raw);
    expect(modelArtwork(model)).toMatchObject({src:'/model-marks/openai-blossom-white.svg',kind:'official-family'});
    const html=renderToStaticMarkup(<><ModelMark raw={raw}/><ModelDisplay raw={raw}/></>);
    expect(html).toContain('data-model-mark="official-family"');
    expect(html).not.toContain('/model-marks/'+id+'.png');
    expect(html).toContain(model.name);
  }
  expect(names.size).toBe(gpts.length);
});

it.each([
  ['opencode-go/deepseek-v4.1-flash','deepseek-official-icon.svg'],
  ['gateway/kimi-k3.1','kimi-official-k-light.svg'],
  ['gateway/qwen3.5','qwen-official-icon.svg'],
  ['gateway/glm-5.4','glm-official-logo.svg'],
  ['anthropic/claude-sonnet-4-6','claude-official-spark.svg'],
  ['google/gemini-helium','gemini-official-brand.svg'],
])('uses verified original product-family artwork for %s',(id,asset)=>{
  expect(modelArtwork(modelPresentation(id))).toMatchObject({src:'/model-marks/'+asset,kind:'official-family'});
  const html=renderToStaticMarkup(<ModelMark raw={id}/>);
  expect(html).toContain('data-model-mark="official-family"');
  expect(html).toContain('/model-marks/'+asset);
});

it.each([
  ['opencode/muse-ember-1.1-free','meta-models-profile.png','Meta'],
  ['gateway/minimax-m4','minimax-models-profile.jpg','MiniMax'],
])('shows authentic public manufacturer identification, not a fictitious model logo, for %s',(id,asset,company)=>{
  expect(modelArtwork(modelPresentation(id))).toMatchObject({src:'/model-marks/'+asset,kind:'official-manufacturer'});
  const html=renderToStaticMarkup(<ModelMark raw={id}/>);
  expect(html).toContain('data-model-mark="official-manufacturer"');
  expect(html).toContain(company+' 官方组织公开头像');
  expect(html).toContain('/model-marks/'+asset);
  expect(html).not.toContain('/logos/');
});

it.each(['opencode-go/flash','openai/shortcut','https://example.com/gpt-6-luna','../gpt-6-luna','hy4custom',undefined])('never assigns an official logo for an unidentified or uncatalogued family: %s',(id)=>{
  expect(modelArtwork(modelPresentation(id))).toBeUndefined();
  expect(renderToStaticMarkup(<ModelMark raw={id}/>)).toContain('data-model-mark="local-identifier"');
});

it('keeps connections distinct while recognizing a name shared by two endpoints', () => {
  const a='["endpoint-a","gpt-6-luna"]',b='gateway/gpt-6-luna';
  expect(modelPresentation(a).name).toBe(modelPresentation(b).name);
  expect(modelConnection(a,'OpenCode')).toBe('OpenCode · endpoint-a');
  expect(modelConnection(b,'OpenCode')).toBe('OpenCode · gateway');
  expect(modelPresentation(a).raw).toBe(a);
  expect(modelPresentation(b).raw).toBe(b);
  expect(modelConnection('opencode/gpt-6-luna','OpenCode')).toBe('OpenCode');
});

it.each(['opencode-go/flash','minimax-custom','Claude','auto','http://model.com/gpt-6-luna','["gateway",99]','deepseekx-v4.1','openai/shortcut'])('does not infer a model or provider from a bare/ambiguous alias: %s',(raw)=>{
  expect(modelPresentation(raw)).toMatchObject({name:raw,raw,family:'unknown',monogram:''});
  expect(modelConnection(raw,'Codex CLI')).toBe('Codex CLI');
});
it('retains an unknown qualified receipt, and labels absent receipts honestly',()=>{
  expect(modelPresentation('["other","reasoner"]')).toMatchObject({
    name:'other / reasoner',family:'unknown',raw:'["other","reasoner"]',
  });
  expect(modelPresentation(undefined)).toEqual({name:'模型未记录',title:'模型未记录',family:'unknown',monogram:''});
  expect(modelPresentation('   ','模型未回报').name).toBe('模型未回报');
});

it('displays distinct model names and marks on cards for one CLI without hiding raw IDs',()=>{
  const agents:MonitorAgent[]=models.slice(0,4).map(([model],i)=>({
    id:'identity-'+i,agentId:'opencode',brand:'amber',label:'OpenCode',state:'pending',calls:[],tasks:[],model,
  }));
  const html=renderToStaticMarkup(<MonitorAgents agents={agents} coordinationCalls={[]} now={0}
    onTask={()=>{}} onCall={()=>{}} onOpen={()=>{}}/>);
  for(const [raw,name,family] of models.slice(0,4)){
    expect(html).toContain(name);
    expect(html).toContain('data-model-family="'+family+'"');
    expect(html).toContain(raw);
  }
  expect(html.match(/src="\/logos\/opencode\.svg"/g)).toHaveLength(4);
  expect(html).toContain('data-client-mark="catalogue"');
});

it.each([
  ['opencode','OpenCode','opencode.svg'],
  ['codex','Codex CLI','codex.svg'],
  ['dsh-acp','DeepSeek Harness','dsh.svg'],
  ['workbuddy','CodeBuddy CLI','workbuddy.svg'],
  ['codebuddy','CodeBuddy CLI','workbuddy.svg'],
])('displays the exact bundled CLI mark for %s independently of model IDs',(id,label,asset)=>{
  const html=renderToStaticMarkup(<><ModelMark raw="opencode-go/gpt-6-luna"/><ClientSource agentId={id} label={label}/></>);
  expect(html).toContain('/model-marks/openai-blossom-white.svg');
  expect(html).toContain('/logos/'+asset);
  expect(html).toContain('data-client-mark="catalogue"');
  expect(html).toContain(label);
});
it.each(['api:custom','unknown','opencode-go','gpt-6-luna',undefined])('never guesses the source icon from an API, model or missing client: %s',agentId=>{
  const html=renderToStaticMarkup(<ClientSource agentId={agentId} label="OpenCode · actual-api"/>);
  expect(html).toContain('data-client-mark="neutral"');
  expect(html).toContain('OpenCode · actual-api');
  expect(html).not.toContain('/logos/');
  expect(html).not.toContain('/model-marks/');
});

it('puts the exact active task above source without mixing client identity into the heading', () => {
  const raw='["actual-endpoint","gpt-6-luna"]';
  const model:MonitorAgent={id:'active',agentId:'dsh-acp',brand:'indigo',label:'DeepSeek Harness',roleLabel:'数据迁移',
    model:raw,state:'running',calls:[],reasoning:{mode:'fixed',level:'high',label:'高'},
    tasks:[{id:'n',title:'建立文档索引并核对全量记录与恢复路径',type:'实现',agentId:'dsh-acp',
      agentLabel:'DeepSeek Harness',dependencies:[],state:'running',statusLabel:'运行中',model:raw}]};
  const html=renderToStaticMarkup(<MonitorAgents fleetCompact agents={[model]} confirmedActive={new Set(['n'])}
    coordinationCalls={[]} now={0} onTask={()=>{}} onCall={()=>{}} onOpen={()=>{}}/>);
  const heading=html.slice(html.indexOf('<span class="monitor-agent-identity">'),html.indexOf('class="monitor-status"'));
  expect(heading).toContain('数据迁移');expect(heading).toContain('GPT-6 Luna');
  expect(heading).not.toContain('DeepSeek Harness');expect(heading).not.toContain('>actual-endpoint<');
  const job=html.indexOf('class="monitor-current-task-title"');
  const source=html.indexOf('data-model-source="true"');
  expect(job).toBeGreaterThan(0);expect(source).toBeGreaterThan(job);
  expect(html).toContain('建立文档索引并核对全量记录与恢复路径');
  expect(html).toContain('DeepSeek Harness · actual-endpoint');
  expect(html.slice(source)).toContain('/logos/dsh.svg');
  expect(heading).not.toContain('/logos/dsh.svg');
  expect(html).toContain('思考 高');
});

it('role cards distinguish reported models from present-day role settings and keep full ID in details',()=>{
  const room={host:{agentId:'opencode',model:models[0][0]},status:'running',roles:[
    {name:'架构师',agentId:'opencode',model:models[1][0],responsibility:'配置值',prompt:''},
    {name:'审查员',agentId:'opencode',model:models[2][0],responsibility:'配置值',prompt:''},
  ]} as MeetingView;
  const interval={id:'a',runId:'r',runTitle:'task',role:'meeting',agentId:'opencode',agentLabel:'OpenCode',
    lane:'架构师',title:'评估方案',status:'completed',startedAt:'2026-12-01T00:00:00Z',finishedAt:'2026-12-01T00:00:01Z',
    model:models[3][0],description:''} as AgentInterval;
  const html=renderToStaticMarkup(<MeetingMembers room={room} agents={[]} intervals={[interval,{...interval,id:'b',lane:'审查员',model:undefined}]} selected={null} onSelect={()=>{}}/>);
  expect(html).toContain('GPT-6 Luna');
  expect(html).toContain('DeepSeek V4.1 Flash Fast');
  expect(html).toContain('模型未回报');
  expect(html).toContain('<code>'+models[3][0]+'</code>');
  expect(html).not.toContain('MiniMax M4');
  expect(html).not.toContain('Muse Ember 1.1 Free');
});

it.each([
  ['opencode-go/claude-haiku-5-5','Claude Haiku 5.5'],
  ['anthropic/claude-sonnet-4-6','Claude Sonnet 4.6'],
  ['anthropic/claude-haiku-4-5-20251001','Claude Haiku 4.5 20251001'],
  ['gateway/claude-sonnet-4-20250514','Claude Sonnet 4 20250514'],
  ['opencode-go/claude-haiku-5.5','Claude Haiku 5.5'],
  ['["opencode-go","claude-haiku-5-5"]','Claude Haiku 5.5'],
  ['opencode-go/haiku','opencode-go/haiku'],
  ['local/alias-5-5','local/alias-5-5'],
  ['opencode-go/deepseek-v4.1-flash','DeepSeek V4.1 Flash'],
  ['opencode-go/kimi-k3.2-flash','Kimi K3.2 Flash'],
  ['opencode-go/glm-5.3-flash','GLM-5.3 Flash'],
  ['opencode-go/minimax-m3.1-flash','MiniMax M3.1 Flash'],
  ['gpt-6.2-sol','GPT-6.2 Sol'],
])('renders the receipt %s without mutating it or treating a dated snapshot as a minor version',(raw,label)=>{
  const result=modelPresentation(raw);expect(result.name).toBe(label);expect(result.raw).toBe(raw);expect(result.title).toContain(raw);
});
