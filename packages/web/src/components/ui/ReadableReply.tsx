import { useMemo } from 'react';
import { readableReply } from '../../lib/readable-reply';
import { MarkdownText } from './MarkdownDocument';

export function ReadableReply({ text, previewAt = 760, action = '阅读全文' }: { text: string; previewAt?: number; action?: string }) {
  const document = useMemo(() => readableReply(text), [text]);
  if (text.length <= previewAt) return <MarkdownText text={document} />;
  const lead = document.split(/\n\s*\n/).find((line) => line.trim() && !/^\s*(?:#|~~~|```|\|)/.test(line)) ?? '';
  const preview = lead.replace(/^\s*(?:[-*+]\s+|[>]+\s*)/, '').replaceAll('**', '').trim();
  return <details className="reply-disclosure">
    <summary>
      <span className="reply-disclosure-label">{action}</span>
      {preview && <span className="reply-preview">{preview.slice(0, 180)}{preview.length > 180 ? '…' : ''}</span>}
    </summary>
    <div className="reply-content"><MarkdownText text={document} /></div>
  </details>;
}
