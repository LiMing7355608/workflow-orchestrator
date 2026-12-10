import { useMemo } from 'react';
import { readableWorkDocument } from '../../lib/readable-work-document';
import { MarkdownText } from '../ui/MarkdownDocument';

export function WorkDocumentPreview({text}: {text:string}) {
  const formatted = useMemo(()=>readableWorkDocument(text),[text]);
  if(text.length <= 220 && formatted.split('\n').length <= 4) return <MarkdownText text={formatted} className="min-w-0 [overflow-wrap:anywhere]" />;
  const first = formatted.split('\n').find(s=>s.trim())?.replace(/^\s*#{1,6}\s+/,'') ?? '';
  return <details className="reply-disclosure min-w-0" data-work-document="preview">
    <summary><span className="reply-disclosure-label">展开全文</span>
      <span className="reply-preview">{first.slice(0,96)}{first.length>96 ? '…' : ''}</span></summary>
    <div className="reply-content min-w-0 [overflow-wrap:anywhere]"><MarkdownText text={formatted} /></div>
  </details>;
}
