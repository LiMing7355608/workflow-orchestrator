import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { modelPresentation, modelConnection } from '../src/lib/model-presentation';
import { modelArtwork } from '../src/lib/model-artwork';
import { ModelMark, ModelDisplay, ClientSource } from '../src/components/agents/ModelIdentity';

it.each([
  ['opencode-go/grok-4.7','Grok 4.7','grok','grok-official-product-icon.png'],
  ['xai/grok-4.7-fast','Grok 4.7 Fast','grok','grok-official-product-icon.png'],
  ['["endpoint-x","grok-4.7"]','Grok 4.7','grok','grok-official-product-icon.png'],
  ['xai/grok-code-fast-1','Grok Code Fast 1','grok','grok-official-product-icon.png'],
  ['opencode/hy4flash-free','HY 4 Flash Free','hy','hy-official-logo.svg'],
  ['tencent/hy4.1-flash','HY 4.1 Flash','hy','hy-official-logo.svg'],
  ['tencent/hunyuan-a13b-instruct','Hunyuan A13b Instruct','hy','hy-official-logo.svg'],
  ['mistral/mistral-large-2512','Mistral Large 2512','mistral','mistral-official-gradient-icon.png'],
  ['mistral/devstral-2512','Devstral 2512','mistral','mistral-official-gradient-icon.png'],
  ['mistral/ministral-8b-latest','Ministral 8b Latest','mistral','mistral-official-gradient-icon.png'],
  ['meta-llama/llama-4-scout-17b-16e-instruct','Llama 4 Scout 17b 16e Instruct','llama','meta-models-profile.png'],
] as const)('recognizes only explicit model spelling %s, preserving its receipt',(raw,name,family,asset)=>{
  const identity=modelPresentation(raw);
  expect(identity).toMatchObject({raw,name,family});
  expect(modelArtwork(identity)).toMatchObject({src:'/model-marks/'+asset,kind:family==='llama'?'official-manufacturer':'official-family'});
  const html=renderToStaticMarkup(<><ModelMark raw={raw}/><ModelDisplay raw={raw}/><ClientSource agentId="opencode" label={modelConnection(raw,'OpenCode')}/></>);
  expect(html).toContain(name);
  expect(html).toContain('/model-marks/'+asset);
  expect(html).toContain('/logos/opencode.svg');
  expect(html).toContain('data-model-variant="identity"');
});

it.each(['xai/auto','grok','grok-custom','grok-build','opencode-go/flash','hy-custom','hy4example','mistral/vibe','mistral-vibe','llama-unknown','default','https://bad/grok-4.7'])(
  'does not guess a model brand through a provider, CLI or ambiguous alias: %s',raw=>{
    expect(modelPresentation(raw)).toMatchObject({family:'unknown',raw});
    expect(modelArtwork(modelPresentation(raw))).toBeUndefined();
  });

it('retains actual Grok product identity on decorative watermarks; Mistral brand guide does not permit that treatment',()=>{
  const grok=renderToStaticMarkup(<ModelMark raw="opencode-go/grok-4.7" variant="watermark"/>);
  expect(grok).toContain('data-model-variant="watermark"');
  expect(grok).toContain('/model-marks/grok-official-product-icon.png');
  const mistral=renderToStaticMarkup(<ModelMark raw="mistral/devstral-2512" variant="watermark"/>);
  expect(mistral).toContain('data-model-mark="local-identifier"');
  expect(mistral).not.toContain('/model-marks/mistral-official-gradient-icon.png');
  expect(mistral).toContain('>MI<');
});

it.each([
  ['grok-official-product-icon.png','bca19b268b0d98ec419c55a0a7cde8d2cfb0ac7fd5f7e1884b016ab4d513b037'],
  ['hy-official-logo.svg','564d1900032b018e8ffb4760608aa913a30d5a1717a6c1e72472395dfdd47e71'],
  ['mistral-official-gradient-icon.png','e3426d84d7b2665ea6842aa39c62d25c11c046ce0a1ebd5faabf4683df5199ba'],
] as const)('keeps the exact official original asset bytes: %s',(file,sha)=>{
  const bytes=readFileSync(new URL('../public/model-marks/'+file,import.meta.url));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha);
});
