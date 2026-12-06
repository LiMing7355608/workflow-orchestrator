import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatDateTime,
  formatDuration,
  formatFileSize,
  formatRelativeTime,
} from '../src/lib/format';

/**
 * 展示层格式化：全部按**边界值**设计。
 *
 * 这类函数最典型的缺陷都发生在阈值上（59 分钟 vs 60 分钟、1023 B vs 1024 B），
 * 所以用例成对地压在分界点的两侧，而不是挑几个「好算」的值。
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-06T12:00:00.000Z').getTime();
const at = (offsetMs: number) => new Date(NOW - offsetMs).toISOString();

describe('formatRelativeTime', () => {
  it('无法解析的时间给「未知时间」，不抛异常', () => {
    expect(formatRelativeTime('not-a-date', NOW)).toBe('未知时间');
  });

  it('一分钟以内是「刚刚」', () => {
    expect(formatRelativeTime(at(0), NOW)).toBe('刚刚');
    expect(formatRelativeTime(at(MINUTE - 1), NOW)).toBe('刚刚');
  });

  it('分钟与小时的分界成对压测', () => {
    expect(formatRelativeTime(at(MINUTE), NOW)).toBe('1 分钟前');
    expect(formatRelativeTime(at(59 * MINUTE), NOW)).toBe('59 分钟前');
    expect(formatRelativeTime(at(HOUR), NOW)).toBe('1 小时前');
    expect(formatRelativeTime(at(23 * HOUR), NOW)).toBe('23 小时前');
  });

  it('一天到两天之间显示「昨天」', () => {
    expect(formatRelativeTime(at(DAY), NOW)).toBe('昨天');
    expect(formatRelativeTime(at(2 * DAY - 1), NOW)).toBe('昨天');
  });

  it('两天到七天之间显示天数', () => {
    expect(formatRelativeTime(at(2 * DAY), NOW)).toBe('2 天前');
    expect(formatRelativeTime(at(6 * DAY), NOW)).toBe('6 天前');
  });

  it('超过七天退化成日期，不再说「几天前」', () => {
    const text = formatRelativeTime(at(30 * DAY), NOW);
    expect(text).not.toContain('前');
    expect(text).toMatch(/\d/);
  });

  it('时钟偏差导致的「未来时间」不会出现负数', () => {
    expect(formatRelativeTime(new Date(NOW + 5 * MINUTE).toISOString(), NOW)).toBe('刚刚');
  });
});

describe('formatFileSize', () => {
  it('按 B / KB / MB 三段分界', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1023)).toBe('1023 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(1024 * 1024 - 1)).toBe('1024.0 KB');
    expect(formatFileSize(1024 * 1024)).toBe('1.0 MB');
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });
});

describe('formatDuration', () => {
  it('没跑过或为零时给占位符', () => {
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(0)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
  });

  it('毫秒 / 秒 / 分秒三段分界', () => {
    expect(formatDuration(1)).toBe('1ms');
    expect(formatDuration(999)).toBe('999ms');
    expect(formatDuration(SECOND)).toBe('1.0s');
    expect(formatDuration(1500)).toBe('1.5s');
    expect(formatDuration(59 * SECOND)).toBe('59.0s');
    expect(formatDuration(65 * SECOND)).toBe('1m 5s');
    expect(formatDuration(2 * MINUTE)).toBe('2m 0s');
  });
});

describe('formatClock 与 formatDateTime', () => {
  it('非法时刻给占位符', () => {
    expect(formatClock('not-a-date')).toBe('—');
  });

  it('时刻精确到秒，用于区分同一分钟内的输出先后', () => {
    expect(formatClock('2026-12-06T00:00:00.000Z')).toMatch(/\d{2}:\d{2}:\d{2}/);
  });

  it('日期时间同时给出月日与时分', () => {
    const text = formatDateTime('2026-12-06T00:00:00.000Z');
    expect(text).toMatch(/\d{2}/);
    expect(text).toMatch(/[:：]\d{2}/);
  });
});
