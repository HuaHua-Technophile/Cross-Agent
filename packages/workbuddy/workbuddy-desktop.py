"""Read-only WorkBuddy desktop checkpoints."""
import argparse
from contextlib import closing
import hashlib
import json
import os
import re
from pathlib import Path
import sqlite3
import sys
import uuid

HOME=Path.home()/'.workbuddy'
DB=HOME/'workbuddy.db'
DESKTOP=Path(os.environ['LOCALAPPDATA'])/'Programs/WorkBuddy/versions/5.13.2'
HASH='986cd12e2ff36d8752b304ebf5ae260a05eec1d8cb60ba7685e5ad665d5e9cad'
ROOT=Path(__file__).resolve().parent


def connect():
    c=sqlite3.connect(DB.as_uri()+'?mode=ro',uri=True,timeout=4)
    c.row_factory=sqlite3.Row
    c.execute('pragma foreign_keys=on')
    c.execute('pragma query_only=on')
    return c

def owner(c):
    rows=c.execute("select distinct user_id from sessions where (deleted_at is null or deleted_at<0) and user_id<>'' and transport='local'").fetchall()
    if len(rows)!=1 or not (HOME/str(uuid.UUID(rows[0][0]))).is_dir():
        raise RuntimeError('WorkBuddy local identity missing or ambiguous')
    return rows[0][0]

def check_client(allow_stopped=False):
    import subprocess
    with (DESKTOP/'resources/app.asar').open('rb') as f:
        if hashlib.file_digest(f,'sha256').hexdigest()!=HASH:raise RuntimeError('WorkBuddy version changed; revalidate before use')
    # A running client is necessary; only an actual run confirms sign-in.
    script="@(Get-Process -Name WorkBuddy-app -ErrorAction Ignore) | Select-Object -ExpandProperty Path -Unique; exit 0"
    paths=subprocess.check_output(['pwsh.exe','-NoProfile','-NonInteractive','-Command',script],encoding='utf8',timeout=10)
    running={Path(p) for p in paths.splitlines() if p.strip()}
    if allow_stopped and not running:return
    if running!={DESKTOP/'WorkBuddy-app.exe'}:
        raise RuntimeError('WorkBuddy 5.13.2 not confirmed running')

def resolve_target(c,user,project):
    if not isinstance(project,str) or not project.strip() or project!=project.strip() or any(ord(ch)<32 for ch in project):
        raise ValueError('Specify a project name or a local absolute directory')
    def directory(value):
        p=Path(value)
        if not re.fullmatch('[a-zA-Z]:',p.drive) or not p.is_absolute() or '..' in p.parts or not p.is_dir():
            raise ValueError('Expected an existing local directory')
        canonical=p.resolve(strict=True)
        if canonical!=p:raise ValueError('Use the physical directory, not a link')
        return canonical
    path=directory(project) if Path(project).is_absolute() else None
    if path is None and any(ch in project for ch in '/\\:'):raise ValueError('Relative directories are unsupported')
    rows=c.execute("""select * from spaces where user_id=? and transport='local'
                     and (deleted_at is null or deleted_at=-1)""",(user,)).fetchall()
    def folder(r):return r['primary_folder_path'] or r['create_folder_path'] or ''
    matches=[r for r in rows if (Path(folder(r))==path if path else r['name'].casefold()==project.casefold())]
    if len(matches)>1:raise RuntimeError('Ambiguous WorkBuddy project')
    if not matches:
        if not path:raise RuntimeError('Unknown WorkBuddy project')
        return dict(cwd=str(path),spaceId=None,project=str(path))
    row=matches[0]
    if not row['device_id'] or row['status']!='active':raise RuntimeError('WorkBuddy project unavailable')
    path=directory(folder(row))
    if sum(Path(folder(r))==path for r in rows)!=1:raise RuntimeError('Ambiguous project directory')
    return dict(cwd=str(path),spaceId=str(uuid.UUID(row['id'])),project=row['name'])


def target(project):
    with closing(connect()) as c:
        c.execute('begin')
        return resolve_target(c,owner(c),project)


def transcript(sid):
    base=HOME/'projects'
    candidates=list(base.glob('*/'+sid+'.jsonl'))
    if not candidates:return None
    if len(candidates)!=1 or candidates[0].resolve()!=HOME.resolve()/'projects'/candidates[0].parent.name/(sid+'.jsonl'):
        raise RuntimeError('Ambiguous transcript')
    return candidates[0]

