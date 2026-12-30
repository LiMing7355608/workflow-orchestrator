import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { agendaPreview, MeetingAgenda } from '../src/components/meetings/MeetingAgenda';

it('reduces multiline, blank and long meeting topics to a bounded summary', () => {
  expect(agendaPreview(' \r\n\t')).toBe('暂无会议议题');
  expect(agendaPreview('第一行\n\n第二行隐藏')).toBe('第一行…');
  expect(agendaPreview('🙂'.repeat(200))).toBe('🙂'.repeat(180) + '…');
  expect(agendaPreview('短议题')).toBe('短议题');
});
it('renders one closed disclosure and defers expensive Markdown until requested', () => {
  const html = renderToStaticMarkup(<MeetingAgenda agenda={'只显示首行\n\n' + '完整正文'.repeat(500)} workspaceRoot="D:/fixture"/>);
  expect(html).toContain('data-meeting-agenda');
  expect(html).toContain('只显示首行…');
  expect(html).not.toContain('完整正文');
  expect(html).not.toContain('D:/fixture');
  expect(html).not.toContain(' open');
});

it('supports a pure topic button on meeting monitoring without exposing any preview',()=>{
  const html=renderToStaticMarkup(<MeetingAgenda agenda="正文只能点击后查看" showPreview={false}/>);
  expect(html).toContain('会议议题');
  expect(html).not.toContain('正文只能点击后查看');
  expect(html).not.toContain('meeting-agenda-preview');
});
