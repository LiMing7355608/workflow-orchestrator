import { realpath } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createMeetingSchema, MeetingError, meetingInviteSchema, meetingNoteSchema, updateMeetingSchema, type Meetings } from './meetings.js';
import { adjudicationReplySchema } from './meeting-adjudication.js';

const turnDecision = z.object({ decision: z.enum(['retry', 'skip']) });

export function registerMeetingRoutes(app: FastifyInstance, meetings: Meetings, actor: (headers: FastifyRequest['headers']) => string, specRoot: (id: string) => string | undefined,
  executionLinks: (room: ReturnType<Meetings['get']>) => { linkedRunId?: string; earlyExecutionRunId?: string }) {
  async function respond<T>(reply: FastifyReply, action: () => T | Promise<T>) {
    try { return await action(); }
    catch (error) {
      if (error instanceof MeetingError) return reply.code(error.code).send({ message: error.message });
      throw error;
    }
  }
  app.get<{ Querystring: { specId?: string } }>('/api/meetings', (request) => meetings.list(request.query.specId));
  app.post('/api/meetings', async (request, reply) => {
    const input = createMeetingSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请检查议题、产物目录、主持人及成员设置。' });
    return respond(reply, async () => {
      if (input.data.sourceSpecId) {
        const root = specRoot(input.data.sourceSpecId);
        if (!root || await realpath(input.data.workspaceRoot).catch(() => '') !== root) {
          throw new MeetingError('规格访谈与会议的项目目录必须一致。', 422);
        }
      }
      return reply.code(201).send(await meetings.create(input.data));
    });
  });
  app.get<{ Params: { id: string } }>('/api/meetings/:id', (request, reply) =>
    respond(reply, () => {
      const room = meetings.get(request.params.id);
      return { ...room, ...executionLinks(room) };
    }));
  app.delete<{ Params: { id: string } }>('/api/meetings/:id', (request, reply) =>
    respond(reply, async () => {
      await meetings.remove(request.params.id);
      return { ok: true };
    }));
  app.post<{ Params: { id: string } }>('/api/meetings/:id/settings', (request, reply) => {
    const input = updateMeetingSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请检查会议议题和成员设置。' });
    return respond(reply, () => meetings.configure(request.params.id, input.data));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/note', (request, reply) => {
    const input = meetingNoteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请先输入发言。' });
    return respond(reply, () => meetings.note(request.params.id, actor(request.headers), input.data.text));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/interrupt', (request, reply) => {
    const input = meetingNoteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请先输入要插入的指令。' });
    return respond(reply, async () => {
      await meetings.note(request.params.id, actor(request.headers), input.data.text);
      return meetings.pause(request.params.id);
    });
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/adjudicate', (request, reply) => {
    const input = adjudicationReplySchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请提交完整的裁决回复。' });
    return respond(reply, () => meetings.adjudicate(request.params.id, actor(request.headers), input.data));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/invite', (request, reply) => {
    const input = meetingInviteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请选择成员并填写定向提问。' });
    return respond(reply, () => meetings.start(request.params.id, 'invite', { ...input.data, actor: actor(request.headers) }));
  });
  for (const action of ['organize', 'discuss', 'summarize', 'clarify'] as const) {
    app.post<{ Params: { id: string } }>(`/api/meetings/:id/${action}`, (request, reply) =>
      respond(reply, () => meetings.start(request.params.id, action)));
  }
  app.post<{ Params: { id: string } }>('/api/meetings/:id/pause', (request, reply) =>
    respond(reply, () => meetings.pause(request.params.id)));
  app.post<{ Params: { id: string; turnId: string } }>('/api/meetings/:id/turns/:turnId/decision', (request, reply) => {
    const input = turnDecision.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请选择重试或跳过该调用。' });
    return respond(reply, () => meetings.decideTurn(request.params.id, request.params.turnId, input.data.decision));
  });
  app.get<{ Params: { id: string } }>('/api/meetings/:id/report', (request, reply) => respond(reply, () => {
    const room = meetings.get(request.params.id);
    if (!room.report) return reply.code(404).send({ message: '该会议尚未产出方案。' });
    return reply.header('Content-Disposition', 'attachment; filename="solution.md"')
      .type('text/markdown; charset=utf-8').send(room.report + '\n');
  }));
  app.get<{ Params: { id: string } }>('/api/meetings/:id/handoff', (request, reply) => respond(reply, () => {
    const room = meetings.get(request.params.id);
    if (room.focused?.phase !== 'delivered') return reply.code(404).send({ message: '尚未保存开发计划书的结构化记录。' });
    return reply.header('Content-Disposition', 'attachment; filename="handoff.json"').send(room.focused);
  }));
}
