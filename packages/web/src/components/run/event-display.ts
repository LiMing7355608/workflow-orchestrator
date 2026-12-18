import { displayEvidence, eventToolLabel, toolOperation, toolSource, type ToolRecord } from '../../lib/tool-evidence';

const phases = {
  tool_completed: '工具已完成', tool_failed: '工具失败', tool_started: '工具开始', tool: '工具调用',
};

function toolPhase(event: ToolRecord) {
  return event.toolPhase === 'tool_completed' || event.toolPhase === 'tool_failed' ||
    event.toolPhase === 'tool_started' ? event.toolPhase : 'tool';
}

export function toolLabel(event: ToolRecord) {
  return phases[toolPhase(event)] + '：' + eventToolLabel(event);
}

export function toolSummary(event: ToolRecord) {
  const evidence = displayEvidence(event);
  return toolLabel(event) + (evidence ? ' · ' + (evidence.command ?? toolOperation[evidence.operation]) : '');
}

/** Search, DOM and clipboard use the same vetted fields. No raw command,
 * event.message, session ID, call ID, parameters or tool response. */
export function toolFields(event: ToolRecord) {
  const evidence = displayEvidence(event);
  if (!evidence) return [];
  const fields = [
    { label: '来源', value: toolSource[evidence.source] },
    { label: '操作', value: toolOperation[evidence.operation] },
  ];
  if (evidence.command) fields.push({ label: '指令前缀', value: evidence.command });
  if (evidence.resultSummary) fields.push({ label: '工具输出', value: evidence.resultSummary });
  if (evidence.exitCode !== undefined) fields.push({ label: '退出码', value: String(evidence.exitCode) });
  if (evidence.durationMs !== undefined) fields.push({ label: '工具耗时', value: evidence.durationMs + ' ms' });
  return fields;
}

const two = (n: number) => String(n).padStart(2, '0');

export function publicToolRecord(event: ToolRecord) {
  const phase = toolPhase(event);
  const evidence = displayEvidence(event);
  const label = toolLabel(event);
  const date = new Date(event.at);
  const knownTime = Number.isFinite(date.getTime());
  const iso = knownTime ? date.toISOString() : undefined;
  const clock = knownTime ? two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds()) : '时间未知';
  const stamp = knownTime ? date.getFullYear() + '/' + two(date.getMonth()+1) + '/' + two(date.getDate()) +
    ' ' + clock + '.' + String(date.getMilliseconds()).padStart(3, '0') : clock;
  const interval = (phase === 'tool_completed' || phase === 'tool_failed') &&
    Number.isSafeInteger(event.toolElapsedMs) && event.toolElapsedMs! >= 0 ? event.toolElapsedMs : undefined;
  const fields = toolFields(event);
  if (interval !== undefined && evidence?.durationMs === undefined) {
    fields.push({ label: '事件间隔', value: interval + ' ms' });
  }
  const copy = evidence ? [label, '事件时间：' + (iso ?? clock),
    ...fields.map(field => field.label + '：' + field.value),
  ].join('\n') : undefined;
  return {
    phase, label, evidence, fields, iso, clock, stamp, copy,
    hint: evidence && (evidence.command ?? toolOperation[evidence.operation]),
  };
}
