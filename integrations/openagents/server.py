"""Single-user OpenAgents server. Run only as a child of the local chat host."""
from pathlib import Path
import asyncio
import json
import logging
import os
import re
import socket
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent
BASE = ROOT / 'engine'
WEB = BASE / 'web'
DATA = ROOT.parent / 'chat-data'
PORT = int(sys.argv[1])
if not 1024 <= PORT <= 65535:
    raise ValueError('Invalid chat port')
URL = f'http://127.0.0.1:{PORT}'
DATA.mkdir(exist_ok=True)
os.chdir(BASE / 'backend')
sys.path.insert(0, str(BASE / 'backend'))
os.environ.update(DATABASE_URL='sqlite:///' + (DATA / 'workspace.sqlite3').as_posix(),
    AUTH_MODE='workspace_token', ENFORCE_AGENT_LIFECYCLE_AUTH='true', IDENTITY_MODE='standalone', CORS_ORIGINS=URL,
    FRONTEND_BASE_URL=URL, FILE_STORAGE_BACKEND='local', FILE_STORAGE_PATH=str(DATA / 'files'),
    HOST='127.0.0.1', ROUTER_LLM_ENABLED='false', YUMI_ENABLED='false',
    THREADPOOL_TOKENS='8', BACKGROUND_JOBS_ENABLED='false', LIVE_STREAM_ENABLED='false',
    THREAD_COLLABORATION_ENABLED='true', NO_PROXY='localhost,127.0.0.1')
from app.main import app
from starlette.staticfiles import StaticFiles
from starlette.responses import PlainTextResponse, HTMLResponse, Response, FileResponse, RedirectResponse
import uvicorn

logging.getLogger('app').setLevel(logging.WARNING)
from starlette.datastructures import Headers, MutableHeaders

class Loopback:
    """Apply the same host and browser restrictions to HTTP and upgrades."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        kind = scope['type']
        if kind not in ('http', 'websocket'):
            return await self.app(scope, receive, send)
        headers = Headers(scope=scope)
        if (headers.getlist('host') != [f'127.0.0.1:{PORT}']
                or headers.getlist('origin') not in ([], [URL])
                or headers.getlist('sec-fetch-site') not in ([], ['none'], ['same-origin'])):
            if kind == 'websocket':
                return await send({'type': 'websocket.close', 'code': 1008})
            return await PlainTextResponse('Loopback only', 403)(scope, receive, send)

        async def respond(message):
            if message['type'] == 'http.response.start':
                out = MutableHeaders(scope=message)
                out['Referrer-Policy'] = 'no-referrer'
                out['X-Frame-Options'] = 'DENY'
                out['X-Content-Type-Options'] = 'nosniff'
                out['Cache-Control'] = 'no-store'
                if 'text/html' in out.get('content-type', ''):
                    out['Content-Security-Policy'] = f"default-src 'self'; connect-src 'self' ws://127.0.0.1:{PORT}; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
            await send(message)
        await self.app(scope, receive, respond)

app.add_middleware(Loopback)

@app.get('/cross-agent/open/{nonce}')
def open_once(nonce:str):
    if not re.fullmatch('[0-9a-f]{48}',nonce):
        return PlainTextResponse('Invalid launch ticket',404)
    ticket=DATA/('launch-'+nonce)
    try:
        if ticket.is_symlink() or ticket.stat().st_size > 32:
            return PlainTextResponse('Invalid launch ticket',410)
        expiry=int(ticket.read_text(encoding='ascii'))
        ticket.unlink()
    except (OSError,ValueError):
        return PlainTextResponse('Open again from Cross-Agent.',410)
    now=time.time()
    if not now < expiry <= now+60:
        return PlainTextResponse('Expired launch ticket',410)
    cfg=json.loads((DATA/'workspace.json').read_text(encoding='utf-8'))
    entry=json.dumps({'slug':cfg['workspaceId'],'token':cfg['token']},ensure_ascii=True).replace(chr(60), chr(92)+'u003c')
    return HTMLResponse('<!doctype html><meta name="referrer" content="no-referrer"><script>'
                    'const x='+entry+';sessionStorage.setItem("caChat",JSON.stringify(x));'
                    'location.replace("/#/"+encodeURIComponent(x.slug))</script>')

index=(WEB/'index.html').read_text(encoding='utf-8-sig').replace('http://127.0.0.1:17832',URL)
if URL not in index:
    raise RuntimeError("Frontend needs an explicit local API origin")
icons={name:ROOT/'icons'/(name+'.svg') for name in ('workbuddy','raccoon')}
icons['codex']=WEB/'icons/agents/codex.svg'
@app.get('/cross-agent/icons/{name}.svg')
def chat_icon(name:str):
    if name not in icons:return PlainTextResponse('Unknown icon',404)
    return FileResponse(icons[name],media_type='image/svg+xml')
@app.get('/index.html')
@app.get('/')
def chat_home():
    return HTMLResponse(index)


app.mount('/', StaticFiles(directory=WEB, html=True), name='oa-local-ui')


async def serve():
    # No shared health URL or port takeover. Report readiness via the inherited pipe.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind(('127.0.0.1', PORT))
        server = uvicorn.Server(uvicorn.Config(app, host='127.0.0.1', port=PORT,
            access_log=False, proxy_headers=False, log_level='warning'))

        def watch_parent():
            sys.stdin.buffer.read(1)
            server.should_exit = True

        threading.Thread(target=watch_parent, daemon=True).start()
        task = asyncio.create_task(server.serve(sockets=[sock]))
        while not server.started and not task.done():
            await asyncio.sleep(0.05)
        if server.started:
            print('CROSS_AGENT_CHAT_READY', flush=True)
        await task


if __name__ == '__main__' and '--check' not in sys.argv:
    asyncio.run(serve())
