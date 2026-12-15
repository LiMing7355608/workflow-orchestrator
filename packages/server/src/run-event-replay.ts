import { randomUUID } from 'node:crypto';

type Frame = { seq: number; bytes: number; wire: string; runId?: string };

/** Process-local delivery cursor; the journal remains the durable source of truth. */
export class RunEventReplay {
  private readonly epoch = randomUUID();
  private frames: Frame[] = [];
  private bytes = 0;
  private sequence = 0;
  // Only capacity eviction creates an unrecoverable gap. A deleted run's old
  // sequence numbers remain valid cursors, even when they were at the front.
  private evictedThrough = 0;

  constructor(private readonly maxFrames = 1024, private readonly maxBytes = 4 * 1024 * 1024) {}

  private encode(seq: number, payload: unknown): string {
    return 'id: ' + this.epoch + ':' + seq + '\ndata: ' + JSON.stringify(payload) + '\n\n';
  }

  private reset(): string {
    return this.encode(this.sequence, { runId: '', reset: true, reconnected: true });
  }

  append(payload: unknown, runId?: string): string {
    const seq = ++this.sequence;
    const wire = this.encode(seq, payload);
    const bytes = Buffer.byteLength(wire);
    if (bytes > this.maxBytes) {
      // A frame that cannot be replayed must not enter the live write queue
      // either. Both live and reconnecting clients refresh from durable state.
      this.frames = [];
      this.bytes = 0;
      this.evictedThrough = seq;
      return this.reset();
    }
    this.frames.push({ seq, bytes, wire, runId });
    this.bytes += bytes;
    while (this.frames.length && (this.frames.length > this.maxFrames || this.bytes > this.maxBytes)) {
      const removed = this.frames.shift()!;
      this.evictedThrough = removed.seq;
      this.bytes -= removed.bytes;
    }
    return wire;
  }

  /** Remove old payloads without renumbering other runs or moving the watermark. */
  forgetRun(runId: string): void {
    this.frames = this.frames.filter(frame => {
      if (frame.runId !== runId) return true;
      this.bytes -= frame.bytes;
      return false;
    });
  }

  resume(cursor: string | undefined): string[] {
    if (!cursor) return [];
    const parts = cursor.split(':');
    const seq = Number(parts[1]);
    if (parts.length !== 2 || parts[0] !== this.epoch || !/^\d+$/.test(parts[1] ?? '') ||
      !Number.isSafeInteger(seq) || seq < this.evictedThrough || seq > this.sequence) {
      return [this.reset()];
    }
    return this.frames.filter((frame) => frame.seq > seq).map((frame) => frame.wire);
  }

  checkpoint(): string {
    return 'id: ' + this.epoch + ':' + this.sequence + '\ndata: {"runId":"","checkpoint":true}\n\n';
  }
}
