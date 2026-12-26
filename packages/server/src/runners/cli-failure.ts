/** Project only a closed set of provider error reasons. Raw text can contain credentials,
 * tool output or the original prompt: never return, log, or store any part of it. Call only
 * for failure envelopes, never search normal stdout or successful assistant replies. */
export type CliFailure = 'auth' | 'permission' | 'quota' | 'limited' | 'model' | 'network' | 'service';
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const statusReason = (status: number): CliFailure | undefined =>
  status === 401 ? 'auth' : status === 403 ? 'permission' : status === 402 ? 'quota' :
    status === 429 ? 'limited' : status === 408 || status === 504 ? 'network' :
    status >= 500 && status <= 599 ? 'service' : undefined;

export function cliFailureReason(...fields: unknown[]): CliFailure | undefined {
  // Limit work independently of untrusted error size/shape. Do not inspect arbitrary metadata,
  // response bodies, tool arguments, tracebacks or user conversation.
  const queue: [unknown, number][] = fields.slice(0, 12).map(value => [value, 0]);
  const texts: string[] = [], statuses: number[] = [];
  for (let i = 0; i < queue.length && i < 48; i++) {
    const [value, depth] = queue[i]!;
    if (typeof value === 'string') { texts.push(value.slice(0, 1400)); continue; }
    if (!value || depth >= 4) continue;
    if (Array.isArray(value)) { for (const v of value.slice(0, 6)) queue.push([v, depth + 1]); continue; }
    const r = record(value); if (!r) continue;
    for (const k of ['status', 'statusCode', 'http_status_code', 'code']) {
      const v = r[k];
      if ((typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && /^[45]\d\d$/.test(v)))
        statuses.push(Number(v));
    }
    for (const k of ['type','name']) {
      if (r[k] === 'FatalAuthenticationError' || r[k] === 'AuthenticationError' || r[k] === 'APIKeyMissingError')
        texts.push('authentication_required');
    }
    for (const k of ['code','type','name','category','message','details','error','data'])
      if (r[k] !== undefined) queue.push([r[k], depth + 1]);
  }
  const signals = texts.join('\n');
  const explicitQuota = /insufficient[_ ](?:quota|balance|credits)|(?:quota|credits?)[_ ](?:exhausted|exceeded)|out of credits|额度(?:已用完|不足)|余额不足/i.test(signals);
  for (const status of statuses) {
    const reason = statusReason(status);
    if (reason) return reason === 'limited' && explicitQuota ? 'quota' : reason;
  }
  const status = signals.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?[\s_:=-]+|status(?:Code)?["'\s:=_-]+)([45]\d\d)\b/i);
  const reason = status && statusReason(Number(status[1]));
  if (reason) return reason === 'limited' && explicitQuota ? 'quota' : reason;
  if (/\b(?:permission[_ ]denied|access[_ ]denied|forbidden|insufficient[_ ]permissions?)\b|权限不足/i.test(signals)) return 'permission';
  if (/\b(?:auth_expired|authentication[_ ](?:required|failed|error)|unauthenticated|unauthori[sz]ed|invalid[_ ](?:token|api[_ ]key)|token[_ ]expired|expired[_ ]token|not (?:logged|signed) in)\b|请先登录|登录(?:已)?过期/i.test(signals)) return 'auth';
  if (explicitQuota) return 'quota';
  if (/\b(?:rate[_ ]limit(?:ed|ing|_error)?|too[_ ]many[_ ]requests|resource_exhausted)\b|触发限流/i.test(signals)) return 'limited';
  if (/\b(?:model[_ ]not[_ ]found|unknown[_ ]model|unsupported[_ ]model)\b/i.test(signals)) return 'model';
  if (/\b(?:econnreset|econnrefused|etimedout|enotfound|eai_again|fetch failed|network[_ ]error)\b/i.test(signals)) return 'network';
  if (/\b(?:service[_ ]unavailable|internal[_ ]server[_ ]error|overloaded[_ ]error)\b/i.test(signals)) return 'service';
  return undefined;
}

export function publicCliFailure(reason: CliFailure, label: string): string {
  if (reason === 'auth') return label === 'CodeBuddy'
    ? 'CodeBuddy：登录已失效或尚未登录。请在本机终端运行 codebuddy，输入 /login；完成后再点「测试调用」。'
    : label + '：身份验证未通过。请检查此客户端的登录或凭据，再点「测试调用」。';
  const details: Record<Exclude<CliFailure, 'auth'>, string> = {
    permission: '当前账号没有所需权限，请检查模型访问权限。',
    quota: '服务端报告余额或额度不足，请检查当前账号的用量。',
    limited: '服务端限制了本次请求，请稍后再试；这不一定是余额不足。',
    model: '当前模型不可用，请核对所选模型和账号的可用目录。',
    network: '无法连通模型服务或连接超时，请检查网络和代理。',
    service: '模型服务暂不可用，请稍后再试。',
  };
  return label + '：' + details[reason];
}
