import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AgentMood, type LopMood, type LopPersonality } from '../src/components/agents/AgentMood';

const moods: LopMood[] = ['idle', 'queued', 'running', 'parallel', 'reviewing', 'checking', 'waiting',
  'pending', 'completed', 'retrying', 'interrupted', 'offline', 'failed', 'skipped'];
const personalities: LopPersonality[] = ['warm', 'bright', 'quiet'];
function separate(markup: string) {
  const [, frame, silhouette, expression] = /^(<svg[^>]*>)(<path[^>]*><\/path>)([\s\S]*)<\/svg>$/
    .exec(markup) ?? [];
  if (!frame || !silhouette || !expression) throw new Error('Lop SVG parts not found');
  return { frame, silhouette, expression };
}

it.each([false, true])('retains the same silhouette across all real states (companion=%s)', companion => {
  const charts = moods.map(state => separate(renderToStaticMarkup(<AgentMood state={state} companion={companion} />)));
  expect(new Set(charts.map(chart => chart.silhouette)).size).toBe(1);
  expect(new Set(charts.map(chart => chart.expression)).size).toBe(moods.length);
  for (const { frame } of charts) {
    expect(frame).toContain('aria-hidden="true"');
    expect(frame).toContain('width="20" height="20"');
  }
});

it('uses three decorative smiles for a completed state without inventing status or replaying arrival', () => {
  const rows = personalities.map(personality => separate(renderToStaticMarkup(<AgentMood state="completed" personality={personality} />)));
  expect(new Set(rows.map(row => row.expression)).size).toBe(personalities.length);
  for (const [index, { frame }] of rows.entries()) {
    expect(frame).toContain('data-mood="completed"');
    expect(frame).toContain('data-lop-personality="' + personalities[index] + '"');
    expect(frame).not.toContain('data-arrival');
  }
  expect(renderToStaticMarkup(<AgentMood state="running" personality="quiet" />)).not.toContain('data-lop-personality');
});
