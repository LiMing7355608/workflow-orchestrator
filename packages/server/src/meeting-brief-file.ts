import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';

type BriefFileState = 'sealed' | 'embedded';
type FilePort = Pick<typeof fs, 'open' | 'link' | 'rm' | 'lstat' | 'readFile'>;
export async function sealHumanBrief(path: string, markdown: string, io: FilePort = fs): Promise<BriefFileState> {
  const temporary = path + '.' + randomUUID() + '.tmp';
  let owned = false;
  try {
    // A crash can leave only a uniquely named temporary file, never a half-written final filename.
    // The hard link is created atomically and fails if ANY directory entry already occupies path.
    const handle = await io.open(temporary, 'wx');
    owned = true;
    try {
      await handle.writeFile(markdown, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await io.link(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return 'embedded';
      // An interrupted retry with identical bytes is safe; a user edit or another version is untouched.
      // Never adopt directory entries or symbolic links as our already published file.
      const info = await io.lstat(path);
      const expected = Buffer.from(markdown, 'utf8');
      if (!info.isFile() || info.size !== expected.length || !(await io.readFile(path)).equals(expected)) return 'embedded';
    }
    return 'sealed';
  } catch {
    // The authoritative reader copy is still persisted in meeting.json. A removable/unsupported volume,
    // user edit or failed optional export must not invalidate the already validated execution handoff.
    return 'embedded';
  } finally {
    if (owned) await io.rm(temporary, { force: true }).catch(() => {});
  }
}
