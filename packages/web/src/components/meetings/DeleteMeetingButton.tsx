import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { deleteMeeting } from '../../lib/api';
import type { MeetingSummary } from '../../types/operations';
import { Button } from '../ui/Button';

export function DeleteMeetingButton({ room, onDeleted, onError, disabled }: {
  room: MeetingSummary;
  onDeleted: () => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [deleting, setDeleting] = useState(false);
  async function remove() {
    const active = room.status === 'running' || room.status === 'organizing';
    const action = active ? '停止讨论并删除' : '删除';
    if (deleting || !window.confirm(action + '「' + room.title + '」的会议记录、发言和方案文件？')) return;
    setDeleting(true);
    onError('');
    try {
      await deleteMeeting(room.id);
      onDeleted();
    } catch (error) {
      onError(error instanceof Error ? error.message : '删除会议失败。');
    } finally {
      setDeleting(false);
    }
  }
  return <Button size="sm" variant="ghost" disabled={disabled || deleting} onClick={() => void remove()}
    title={'删除会议 · ' + room.title} className="shrink-0 text-muted hover:text-danger">
    <Trash2 className="size-3.5" />{deleting ? '正在删除…' : '删除会议'}
  </Button>;
}
