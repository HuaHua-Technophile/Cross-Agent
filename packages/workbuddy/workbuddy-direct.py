"""WorkBuddy 5.13.2 native workspace route."""
import argparse
from contextlib import closing
import hashlib
import importlib.util
import json
import re
from pathlib import Path
import subprocess
import sys
import time
import uuid
import os

spec=importlib.util.spec_from_file_location('desktop',Path(__file__).with_name('workbuddy-desktop.py'))
wb=importlib.util.module_from_spec(spec)
spec.loader.exec_module(wb)


def identity(sid,new=False,project=None,model=None):
    with closing(wb.connect()) as c:
        c.execute('begin')
        user=wb.owner(c)
        t=wb.resolve_target(c,user,project)
        wid=t['spaceId']
        r=c.execute('select * from sessions where id=?',(sid,)).fetchone()
        if new:
            if r or wb.transcript(sid):raise RuntimeError('Session ID already used')
            return wid
        if (not r or r['user_id']!=user or r['space_id']!=wid or Path(r['cwd'])!=Path(t['cwd']) or
            r['transport']!='local' or r['permission_mode']!='default' or (model is not None and r['model']!=model) or
            r['deleted_at'] not in (-1,None) or r['is_playground']!=0 or r['is_background_automation'] or
            r['released_from_automation_id'] or ((json.loads(r['session_settings'] or '{}') or {}).get('conversationTags') or {}).get('automationId') or
            c.execute('select 1 from automation_runs where thread_id=?',(sid,)).fetchone()):
            raise RuntimeError('Native direct session, workspace, model or permission mismatch')
        return wid


def checkpoint(sid,after,project=None):
    if after:
        prior=wb.handoff(sid,project=project)
        if prior['status']!='complete' or prior['runId']!=after:raise RuntimeError('Stale or incomplete turn')
    else:
        log=wb.transcript(sid)
        if log and log.stat().st_size:raise RuntimeError('New session already has history')


def receipt(sid,after,task,project=None):
    turn=wb.handoff(sid,after,True,project)
    if turn['status']!='complete':return None
    if turn['origin']!='workspace' or (not after and turn['turns']!=1):
        raise RuntimeError('Wrong origin or turn')
    log=wb.transcript(sid)
    stamp=wb.fingerprint(log)
    queries=[]
    with log.open(encoding='utf-8-sig') as stream:
        for line in stream:
            event=json.loads(line)
            if event.get('role')=='user' and (event.get('providerData') or {}).get('conversationRequestId')==turn['runId']:
                queries.extend(x['text'] for x in event['content'] if x.get('type')=='input_text' and x.get('text','').startswith('<user_query>'))
    if (queries!=['<user_query>'+task+'</user_query>'] or wb.fingerprint(log)!=stamp or
        identity(sid,project=project)!=turn['spaceId'] or wb.handoff(sid,turn['runId'],project=project)['status']!='unchanged'):
        raise RuntimeError('Desktop input or current turn mismatch')
    return dict(turn,inputSha256=hashlib.sha256(task.encode()).hexdigest(),ordinaryDirect=True)


def ordinary_process():
    script=r"""
$session=[Diagnostics.Process]::GetCurrentProcess().SessionId
$rows=@(Get-CimInstance Win32_Process -Filter "Name='WorkBuddy-app.exe'" -OperationTimeoutSec 5 |
    Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -eq $env:CA_WB_IMAGE })
# A tray window can have a zero handle. Exclude Electron helpers and the stdio host.
$roots=@($rows | Where-Object {
    $_.CommandLine -and $_.CommandLine -notmatch '--type[= ]|--stdio|--inspect|remote-debugging' -and
    $_.ParentProcessId -notin $rows.ProcessId })
if($roots.Count -ne 1){throw 'No unique normal WorkBuddy process'}
$main=Get-Process -Id $roots[0].ProcessId -ErrorAction Stop
if($main.Path -ne $env:CA_WB_IMAGE -or !$main.Responding -or
    [math]::Abs(($main.StartTime.ToUniversalTime()-$roots[0].CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 2){
    throw 'WorkBuddy identity changed'
}
@{pid=$main.Id;started=$main.StartTime.ToUniversalTime().ToString('o')}|ConvertTo-Json -Compress
"""
    return json.loads(subprocess.check_output(['pwsh.exe','-NoProfile','-NonInteractive','-Command',script],
        env={**os.environ,'CA_WB_IMAGE':str(wb.DESKTOP/'WorkBuddy-app.exe')},timeout=12,stderr=subprocess.DEVNULL))


def initial_preferences():
    file=Path.home()/'AppData'/'Local'/'Cross-Agent'/'preferences'/'workbuddy.json'
    if not file.is_file():raise RuntimeError('SETUP_REQUIRED: configure workbuddy first')
    data=json.loads(file.read_text(encoding='utf8'))
    if not data.get('model'):raise RuntimeError('SETUP_REQUIRED: invalid WorkBuddy preferences')
    return data


