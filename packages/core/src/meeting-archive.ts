/** On-disk publication projection; never authorizes execution. */
export type MeetingArchiveKind='plan'|'spec'|'review'|'handoff';
export type MeetingArchiveState='saved'|'missing'|'conflict'|'failed';
export interface MeetingArchivePublication {
 revision:number;round:number;outcome:'formal'|'conditional';reportSha256:string;publishedAt:string;
}
export interface MeetingArchiveView {
 status:'pending'|'ready'|'conditional'|'protected'|'error';
 publication?:MeetingArchivePublication;
 directory?:string;
 files:Array<{kind:MeetingArchiveKind;name:string;path?:string;state:MeetingArchiveState}>;
 message?:string;
}
