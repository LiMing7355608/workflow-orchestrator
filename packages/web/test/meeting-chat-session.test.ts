import { describe, expect, it } from 'vitest';
import { beginNote, bookmark, editDraft, finishNote, readBookmark, readComposer } from '../src/components/meetings/meeting-chat-session';

describe('按会议保存尚未发送的留言与阅读位置', () => {
  it('只清空已成功提交的那段文字，不覆盖路上新写的草稿', () => {
    editDraft('one','先读这个'); expect(beginNote('one','先读这个')).toBe(true);
    expect(beginNote('one','先读这个')).toBe(false);
    editDraft('one','还有一条'); finishNote('one','先读这个');
    expect(readComposer('one')).toEqual({text:'还有一条',sending:false,error:''});
    expect(beginNote('one','还有一条')).toBe(true); finishNote('one','还有一条','未发送');
    expect(readComposer('one').text).toBe('还有一条');
    expect(readComposer('one').error).toBe('未发送');
    expect(beginNote('one','还有一条')).toBe(true); finishNote('one','还有一条');
    expect(readComposer('one').text).toBe('');
  });
  it('两场会议不共享草稿、角色筛选与历史记录；切回最新不留下历史锚点', () => {
    editDraft('a','甲');editDraft('b','乙');
    bookmark('a','role:产品',{top:124,seen:31,limit:80,anchor:'m12',offset:-8});
    expect(readBookmark('a')?.history?.anchor).toBe('m12');
    expect(readBookmark('b')?.history).toBeUndefined();expect(readComposer('b').text).toBe('乙');
    bookmark('a',null);expect(readBookmark('a')).toEqual({speaker:null, history:undefined});
  });
  it('访问多场会议也不驱逐未发送或正在发送的草稿', () => {
    editDraft('pending-draft','不要丢弃');
    for (let i=0; i<32; i++) bookmark('history-'+i,null,{seen:1,limit:80,top:5});
    expect(readComposer('pending-draft').text).toBe('不要丢弃');
    expect(readBookmark('history-0')).toBeUndefined();
  });
});
