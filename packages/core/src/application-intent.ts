/**
 * A conservative suggestion for new runs. A user's explicit checkbox always wins.
 * Do not classify a past journal, SDK name, or discussion of an app as a new build.
 */
export function suggestsApplication(goal: string): boolean {
  const text = goal.normalize('NFKC').slice(0, 4000);
  if (/(?:仅|只|先|只需|仅需|只要|仅限)[^，。；\n]{0,16}(?:文档|报告|设计稿|方案|原型图|说明书)|(?:无需|不要|不必|暂不|不需要)[^，。；\n]{0,8}(?:开发|实现|运行|编码|编写|写代码|代码)|\b(?:docs?|documentation|design|report)\s+only\b|\b(?:no code|do not (?:build|implement))\b/i.test(text)) return false;
  for (const clause of text.split(/[，。；\n]/)) {
    if (/(?:文档|报告|设计稿|开发方案|白皮书|介绍|说明书|策划书|技术方案|需求分析|教程|手册)|\b(?:documentation|tutorial|readme|specification|report)\b/i.test(clause)) continue;
    if (/(?:开发|制作|做一|构建|搭建|生成|交付|实现|创建|编写|可运行|可启动)[^，。；\n]{0,60}(?:应用|小程序|软件|网站|网页|游戏|客户端|前后端|桌面程序|平台|app\b|web\s*应用)|\b(?:build|develop|implement|make|create|runnable|working)\b.{0,70}\b(?:app|application|website|game|webapp)\b/i.test(clause)) return true;
  }
  return false;
}

/** New interactive builds default to source, except when the user explicitly asks for documents only. */
export function sourceEnabledByDefault(goal: string): boolean {
  const text = goal.normalize('NFKC').slice(0, 4000).replace(/不仅|不只(?:是)?|不单(?:是)?/g, '');
  return !/(?:仅限|只需|仅需|只要|仅|只)(?:做|输出|提交|生成|需要|交付|编写|写|提供|修改|更新|优化|一份|的|本轮|[ \t]){0,6}(?:文档|报告|设计稿|方案|原型图|说明书|计划书)|(?:无需|不要|不必|暂不|不需要)[^，。；\n]{0,8}(?:开发|实现|编码|编写代码|写代码|代码)|\b(?:docs?|documentation|design|report)[-\s]+only\b|\b(?:no code|do not (?:build|implement|write code))\b/i.test(text);
}
