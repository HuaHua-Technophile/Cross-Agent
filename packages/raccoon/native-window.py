"""Opt-in temporary loopback window. Only the process that launched it can close it."""
import argparse
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
EXE = Path(os.environ['ProgramFiles']) / '@raccoonoffice-desktop/商汤小浣熊.exe'
TICKET = Path(os.environ['TEMP']) / 'ca-raccoon-window.json'
PS = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
ENV = {k: os.environ[k] for k in (
    'SystemRoot', 'WINDIR', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PATH',
    'PATHEXT', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PROCESSOR_ARCHITECTURE', 'ComSpec'
) if k in os.environ}
NODE = shutil.which('node.exe', path=ENV['PATH'])
spec = importlib.util.spec_from_file_location('desktop_endpoint', ROOT / 'desktop_endpoint.py')
endpoint = importlib.util.module_from_spec(spec)
spec.loader.exec_module(endpoint)


def command(argv, **env):
    return subprocess.check_output(argv, env={**ENV, **env}, cwd=ROOT, timeout=25,
                                   creationflags=subprocess.CREATE_NO_WINDOW, stderr=subprocess.DEVNULL)


def desktop(script, **env):
    return command([PS, '-NoProfile', '-NonInteractive', '-Command',
                    "$ErrorActionPreference='Stop';" + script], CA_EXE=str(EXE), **env).strip()


def running():
    return desktop("""
    $name=[IO.Path]::GetFileNameWithoutExtension($env:CA_EXE)
    $session=[Diagnostics.Process]::GetCurrentProcess().SessionId
    $apps=@(Get-Process -Name $name -ErrorAction Ignore | Where-Object {$_.SessionId -eq $session})
    if ($apps.Count) {'present'} else {'absent'}
    """) != b'absent'


def compatible():
    if not NODE or not json.loads(command([NODE, ROOT / 'raccoon.cjs', '--compat'])).get('compatible'):
        raise RuntimeError('Unsupported Raccoon installation')
    desktop("""
    $s=Get-AuthenticodeSignature -LiteralPath $env:CA_EXE
    if ($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -ne '上海禹幻科技有限公司') {exit 1}
    """)


def idle():
    return (json.loads(command([NODE, ROOT / 'raccoon.cjs', '--active'])) == [] and
            json.loads(command([NODE, ROOT / 'raccoon-idle.cjs'])) is True)


def launch(*args):
    return subprocess.Popen([EXE, *args], env=ENV, cwd=EXE.parent, stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def wait_regular():
    desktop("""
    $name=[IO.Path]::GetFileNameWithoutExtension($env:CA_EXE)
    $session=[Diagnostics.Process]::GetCurrentProcess().SessionId
    for($i=0;$i -lt 40;$i++){
      $apps=@(Get-Process -Name $name -ErrorAction Ignore | Where-Object {
        $_.SessionId -eq $session -and $_.Path -eq $env:CA_EXE -and $_.MainWindowHandle -ne 0 -and $_.Responding})
      if($apps.Count -eq 1){
        $line=(Get-CimInstance Win32_Process -Filter ('ProcessId='+$apps[0].Id)).CommandLine
        if($line -and $line -notmatch '--remote-debugging|--inspect|--type='){exit 0}
      }
      Start-Sleep -Milliseconds 400
    }
    exit 1
    """)


def restore():
    compatible()
    if not running():
        launch()
    wait_regular()


def stop_child(child):
    # Retain Popen's process handle. Never terminate a PID obtained from a ticket.
    if child.poll() is not None:
        return
    desktop("""
    $app=Get-Process -Id ([int]$env:CA_PID)
    if($app.Path -ne $env:CA_EXE){exit 1}
    if($app.MainWindowHandle -ne 0){$null=$app.CloseMainWindow()}
    """, CA_PID=str(child.pid))
    try:
        child.wait(timeout=3)
    except subprocess.TimeoutExpired:
        if not idle():
            return
        # Raccoon may minimize to tray. Respect a visible quit dialog.
        desktop("""
        $app=Get-Process -Id ([int]$env:CA_PID)
        if($app.Path -ne $env:CA_EXE -or $app.MainWindowHandle -ne 0){exit 1}
        """, CA_PID=str(child.pid))
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=10)


def ticket():
    if TICKET.is_symlink() or not TICKET.is_file() or TICKET.stat().st_size > 512:
        raise RuntimeError('No valid temporary window ticket')
    data = json.loads(TICKET.read_text(encoding='utf8'))
    if set(data) != {'pid', 'port', 'expires'} or not all(type(v) is int and v > 0 for v in data.values()):
        raise RuntimeError('Invalid temporary window ticket')
    return data


def event_name(data):
    return 'Local\\CrossAgentRaccoon-{pid}-{port}-{expires}'.format(**data)


