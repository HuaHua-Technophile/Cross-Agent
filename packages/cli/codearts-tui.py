"""One authorized CodeArts TUI turn. No desktop UI, credential handling or permission grants."""
import importlib.metadata
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import threading
import time

HOME = Path.home()
EXE = HOME / '.codeartsdoer/installers/bin/codearts.exe'
PROFILE = HOME / '.local/share/opencode'
DB = PROFILE / 'opencode.db'
PROVIDER = 'huaweicloud-maas'
MODELS = ('deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214')
ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\].*?(?:\x07|\x1b\\)')


class Blocked(RuntimeError):
    pass


def permitted(path):
    # Only the exact, explicitly trusted project can be used, even if the
    # host has disabled global folder confirmations.
    try:
        settings = json.loads((PROFILE / 'settings.json').read_text(encoding='utf-8-sig'))
        folders = settings['security']['trustedFolders']
        return isinstance(folders, list) and any(isinstance(x, str) and Path(x) == path for x in folders)
    except (OSError, ValueError, TypeError, KeyError):
        return False


def catalog():
    try:
        data = json.loads((HOME / '.cache/opencode/models-cache.json').read_text(encoding='utf-8-sig'))
        items = []
        for key in MODELS:
            model = data['models'].get(key)
            if not isinstance(model, dict) or str(model.get('id')).lower() != key:
                continue
            window = model.get('limit', {}).get('context')
            items.append(dict(id=PROVIDER + '/' + key, name=model['id'], available=False,
                              contextWindow=window if type(window) is int and window > 0 else None,
                              thinkingLevels=[], contextWindows=[]))
        return items
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []


def check_path(path, identity):
    stat = path.stat()
    if (stat.st_dev, stat.st_ino) != identity or path.resolve(strict=True) != path or not permitted(path):
        raise Blocked('workspace-changed')


def selected(screen, display):
    if not isinstance(screen, str) or not display:
        return False
    tail = re.split(r'\bBuild\s+', screen, flags=re.I)
    # The hosted catalog can add the credit multiplier after the initial paint.
    suffix = r'(?:\s+\(\d+(?:\.\d+)?x\))?\s+huaweicloud-maas(?=\s|$)'
    return len(tail) > 1 and bool(re.match(re.escape(display) + suffix, tail[-1], re.I))


def check_terminal(proc, failed, screen):
    if not proc.isalive() or failed.is_set():
        raise Blocked('terminal-unavailable')
    if re.search(r'(?i)信任此文件夹|trust this folder', screen):
        raise Blocked('workspace-not-trusted')
    if re.search(r'(?i)请先登录|未登录|需要登录|please log in|authentication failed', screen):
        raise Blocked('authentication-required')


def missing_selection(screen, display):
    if '26.12.7' not in screen:
        return 'terminal-version-unconfirmed'
    if not re.search(r'\bBuild\s+', screen, re.I):
        return 'build-mode-unconfirmed'
    if not selected(screen, display):
        return 'model-unconfirmed'
    return 'model-not-stable'


def conflicting(row):
    if not isinstance(row, dict):
        return True
    if any(row.get(k) for k in ('cancelled', 'canceled', 'isError', 'is_error', 'error',
                                'permission_denials', 'permissionDenials')):
        return True
    if 'success' in row and row['success'] is not True:
        return True
    if any(row.get(k) not in (None, 0) for k in ('exitCode', 'exit_code')):
        return True
    return any(k in row and row[k] not in ('stop', 'complete', 'completed', 'success', 'end_turn', 'done')
               for k in ('status', 'stop_reason', 'stopReason', 'finishReason', 'finish_reason'))


def read_turn(db, directory, start, marker, query, model):
    if not db.in_transaction:
        db.execute('BEGIN')
        try:
            return _read_turn(db, directory, start, marker, query, model)
        finally:
            db.rollback()
    return _read_turn(db, directory, start, marker, query, model)