def preflight(args,task):
    if not getattr(args,'model',None) or not args.allow_model or args.live!='workbuddy':
        raise ValueError('Confirm the selected WorkBuddy model')
    if not task.strip() or len(task)>12000 or '\0' in task or '<user_query>' in task or '</user_query>' in task:
        raise ValueError('Invalid task')
    sid=str(args.desktop_id)
    after=args.after
    if after is not None and not re.fullmatch('[0-9a-f]{32}',after):raise ValueError('Invalid previous run ID')
    if after is None and (not args.title or not args.title.strip() or len(args.title)>64):raise ValueError('Provide a title')
    if after is not None and args.title is not None:raise ValueError('Cannot retitle during continuation')
    if after is None:
        saved=initial_preferences()
        if args.model==saved['model']:
            if getattr(args,'thinking',None) is None:args.thinking=saved.get('thinking')
            if getattr(args,'context_window',None) is None:args.context_window=saved.get('contextWindow')
    wb.check_client(allow_stopped=True)
    project=args.project
    target=wb.target(project)
    if getattr(args,'cwd',None) is not None and (target['cwd']!=args.cwd or (target['spaceId'] or '-')!=args.space):
        raise RuntimeError('Requested workspace mapping changed')
    args.cwd=target['cwd']
    args.space=target['spaceId'] or '-'
    space=identity(sid,new=not after,project=project,model=args.model)
    if space!=target['spaceId']:raise RuntimeError('Workspace changed')
    if after:checkpoint(sid,after,project)
    return sid,after,space


def dispatch(args,task):
    sid,after,space=preflight(args,task)
    request=args.request_id.hex
    original=ordinary_process()
    def call(op):
        packet=dict(sid=sid,spaceId=space,model=args.model,thinking=getattr(args,"thinking",None),contextWindow=getattr(args,"context_window",None),cwd=args.cwd,
                    op=op,requestId=request,title=args.title,task=task if op=='send' else None)
        result=subprocess.run(['node',str(wb.ROOT/'workbuddy-extension-client.cjs')],cwd=wb.ROOT,
                              input=json.dumps(packet),capture_output=True,text=True,encoding='utf8',timeout=30)
        if result.returncode:
            raise RuntimeError(f'No acknowledgment for {op}')
        reply=json.loads(result.stdout)
        if reply.get('id')!=sid or reply.get('op')!=op or reply.get('ok') is not True:
            raise RuntimeError(f"Extension {op}: {reply.get('reason')} {reply.get('code')}")
        if op!='ping' and reply['instance']!=hello['instance']:raise RuntimeError('Extension restarted')
        return reply
    hello=call('ping')
    if ordinary_process()!=original:raise RuntimeError('Desktop changed during activation')
    folder=Path.home()/'AppData'/'Local'/'Cross-Agent'/'oss-workbuddy'/'receipts'
    folder.mkdir(parents=True,exist_ok=True)
    # A permanent reservation also blocks replay after a crash or uncertain send.
    with (folder/(request+'.json')).open('x',encoding='utf8') as out:
        json.dump(dict(desktopId=sid,after=after,requestId=request,model=args.model,
                       inputSha256=hashlib.sha256(task.encode()).hexdigest()),out)
    with (folder/(sid+'-'+(after or 'new')+'.turn')).open('x',encoding='ascii') as out:
        out.write(request)
    call('get' if after else 'create')
    if identity(sid,project=args.cwd,model=args.model)!=space:raise RuntimeError('Workspace changed')
    if ordinary_process()!=original:raise RuntimeError('Desktop changed before send')
    checkpoint(sid,after,args.cwd)
    with closing(wb.connect()) as db:
        config=db.execute('select model,thought_level,context_window from sessions where id=?',(sid,)).fetchone()
        if (not config or config['model']!=args.model or
            (args.thinking is not None and config['thought_level']!=args.thinking) or
            (args.context_window is not None and config['context_window']!=args.context_window)):
            raise RuntimeError('Desktop model settings not confirmed before send')
    call('send')
    deadline=time.monotonic()+7200
    while time.monotonic()<deadline:
        time.sleep(1)
        value=receipt(sid,after,task,args.cwd)
        if value:
            if (value['model']!=args.model or (args.thinking is not None and value['thinking']!=args.thinking)
                or (args.context_window is not None and value['contextWindow']!=args.context_window)):
                raise RuntimeError('Desktop settings changed during dispatch')
            if ordinary_process()!=original:raise RuntimeError('Desktop changed during turn')
            value.update(clientPid=original['pid'],clientStarted=original['started'],windowId=hello['instance'],
                         reused=not hello['activated'],extensionPid=hello['pid'],clientMode='extension',restarted=False)
            return dict(value,requestId=request)
    raise TimeoutError('Unconfirmed. Do not resend.')



if __name__=='__main__':
    parser=argparse.ArgumentParser(allow_abbrev=False)
    for k in ['desktop-id','request-id']:parser.add_argument('--'+k,type=uuid.UUID,required=True)
    parser.add_argument('--live',choices=['workbuddy'],required=True)
    parser.add_argument('--project',required=True)
    parser.add_argument('--after')
    parser.add_argument('--model')
    parser.add_argument('--thinking')
    parser.add_argument('--context-window',type=int)
    parser.add_argument('--allow-model',action='store_true')
    parser.add_argument('--title')
    args=parser.parse_args()
    sys.stdout.reconfigure(encoding='utf8')
    try:
        task=sys.stdin.buffer.read(48008).decode('utf-8-sig').replace('\r\n','\n').rstrip('\n')
        print(json.dumps(dispatch(args,task),ensure_ascii=False))
    except Exception as exc:
        sys.exit(f'{type(exc).__name__}: {exc}. Inspect {args.desktop_id} before retrying.')
