// Turn a run of consecutive Chinese inline items into a Markdown list. Avoid matching
// parentheses inside links/code or punctuation belonging to decimals, paths, and identifiers.
function splitNumbered(line: string): string {
  if (!/[\u3400-\u9fff]/u.test(line) || /https?:\/\/|www\.|[\\/\x60]|\[[^\]]*\]\(/i.test(line)) return line;
  const markers = [...line.matchAll(/(?:^|(?<=[\s：:；;。，、）\u3400-\u9fff]))([1-9]\d?)[)）][ \t]*/gu)];
  if (markers.length < 2 || markers.some((m, i) => Number(m[1]) !== i + 1)) return line;
  const head = line.slice(0, markers[0]!.index).trimEnd();
  const items = markers.map((m, i) => m[1] + '. ' + line.slice(m.index! + m[0].length, markers[i + 1]?.index ?? line.length).trim());
  return (head ? head + '\n\n' : '') + items.join('\n');
}

// Only reflow unstructured prose. Markdown, code, links and the saved text keep their original form.
export function readableReply(text: string): string {
  const value = text.replace(/\r\n/g, '\n').trim();
  if (value.includes('```') || value.includes('~~~')) return value;
  const numbered = value.split('\n').map(line => /^(?: {4}|\t|\s*[#>*|\-])/.test(line) ? line : splitNumbered(line)).join('\n');
  if (numbered !== value) return numbered;
  if (/(?:^|\n)\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|[>`~|])|\[.*?\]\(|`[^\n]*`/.test(value)) return value;

  return value.split(/\n\n+/).map((paragraph) => {
    if (paragraph.length < 165 || paragraph.includes('\n')) return paragraph;
    const source = /[①②③④⑤⑥⑦⑧⑨].*[①②③④⑤⑥⑦⑧⑨]/.test(paragraph)
      ? paragraph.replace(/\s*([①②③④⑤⑥⑦⑧⑨])/g, '\n\n$1 ') : paragraph;
    return source.split(/\n\n+/).map((section) => {
      const sentences = section.split(/(?<=[。！？])(?![”’」』）])|(?<=[.!?])(?=\s+[A-Z])/u);
      const blocks: string[] = [];
      let block = '';
      for (const sentence of sentences) {
        if (block.length >= 105) { blocks.push(block.trim()); block = ''; }
        block += sentence;
      }
      if (block.trim()) blocks.push(block.trim());
      return blocks.join('\n\n');
    }).join('\n\n');
  }).join('\n\n');
}
