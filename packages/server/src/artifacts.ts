import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import type { NodeArtifact } from '@orchestrator/core';
import { assertRunId, ownedPath } from './project-files.js';

/**
 * 节点产物落盘。
 *
 * diff 原文不写进事件日志：日志要能整份重放，塞进几百 KB 的 diff
 * 会让重放变成一次批量 IO。这里只留文件和路径，事件里放统计量。
 */
export class ArtifactStore {
  constructor(private readonly rootDir: string, private readonly singleRun = false) {}

  /**
   * 路径净化。
   *
   * runId / nodeId 来自 Planner 产出的 DAG，属于外部输入；
   * 直接拼进路径就等于把目录穿越的口子交给了模型，
   * 所以这里把非 `.`-`_`-`-` 的字符一律替换掉。
   */
  private segmentOf(value: string): string {
    return value.replace(/[^A-Za-z0-9._-]/g, '_') || '_';
  }

  private pathOf(runId: string, nodeId: string): string {
    return resolve(this.rootDir, this.singleRun ? '' : this.segmentOf(runId), `${this.segmentOf(nodeId)}.diff`);
  }

  // A journal ordinal is deliberately independent of node.attempts (which may reset).
  private async attemptPath(runId: string, nodeId: string, attempt: number) {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('Invalid attempt');
    const key = createHash('sha256').update(JSON.stringify([runId, nodeId])).digest('hex');
    return ownedPath(this.rootDir, ...(this.singleRun ? [] : [this.segmentOf(runId)]), 'attempts', key, attempt + '.json');
  }

  private async saveAttempt(runId: string, nodeId: string, attempt: number, data: string) {
    const file = await this.attemptPath(runId, nodeId, attempt);
    await mkdir(dirname(file), { recursive: true });
    // Link the complete file exactly once; do not expose a half-write or replace a prior capture.
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, data, { encoding: 'utf8', flag: 'wx' });
      try { await link(temp, file); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || await readFile(file, 'utf8') !== data) throw e;
      }
    } finally { await rm(temp, { force: true }).catch(() => {}); }
  }

  async loadAttempt(runId: string, nodeId: string, attempt: number, commit: string) {
    try {
      const value = JSON.parse(await readFile(await this.attemptPath(runId, nodeId, attempt), 'utf8'));
      return value.runId === runId && value.nodeId === nodeId && value.attempt === attempt &&
        /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit) && value.comparison?.commit === commit &&
        /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value.comparison.baseCommit) && typeof value.diff === 'string' &&
        Array.isArray(value.files) && value.files.every((f: unknown) => typeof f === 'string')
        ? value as Pick<NodeArtifact, 'diff' | 'files'> & { comparison: { baseCommit: string; commit: string } } : undefined;
    } catch { return undefined; }
  }

  async removeLegacyRun(runId: string): Promise<void> {
    assertRunId(runId);
    await rm(await ownedPath(this.rootDir, runId), { recursive: true, force: true });
  }

  /** 返回 diff 文件路径；目录按需创建。 */
  async save(runId: string, nodeId: string, artifact: NodeArtifact, attempt?: number): Promise<string> {
    const path = this.pathOf(runId, nodeId);
    await mkdir(dirname(path), { recursive: true });
    if (artifact.comparison) {
      if (attempt) {
        await this.saveAttempt(runId, nodeId, attempt, JSON.stringify({runId, nodeId, attempt,
          diff: artifact.diff, files: artifact.files, comparison: artifact.comparison}));
      }
      const target = path + '.comparison.json';
      const temp = target + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify({ runId, nodeId, diff: artifact.diff, files: artifact.files, comparison: artifact.comparison }), 'utf8');
        await rename(temp, target);
      } finally {
        await rm(temp, { force: true }).catch(() => {});
      }
      return target;
    }
    // 空 diff 也照写：节点重跑却没有产出时，这一步正好把上一轮的
    // 旧 diff 覆盖掉，避免审查读到一份已经不存在的变更。
    await writeFile(path, artifact.diff, 'utf8');
    return path;
  }

  /** Never relabel a previous capture as evidence for a different commit. */
  async loadComparison(runId: string, nodeId: string, commit?: string): Promise<Pick<NodeArtifact, 'diff' | 'files' | 'comparison'> | undefined> {
    if (!commit) return undefined;
    try {
      const saved = JSON.parse(await readFile(this.pathOf(runId, nodeId) + '.comparison.json', 'utf8'));
      if (saved.runId !== runId || saved.nodeId !== nodeId || saved.comparison?.commit !== commit ||
          !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(saved.comparison.baseCommit) || typeof saved.diff !== 'string' ||
          !Array.isArray(saved.files) || !saved.files.every((name: unknown) => typeof name === 'string')) return undefined;
      return { diff: saved.diff, files: saved.files, comparison: saved.comparison };
    } catch {
      return undefined;
    }
  }

  /** 读回旧格式 diff 文本。文件缺失或内容为空都视为「没有 diff」。 */
  async load(runId: string, nodeId: string): Promise<string | undefined> {
    try {
      const text = await readFile(this.pathOf(runId, nodeId), 'utf8');
      return text.trim() ? text : undefined;
    } catch {
      return undefined;
    }
  }
}
