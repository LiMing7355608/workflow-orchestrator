/** Only UTF-8 plaintext is submitted: no parser invocation, disk paths or uploads. */
export async function readRunSpec(file: File): Promise<string> {
  if (!/\.(md|txt)$/i.test(file.name)) throw new Error('仅支持 UTF-8 的 .md 或 .txt 规格文件');
  if (file.size > 96 * 1024) throw new Error('单份规格请控制在 96 KiB 内');
  let content: string;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
  catch { throw new Error('无法读取 UTF-8 文本'); }
  if (!content.trim() || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(content)) throw new Error('文件为空或包含非文本内容');
  return content;
}
export function composeRunGoal(text: string, specs: readonly { file: { name: string }; content: string }[]): string {
  return [text.trim(), ...specs.map(({ file, content }) => '规格文件：' + file.name + '\n' + content)].filter(Boolean).join('\n\n');
}
