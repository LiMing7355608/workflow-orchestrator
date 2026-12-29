import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sealHumanBrief } from '../src/meeting-brief-file.js';

it('写临时文件中途故障、原子发布失败和重试均不会留下半截最终文件', async () => {
  const root = await fs.mkdtemp(join(tmpdir(),'workflow-reader-seal-'));
  try {
    const path = join(root,'project-plan-v0-r1.md');
    const copy = '# 可读计划\n\n完整正文。\n';
    const interrupted = {
      ...fs, open: async (...args: Parameters<typeof fs.open>) => {
        const handle = await fs.open(...args);
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async () => {
          await write('未写完');
          throw new Error('interrupted write');
        };
        return handle;
      },
    };
    expect(await sealHumanBrief(path,copy,interrupted)).toBe('embedded');
    await expect(fs.stat(path)).rejects.toMatchObject({code:'ENOENT'});
    expect(await fs.readdir(root)).toEqual([]);
    const unavailable = { ...fs, link: async () => { throw Object.assign(new Error('unsupported volume'),{code:'ENOTSUP'}); } };
    expect(await sealHumanBrief(path,copy,unavailable)).toBe('embedded');
    await expect(fs.stat(path)).rejects.toMatchObject({code:'ENOENT'});
    // Simulate a prior process killed before its final link and cleanup.
    const orphan = path + '.orphan.tmp';
    await fs.writeFile(orphan,'不完整草稿');
    expect(await sealHumanBrief(path,copy)).toBe('sealed');
    expect(await fs.readFile(path,'utf8')).toBe(copy);
    expect(await sealHumanBrief(path,copy)).toBe('sealed');
    // A different user file must stay unchanged; a stale draft is not silently adopted.
    const userEdit = '# 我的修订\n';
    await fs.writeFile(path,userEdit);
    expect(await sealHumanBrief(path,copy)).toBe('embedded');
    expect(await fs.readFile(path,'utf8')).toBe(userEdit);
    expect(await fs.readFile(orphan,'utf8')).toBe('不完整草稿');
    expect(await fs.readdir(root)).toHaveLength(2);
  } finally {
    await fs.rm(root,{recursive:true,force:true});
  }
});
