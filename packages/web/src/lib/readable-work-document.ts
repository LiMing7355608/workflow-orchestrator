import { readableReply } from './readable-reply';

// Reflow prose only: preserve inline code, URLs, Markdown links and fenced/indented examples.
function inlineItems(line: string): string {
  if (!/[\u3400-\u9fff]/u.test(line) || /^(?:\s*[-*+#>|]| {4}|\t|\s*\d+\.\s)/.test(line)) return line;
  const masked = line.replace(/(`+)(.*?)\1|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g, s=>'~'.repeat(s.length));
  const markers = [...masked.matchAll(/(?:^|(?<=[\s：:；;。]))([1-9]\d?)[)）][ \t]*/gu)];
  if (markers.length < 2 || markers.some((m,i)=>Number(m[1])!==i+1)) return line;
  const head = line.slice(0,markers[0]!.index).trimEnd();
  const items = markers.map((m,i)=> m[1]+'. '+line.slice(m.index!+m[0].length,markers[i+1]?.index ?? line.length).trim());
  return (head ? head+'\n\n' : '') + items.join('\n');
}

export function readableWorkDocument(text: string) {
  let fence = '';
  const lines = text.replace(/\r\n/g,'\n').split('\n').map(line=>{
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (marker && marker[0]===fence[0] && marker.length>=fence.length && line.trim()===marker) fence=''; return line; }
    if (marker) {fence=marker; return line;}
    return inlineItems(line);
  });
  return readableReply(lines.join('\n'));
}
