import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { deleteMeeting } from '../../lib/api';
import type { MeetingSummary } from '../../types/operations';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/Workspace';

export function DeleteMeetingButton({ room, onDeleted, onError, disabled }: {
  room: MeetingSummary;
  onDeleted: () => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const active = room.status === 'running' || room.status === 'organizing';
  async function remove() {
    if (deleting) return;
    setDeleting(true);
    onError('');
    try {
      await deleteMeeting(room.id);
      setConfirm(false);
      onDeleted();
    } catch (error) {
      onError(error instanceof Error ? error.message : '删除会议失败。');
      setConfirm(false);
    } finally {
      setDeleting(false);
    }
  }
  return <><Button size="sm" variant="ghost" disabled={disabled || deleting} onClick={() => setConfirm(true)}
    title={'删除会议 · ' + room.title} className="shrink-0 text-muted hover:text-danger">
    <Trash2 className="size-3.5" />{deleting ? '正在删除…' : '删除会议'}
  </Button>
    <ConfirmDialog open={confirm} title="删除会议" action={active ? '停止并删除' : '删除会议'} busy={deleting}
      onCancel={() => setConfirm(false)} onConfirm={() => void remove()}>
      将删除「{room.title}」的会议记录、发言和方案文件。
    </ConfirmDialog>
  </>;
}