def finish(kernel):
    data = ticket()
    endpoint.verify_loopback(data['port'], data['pid'], EXE)
    kernel.OpenEventW.restype = ctypes.c_void_p
    event = ctypes.c_void_p(kernel.OpenEventW(2, False, event_name(data)))
    if not event:
        raise RuntimeError('The original watchdog is unavailable. Close this temporary client normally.')
    try:
        if not kernel.SetEvent(event):
            raise RuntimeError('Cannot request shutdown')
    finally:
        kernel.CloseHandle(event)
    print('Shutdown requested. Waiting for idle desktop and endpoint closure.', flush=True)
    deadline = time.monotonic() + 60
    while TICKET.exists():
        if time.monotonic() >= deadline:
            raise RuntimeError('Shutdown still unconfirmed. Keep the watchdog open until the client is idle.')
        time.sleep(.5)
    with socket.socket() as probe:
        probe.settimeout(1)
        if probe.connect_ex(('127.0.0.1', data['port'])) == 0:
            raise RuntimeError('Endpoint closure not confirmed')
    wait_regular()
    print('Endpoint closed. Regular client restored.', flush=True)


def dispatch_active(kernel, lease):
    if not lease.exists():
        return False
    try:
        pid = int(lease.read_text(encoding='ascii'))
    except FileNotFoundError:
        return False
    if not 0 < pid < 2**32:
        return True
    kernel.OpenProcess.restype = ctypes.c_void_p
    process = ctypes.c_void_p(kernel.OpenProcess(0x100000, False, pid))
    if not process:
        return ctypes.get_last_error() != 87
    try:
        return kernel.WaitForSingleObject(process, 0) != 0
    finally:
        kernel.CloseHandle(process)


def serve(kernel, seconds):
    if os.path.lexists(TICKET) or running():
        raise RuntimeError('Exit Raccoon completely before starting a temporary window.')
    compatible()
    if not idle():
        raise RuntimeError('Finish all turns before opening a temporary window')
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = probe.getsockname()[1]
    child = launch('--remote-debugging-address=127.0.0.1', f'--remote-debugging-port={port}')
    data = dict(pid=child.pid, port=port, expires=int((time.time()+seconds)*1000))
    deadline = time.monotonic()+seconds
    event = None
    registered = False
    try:
        for _ in range(40):
            if child.poll() is not None:
                raise RuntimeError('Temporary client exited before startup')
            try:
                endpoint.verify_loopback(port, child.pid, EXE)
                break
            except RuntimeError:
                time.sleep(.5)
        time.sleep(5)
        endpoint.verify_loopback(port, child.pid, EXE)
        kernel.CreateEventW.restype = ctypes.c_void_p
        event = ctypes.c_void_p(kernel.CreateEventW(None, True, False, event_name(data)))
        if not event or ctypes.get_last_error() == 183:
            raise RuntimeError('Unexpected watchdog event')
        with TICKET.open('x', encoding='utf8') as f:
            json.dump(data, f)
        registered = True
        print('Temporary window ready.', flush=True)
        while time.monotonic() < deadline and child.poll() is None and TICKET.exists():
            if kernel.WaitForSingleObject(event, 500) != 258:
                break
    finally:
        if event:
            kernel.CloseHandle(event)
        # Missing or malformed tickets never relinquish responsibility for our child.
        warned = False
        while child.poll() is None:
            try:
                lease = Path(str(TICKET) + f'.{child.pid}.{port}.active')
                if not dispatch_active(kernel, lease) and idle():
                    stop_child(child)
            except (ValueError, OSError, subprocess.SubprocessError):
                pass  # Never assume idle when a storage check fails.
            if child.poll() is None:
                if not warned:
                    print('Temporary client still open. Waiting for verified idle and safe closure.', flush=True)
                    warned = True
                time.sleep(3)
        if registered:
            try:
                time.sleep(2)
                restore()
            finally:
                try:
                    if TICKET.exists() and ticket() == data:
                        TICKET.unlink(missing_ok=True)
                except (RuntimeError, ValueError, OSError):
                    print('Ticket changed or inaccessible. Left untouched.', file=sys.stderr)
            print('Endpoint closed. Regular client restored.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(allow_abbrev=False)
    actions = parser.add_mutually_exclusive_group(required=True)
    actions.add_argument('--approved-temporary-debug', action='store_true')
    actions.add_argument('--finish', action='store_true')
    parser.add_argument('--seconds', type=int, default=180)
    args = parser.parse_args()
    if os.name != 'nt' or not sys.flags.isolated or not sys.dont_write_bytecode:
        parser.error('Use python -I -B on Windows')
    if not 60 <= args.seconds <= 900:
        parser.error('Duration must be 60-900 seconds')
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    try:
        if args.finish:
            finish(kernel)
        else:
            serve(kernel, args.seconds)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(str(error) if isinstance(error, RuntimeError) else 'Temporary window not confirmed.', file=sys.stderr)
        sys.exit(1)