def fingerprint(log):
    st=log.stat()
    return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns)

def desktop_turn(log,sid,model,after=None,answer=False,cwd=ROOT,progress=False):
    # The history includes system context, reasoning, and tool results. Never export them.
    before=fingerprint(log)
    current={}
    seen=set()
    updated=0
    with log.open(encoding='utf-8-sig') as stream:
        for line in stream:
            if not line.endswith('\n'):return {'status':'settling'}
            e=json.loads(line)
            kind=e.get('type')
            tool=progress and kind in ('function_call','function_call_result')
            if kind not in ('message','acp-terminal-state') and not tool:continue
            data=e.get('providerData') or {}
            if Path(e.get('cwd') or '.')!=cwd or e.get('sessionId',sid)!=sid:
                raise RuntimeError('Transcript session or workspace mismatch')
            if progress and type(e.get('timestamp')) is int:updated=max(updated,e['timestamp'])
            if tool:
                if (not current or current.get('terminal') or e.get('sessionId')!=sid or
                    data.get('conversationRequestId')!=current['id']):
                    raise RuntimeError('Tool outside its turn')
                call_id=e.get('callId')
                calls=current['tools']
                if not isinstance(call_id,str) or not call_id:raise RuntimeError('Missing tool identity')
                if kind=='function_call':
                    if call_id in calls:raise RuntimeError('Duplicate tool call')
                    calls[call_id]=False
                else:
                    if calls.get(call_id) is not False:raise RuntimeError('Unmatched or duplicate tool result')
                    calls[call_id]=True
                continue
            if kind=='acp-terminal-state':
                if not current:raise RuntimeError('Unexpected terminal state')
                if current.get('terminal') or e.get('requestId')!=current['id'] or e.get('rootRequestId')!=current['id']:
                    raise RuntimeError('Unconfirmed terminal identity')
                current['terminal']=True
                current['stop']=e.get('stopReason')
                current['ok']=(e.get('stopReason')=='end_turn' and data.get('acpTerminalState') is True
                               and data.get('finishReason')=='stop')
                continue
            if e.get('role') not in ('user','assistant'):continue
            rid=data.get('conversationRequestId')
            if e.get('sessionId')!=sid or not re.fullmatch('[0-9a-f]{32}',rid or ''):
                raise RuntimeError('Missing native turn identity')
            if e['role']=='user':
                if rid in seen:raise RuntimeError('Duplicate desktop turn')
                seen.add(rid)
                inputs=[p['text'] for p in e['content'] if p.get('type')=='input_text'
                        and p.get('text','').startswith('<user_query>') and p['text'].endswith('</user_query>')]
                previous=current.get('id')
                current=dict(id=rid,query=inputs[0] if len(inputs)==1 else None,tools={},messages=0)
            else:
                if not current or current['id']!=rid or current.get('terminal'):
                    raise RuntimeError('Assistant response outside its turn')
                current['answer']=''.join(p['text'] for p in e['content'] if p.get('type')=='output_text')
                current['messages']+=1
                current['verified']=data.get('model')==model and e.get('status')=='completed'
    if fingerprint(log)!=before or not current:return {'status':'settling'}
    if after and after not in seen:raise RuntimeError('Unknown desktop checkpoint')
    if progress:
        if not current['query']:raise RuntimeError('Missing task')
        query=current['query'][len('<user_query>'):-len('</user_query>')].replace('\r\n','\n')
        status='running'
        if current.get('terminal'):
            if current['ok'] and current.get('verified') and current.get('answer','').strip() and all(current['tools'].values()):status='complete'
            elif current['stop'] in ('cancelled','canceled'):status='cancelled'
            else:status='error'
        return dict(status=status,runId=current['id'],previous=previous,updated=updated,
                    inputSha256=hashlib.sha256(query.encode()).hexdigest(),
                    progress=dict(source='workbuddy-history',total=len(current['tools']),
                                  results=sum(current['tools'].values()),messages=current['messages']))
    if not current.get('terminal'):return {'status':'settling'}
    if not current['ok'] or not current.get('verified') or not current['query'] or not current.get('answer','').strip():
        raise RuntimeError('Desktop completion, input or model not verified')
    query=current['query'][len('<user_query>'):-len('</user_query>')].replace('\r\n','\n')
    result=dict(runId=current['id'],turns=len(seen),modelCheck='verified',inputSha256=hashlib.sha256(query.encode()).hexdigest())
    if after==current['id']:return dict(result,status='unchanged')
    if after and previous!=after:raise RuntimeError('Multiple intervening turns. Inspect the latest checkpoint.')
    if answer:result['answer']=current['answer']
    return dict(result,status='complete')

