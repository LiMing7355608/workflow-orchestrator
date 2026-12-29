import type { ChairReceiptNote } from '../../../../core/src/meeting-reading-visual';
import { ReadableReply } from '../ui/ReadableReply';
import './chair-receipt.css';
/** A private-to-meeting working note. It is not the customer-facing delivery. */
export function ChairReceipt({note,text}:{note:ChairReceiptNote;text:string}) {
  return <div className="chair-note" data-chair-receipt>
    <div className="chair-note-line"><span className="chair-note-route" aria-hidden="true"/>给主持人的回执</div>
    <dl><div><dt>建议</dt><dd>{note.suggestion}</dd></div>{note.reason&&<div><dt>原因</dt><dd>{note.reason}</dd></div>}
      {note.question&&<div><dt>待核对</dt><dd>{note.question}</dd></div>}</dl>
    <details><summary>查看成员原话</summary><ReadableReply text={text} previewAt={Infinity}/></details>
  </div>;
}