def _read_turn(db, directory, start, marker, query, model):
    users = db.execute("""SELECT s.id,m.id FROM session s JOIN message m ON s.id=m.session_id
        JOIN part p ON p.message_id=m.id AND p.session_id=s.id
        WHERE s.directory=? AND m.time_created>=? AND json_extract(m.data,'$.role')='user'
        AND json_extract(p.data,'$.type')='text' AND coalesce(json_extract(p.data,'$.synthetic'),0)=0
        AND instr(json_extract(p.data,'$.text'),?)>0""",
                       (directory, start - 1000, marker)).fetchall()
    if not users:
        return None
    if len(users) != 1:
        raise Blocked('ambiguous-input')
    sid, mid = users[0]
    parts = db.execute("""SELECT json_extract(data,'$.text') FROM part
        WHERE message_id=? AND session_id=? AND json_extract(data,'$.type')='text'
        AND coalesce(json_extract(data,'$.synthetic'),0)=0 ORDER BY id""",
                       (mid, sid)).fetchall()
    if [x[0] for x in parts] != [query]:
        raise Blocked('input-mismatch')
    rows = db.execute("""SELECT id,json_extract(data,'$.providerID'),json_extract(data,'$.modelID'),
        json_extract(data,'$.finish'),data FROM message
        WHERE session_id=? AND json_extract(data,'$.parentID')=? AND json_extract(data,'$.role')='assistant'
        ORDER BY time_created,id""", (sid, mid)).fetchall()
    for index, (rid, provider, actual, finish, raw) in enumerate(rows):
        row = json.loads(raw)
        if row.get('error') is not None or (finish and conflicting(row)):
            raise Blocked('assistant-error')
        if f'{provider}/{actual}' != model:
            raise Blocked('model-mismatch')
        if (index < len(rows)-1 and finish != 'tool-calls') or (finish and finish not in ('stop', 'tool-calls')):
            raise Blocked('unexpected-finish')
        if db.execute("""SELECT 1 FROM part WHERE session_id=? AND message_id=?
                AND json_extract(data,'$.type')='tool'
                AND coalesce(json_extract(data,'$.state.status'),'') != 'completed'""",
                      (sid, rid)).fetchone():
            if not finish and index == len(rows) - 1:
                return None
            raise Blocked('tool-failure')
    if not rows or rows[-1][3] != 'stop':
        return None
    rid, provider, actual, _, _ = rows[-1]
    if f'{provider}/{actual}' != model or sum(1 for row in rows if row[3] == 'stop') != 1:
        raise Blocked('terminal-mismatch')
    texts = db.execute("""SELECT json_extract(data,'$.text') FROM part
        WHERE session_id=? AND message_id=? AND json_extract(data,'$.type')='text'
        AND coalesce(json_extract(data,'$.ignored'),0)=0
        AND coalesce(json_extract(data,'$.synthetic'),0)=0 ORDER BY id""", (sid, rid)).fetchall()
    answer = ''.join(x[0] for x in texts)
    if answer.strip():
        return dict(sessionId=sid, runId=rid, model=model, answer=answer)
    return None


