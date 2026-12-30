/** Only the review-specific, server-authorized transports are allowed manual
 * exact IDs. Never relax normal run roles or a native directory-backed reviewer. */
export const reviewDepths=['minimal','low','medium','high','xhigh','max'] as const;
export type ExplicitReviewTransport='qwen-review'|'qoder-review'|'gemini-review';
export function explicitReviewTransport(transport?:string):ExplicitReviewTransport|undefined{
  return transport==='qwen-review'||transport==='qoder-review'||transport==='gemini-review'?transport:undefined;
}
export function explicitReviewSelectionError(t:ExplicitReviewTransport,model:string,effort?:string){
  if(!model)return '请输入客户端支持的精确模型 ID。';
  if(!/^[A-Za-z0-9][A-Za-z0-9._:/@+~-]{0,255}$/.test(model)||/^(?:auto(?:matic)?|default|inherit|latest|performance|ultimate|expert|fast)$/i.test(model))
    return '请选择精确模型 ID，不使用自动或默认模型。';
  if(t==='gemini-review'&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(model)||/^(?:auto|default|pro|flash|latest)(?:-|$)/i.test(model)))
    return 'Gemini 仅支持固定模型 ID，不使用自动路由。';
  if(effort&&(t!=='qoder-review'||!reviewDepths.some(level=>level===effort)))return '请重新选择可核验的档位。';
}