def handoff(sid,after=None,answer=False,project=None,progress=False):
    check_client(allow_stopped=True)
    with closing(connect()) as c:
        def session():
            user=owner(c)
            target_info=resolve_target(c,user,project)
            wid=target_info['spaceId']
            row=c.execute("""select id,space_id,updated_at,cwd,model,status,thought_level,context_window,is_background_automation,
                released_from_automation_id from sessions where id=? and user_id=? and transport='local'
                and (deleted_at is null or deleted_at=-1)""",(sid,user)).fetchone()
            if not row or row['space_id']!=wid or Path(row['cwd'])!=Path(target_info['cwd']) or not row['model']:
                raise RuntimeError('No matching desktop session in this project')
            if row['is_background_automation'] and not row['released_from_automation_id']:
                raise RuntimeError('Scheduled session cannot be used for workspace handoff')
            return dict(row)
        c.execute('begin')
        row=session()
        c.commit()
        info=dict(desktopId=sid,spaceId=row['space_id'],model=row['model'],thinking=row['thought_level'],contextWindow=row['context_window'],workspace=str(Path(row['cwd']).resolve(strict=True)),
                  origin='released' if row['released_from_automation_id'] else 'workspace',canSend=False)
        if row['status']!='completed' and not progress:
            if row['status'] in ('error','interrupted','cancelled','canceled'):raise RuntimeError('Desktop turn stopped')
            return dict(info,status='not_complete')
        log=transcript(sid)
        if not log:raise RuntimeError('Missing transcript')
        stamp=fingerprint(log)
        turn=desktop_turn(log,sid,row['model'],after,answer,Path(info['workspace']),progress)
        c.execute('begin')
        if session()!=row or transcript(sid)!=log or fingerprint(log)!=stamp:return dict(info,status='settling')
        if turn.get('runId') and c.execute('select 1 from session_turn_interruptions where session_id=? and request_id=?',
                                          (sid,turn['runId'])).fetchone():
            if not progress:raise RuntimeError('Desktop turn interrupted')
            turn['status']='interrupted'
        if progress:
            if row['status'] in ('error','interrupted','cancelled','canceled'):
                turn['status']='cancelled' if row['status']=='canceled' else row['status']
            elif turn['status']=='complete' and row['status']!='completed':turn['status']='settling'
            elif turn['status']=='running' and row['status']!='working':turn['status']='unknown'
            turn['updated']=max(turn.get('updated',0),row['updated_at'] or 0)
        return {**info,**turn}

def main():
    parser=argparse.ArgumentParser(allow_abbrev=False)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--resolve',metavar='PROJECT_OR_DIRECTORY')
    parser.add_argument('--project',help='Require the named project or absolute directory for handoff')
    group.add_argument('--doctor',action='store_true')
    group.add_argument('--handoff',type=uuid.UUID,help='Read the specified workspace session')
    group.add_argument('--progress',type=uuid.UUID,help='Read current turn counters')
    parser.add_argument('--after',help='Require the immediate next native turn')
    parser.add_argument('--answer',action='store_true',help='Include only the final assistant text')
    args=parser.parse_args()
    if args.progress:
        if not args.project or args.after or args.answer:parser.error('Progress requires a project only')
        return handoff(str(args.progress),project=args.project,progress=True)
    if args.handoff:
        if not args.project:parser.error('Specify --project NAME_OR_ABSOLUTE_PATH')
        if args.after is not None and not re.fullmatch('[a-f0-9]{32}',args.after):parser.error('Invalid checkpoint')
        return handoff(str(args.handoff),args.after,args.answer,args.project)
    if args.after is not None or args.answer or args.project is not None:parser.error('Requires --handoff')
    if args.resolve is not None:return target(args.resolve)
    check_client(allow_stopped=True)
    with closing(connect()) as c:
        owner(c)
        return dict(version=DESKTOP.name,storage=c.execute('pragma quick_check').fetchone()[0])
if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf8')
    try:print(json.dumps(main(),ensure_ascii=False))
    except Exception as exc:
        print(type(exc).__name__,str(exc)[:160],file=sys.stderr)
        sys.exit(1)
