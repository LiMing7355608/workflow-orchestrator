// Only reflow unstructured prose. Markdown, code, links and the saved text keep their original form.
export function readableReply(text: string): string {
  const value = text.replace(/\r\n/g, '\n').trim();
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
