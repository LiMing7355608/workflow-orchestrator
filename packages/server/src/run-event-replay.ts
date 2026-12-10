import { randomUUID } from 'node:crypto';

type Frame = { seq: number; bytes: number; wire: string };

/** Process-local delivery cursor; the journal remains the durable source of truth. */
export class RunEventReplay {
  private readonly epoch = randomUUID();
  private frames: Frame[] = [];
  private bytes = 0;
  private sequence = 0;

  constructor(private readonly maxFrames = 1024, private readonly maxBytes = 4 * 1024 * 1024) {}

  private encode(seq: number, payload: unknown): string {
    return 'id: ' + this.epoch + ':' + seq + '\ndata: ' + JSON.stringify(payload) + '\n\n';
  }

  append(payload: unknown): string {
    const seq = ++this.sequence;
    const wire = this.encode(seq, payload);
    const bytes = Buffer.byteLength(wire);
    this.frames.push({ seq, bytes, wire });
    this.bytes += bytes;
    while (this.frames.length && (this.frames.length > this.maxFrames || this.bytes > this.maxBytes)) {
      this.bytes -= this.frames.shift()!.bytes;
    }
    return wire;
  }

  resume(cursor: string | undefined): string[] {
    if (!cursor) return [];
    const parts = cursor.split(':');
    const seq = Number(parts[1]);
    const first = this.frames[0]?.seq ?? this.sequence + 1;
    if (parts.length !== 2 || parts[0] !== this.epoch || !/^\d+$/.test(parts[1] ?? '') ||
      !Number.isSafeInteger(seq) || seq < first - 1 || seq > this.sequence) {
      return [this.encode(this.sequence, { runId: '', reset: true, reconnected: true })];
    }
    return this.frames.filter((frame) => frame.seq > seq).map((frame) => frame.wire);
  }

  checkpoint(): string {
    return 'id: ' + this.epoch + ':' + this.sequence + '\ndata: {"runId":"","checkpoint":true}\n\n';
  }
}
