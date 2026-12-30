import { technicalReview } from './meeting-delivery.js';
import { publishedMeetingReport } from '../../core/src/meeting-report-bytes.js';
import { lstat,realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { localWorkbench } from './published-files.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ModelPool } from './model-pool.js';
import { createMeetingSchema, MeetingError, meetingInviteSchema, meetingNoteSchema, updateMeetingSchema, type Meetings } from './meetings.js';
import { adjudicationReplySchema } from './meeting-adjudication.js';

const turnDecision = z.object({ decision: z.enum(['retry', 'skip']) });

export function registerMeetingRoutes(app: FastifyInstance, meetings: Meetings, actor: (headers: FastifyRequest['headers']) => string, specRoot: (id: string) => string | undefined,
  executionLinks: (room: ReturnType<Meetings['get']>) => { linkedRunId?: string; earlyExecutionRunId?: string; decisionRunId?: string },
  waitingFor: (id: string) => ReturnType<ModelPool['snapshot']>['waiting'],openArchiveFolder: (path:string)=>Promise<void> = async path=>{
    const command=process.platform==='win32'?'explorer.exe':process.platform==='darwin'?'open':'xdg-open';
    const child=spawn(command,[path],{detached:true,stdio:'ignore',shell:false});await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();
  }) {
  // A meeting turn spans the entire logical request, including time spent waiting
  // for a slot. Project live ticket facts only; never persist a queue on a turn
  // or expose its private provider session to the renderer.
  function roomView({ id }: { id: string }) {
    const { pendingReaderDraft: _draft, ...room } = meetings.get(id);
    const tickets = new Map(waitingFor(id).filter(ticket => ticket.runId === id)
      .map(ticket => [ticket.nodeId, ticket]));
    const turns = meetings.publicTurns(id).map(turn => {
      const ticket = tickets.get(turn.id);
      const queue = turn.runId === id && turn.status === 'running' && !turn.skipped && ticket?.agentId === turn.agentId
        ? { queuedAt: ticket.queuedAt, reason: ticket.reason } : undefined;
      return { ...turn, queue, progress: queue ? undefined : turn.progress };
    });
    return { ...room, ...executionLinks(room), ...meetings.publicChat(id), focused:meetings.readingReview(id), humanBrief: meetings.readableBrief(id), turns };
  }

  function roomReply(reply: FastifyReply, action: () => Promise<{ id: string }>) {
    return respond(reply, async () => roomView(await action()));
  }

  async function respond<T>(reply: FastifyReply, action: () => T | Promise<T>) {
    try { return await action(); }
    catch (error) {
      if (error instanceof MeetingError) return reply.code(error.code).send({ message: error.message });
      throw error;
    }
  }
  app.get<{ Querystring: { specId?: string } }>('/api/meetings', (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return meetings.list(request.query.specId);
  });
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
      return reply.code(201).send(roomView(await meetings.create(input.data)));
    });
  });
  app.get<{ Params: { id: string } }>('/api/meetings/:id', (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return respond(reply, () => roomView(request.params));
  });
  app.get<{ Params: { id: string } }>('/api/meetings/:id/token-usage', (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return respond(reply, () => meetings.usage(request.params.id));
  });
  app.delete<{ Params: { id: string } }>('/api/meetings/:id', (request, reply) =>
    respond(reply, async () => {
      await meetings.remove(request.params.id);
      return { ok: true };
    }));
  app.post<{ Params: { id: string } }>('/api/meetings/:id/settings', (request, reply) => {
    const input = updateMeetingSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请检查会议议题和成员设置。' });
    return roomReply(reply, () => meetings.configure(request.params.id, input.data));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/note', (request, reply) => {
    const input = meetingNoteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请先输入发言。' });
    return roomReply(reply, () => meetings.note(request.params.id, actor(request.headers), input.data.text));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/chair-reply', (request,reply)=>{
    const input=meetingNoteSchema.extend({requestId:z.string().uuid()}).strict().safeParse(request.body);
    if(!input.success)return reply.code(400).send({message:'请检查提问及消息标识。'});
    return roomReply(reply,()=>meetings.askChair(request.params.id,actor(request.headers),input.data.text,input.data.requestId));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/interrupt', (request, reply) => {
    const input = meetingNoteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请先输入要插入的指令。' });
    return roomReply(reply, async () => {
      await meetings.note(request.params.id, actor(request.headers), input.data.text);
      return meetings.pause(request.params.id);
    });
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/adjudicate', (request, reply) => {
    const input = adjudicationReplySchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请提交完整的裁决回复。' });
    return roomReply(reply, () => meetings.adjudicate(request.params.id, actor(request.headers), input.data));
  });
  app.post<{ Params: { id: string } }>('/api/meetings/:id/invite', (request, reply) => {
    const input = meetingInviteSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请选择成员并填写定向提问。' });
    return roomReply(reply, () => meetings.start(request.params.id, 'invite', { ...input.data, actor: actor(request.headers) }));
  });
  for (const action of ['organize', 'discuss', 'summarize', 'clarify'] as const) {
    app.post<{ Params: { id: string } }>(`/api/meetings/:id/${action}`, (request, reply) =>
      roomReply(reply, () => meetings.start(request.params.id, action)));
  }
  app.post<{ Params: { id: string } }>('/api/meetings/:id/pause', (request, reply) =>
    roomReply(reply, () => meetings.pause(request.params.id)));
  app.post<{ Params: { id: string; turnId: string } }>('/api/meetings/:id/turns/:turnId/decision', (request, reply) => {
    const input = turnDecision.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请选择重试或跳过该调用。' });
    return respond(reply, () => meetings.decideTurn(request.params.id, request.params.turnId, input.data.decision));
  });
  app.get<{ Params:{id:string} }>('/api/meetings/:id/archive',(request,reply)=>{
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff');
    if(!localWorkbench(request))return reply.code(403).send({message:'归档仅可从本机工作台查看。'});
    return respond(reply,()=>meetings.archive(request.params.id));
  });
  app.post<{ Params:{id:string} }>('/api/meetings/:id/archive/open-folder',(request,reply)=>{
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff');
    if(!localWorkbench(request))return reply.code(403).send({message:'只能从本机打开归档目录。'});
    const pin=z.object({reportSha256:z.string().regex(/^[a-f0-9]{64}$/),revision:z.number().int().nonnegative(),round:z.number().int().nonnegative()}).strict().safeParse(request.body);
    if(!pin.success)return reply.code(400).send({message:'请先确认归档版本。'});
    return respond(reply,async()=>{const archive=await meetings.archive(request.params.id);
      if(!('directory' in archive)||!archive.directory||!('publication' in archive)||!archive.publication||!archive.files.length||archive.files.some(f=>f.state!=='saved')||
       archive.publication.reportSha256!==pin.data.reportSha256||archive.publication.revision!==pin.data.revision||archive.publication.round!==pin.data.round)
       throw new MeetingError('归档版本或本地文件已变化，请刷新后重试。');
      const info=await lstat(archive.directory).catch(()=>undefined),actual=await realpath(archive.directory).catch(()=>undefined);
      if(!info?.isDirectory()||info.isSymbolicLink()||actual!==archive.directory)throw new MeetingError('归档目录不可安全访问。',404);
      try{await openArchiveFolder(archive.directory);}catch{throw new MeetingError('系统无法打开此本地目录。',500);}return {ok:true};
    });
  });
  app.get<{ Params: { id: string } }>('/api/meetings/:id/report', (request, reply) => respond(reply, () => {
    const room = meetings.get(request.params.id);
    if (!room.report) return reply.code(404).send({ message: '该会议尚未产出方案。' });
    return reply.header('Content-Disposition', 'attachment; filename="solution.md"')
      .type('text/markdown; charset=utf-8').send(publishedMeetingReport(room.report));
  }));
  app.get<{ Params: { id: string } }>('/api/meetings/:id/handoff', (request, reply) => respond(reply, () => {
    const room = meetings.get(request.params.id);
    if (room.focused?.phase !== 'delivered') return reply.code(404).send({ message: '尚未保存开发计划书的结构化记录。' });
    return reply.header('Content-Disposition', 'attachment; filename="handoff.json"').send(technicalReview(room.focused));
  }));
}