def validate(req):
    if req.get('action') not in ('send', 'probe') or not isinstance(req.get('cwd'), str) or not Path(req['cwd']).is_absolute():
        raise Blocked('invalid-request')
    if req.get('model') not in [PROVIDER + '/' + value for value in MODELS]:
        raise Blocked('invalid-model')
    if req['action'] == 'send':
        if req.get('live') is not True:
            raise Blocked('missing-live')
        if not isinstance(req.get('requestId'), str) or not re.fullmatch(
                r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', req['requestId'], re.I):
            raise Blocked('invalid-request')
        task = req.get('task')
        if not isinstance(task, str) or not task.strip() or len(task) > 11000 or re.search(
                r'[\x00-\x1f\x7f-\x9f\u2028\u2029]', task):
            raise Blocked('invalid-text')


def execute(req):
    validate(req)
    directory = Path(req['cwd'])
    info = directory.stat()
    identity = info.st_dev, info.st_ino
    check_path(directory, identity)
    if req['model'] not in [x['id'] for x in catalog()]:
        raise Blocked('unknown-cached-model')
    display = req['model'].split('/')[1]
    from winpty import PtyProcess
    proc = PtyProcess.spawn([str(EXE), '--pure', '--model', req['model']],
                            cwd=str(directory), dimensions=(42, 154))
    ring = ['']
    failed = threading.Event()

    def drain():
        try:
            while proc.isalive():
                ring[0] = (ring[0] + proc.read(4096))[-65536:]
        except (EOFError, OSError):
            failed.set()
    threading.Thread(target=drain, daemon=True).start()
    db = None
    try:
        deadline = time.monotonic() + 40
        ready = None
        screen = ''
        while time.monotonic() < deadline:
            screen = ' '.join(ANSI.sub('', ring[0]).split())
            check_terminal(proc, failed, screen)
            if selected(screen, display) and '26.12.7' in screen:
                ready = ready or time.monotonic()
                if time.monotonic() - ready > 1:
                    break
            else:
                ready = None
            time.sleep(.15)
        else:
            raise Blocked(missing_selection(screen, display))
        check_path(directory, identity)
        if req['action'] == 'probe':
            return dict(model=req['model'], selection='terminal-label', promptSent=False)
        db = sqlite3.connect(DB.as_uri() + '?mode=ro', uri=True, timeout=2)
        db.execute('pragma query_only=ON')
        marker = req['requestId']
        query = f'[Request {marker}] ' + req['task']
        start = int(time.time()*1000)
        screen = ' '.join(ANSI.sub('', ring[0]).split())
        check_terminal(proc, failed, screen)
        if not selected(screen, display):
            raise Blocked('model-changed')
        # Only write framed text to this dedicated, verified CLI stdin. No
        # foreground UI, clipboard or permission-confirmation interaction.
        proc.write('\x1b[200~' + query + '\x1b[201~')
        time.sleep(.5)
        check_path(directory, identity)
        screen = ' '.join(ANSI.sub('', ring[0]).split())
        check_terminal(proc, failed, screen)
        # The task itself cannot prove which model is active.
        if not selected(screen.replace(' '.join(query.split()), ''), display):
            raise Blocked('model-changed')
        proc.write('\r')
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            check_path(directory, identity)
            row = read_turn(db, str(directory), start, marker, query, req['model'])
            if row:
                return row
            if not proc.isalive() or failed.is_set():
                raise Blocked('terminal-exited')
            time.sleep(.45)
        raise Blocked('timeout-or-approval')
    finally:
        if db:
            db.close()
        if proc.isalive():
            try:
                proc.write('\x03')
                time.sleep(.45)
            finally:
                if proc.isalive():
                    proc.close(force=True)


def main():
    if os.name != 'nt' or not sys.flags.isolated or not sys.dont_write_bytecode:
        raise Blocked('unsupported-host')
    req = json.loads(sys.stdin.buffer.read(128000))
    try:
        version = importlib.metadata.version('pywinpty')
    except importlib.metadata.PackageNotFoundError:
        version = None
    if req['action'] in ('doctor', 'models'):
        out = dict(ptyReady=version == '3.1.2', catalogSource='local-cache',
                   workspaceTrusted=permitted(Path(req['cwd'])) if req.get('cwd') else None)
        if req['action'] == 'models':
            out['items'] = catalog()
        return out
    if version != '3.1.2':
        raise Blocked('pty-dependency')
    return execute(req)


if __name__ == '__main__':
    try:
        print(json.dumps(main(), ensure_ascii=True))
    except Blocked as exc:
        print(json.dumps(dict(blocked=str(exc))))
    except Exception:
        print(json.dumps(dict(blocked='unconfirmed')))
