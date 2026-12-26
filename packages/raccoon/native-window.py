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
import threading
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
    report = json.loads(command([NODE, ROOT / 'raccoon.cjs', '--compat'])) if NODE else {}
    if not report.get('compatible') or report.get('desktop') != '1.3.7' or report.get('agent') != '1.0.10':
        raise RuntimeError('Unsupported Raccoon installation')
    desktop(r"""
    $s=Get-AuthenticodeSignature -LiteralPath $env:CA_EXE
    if ($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -ne '上海禹幻科技有限公司') {exit 1}
    if((Get-Item -LiteralPath $env:CA_EXE).VersionInfo.ProductVersion -notmatch '^1\.3\.7(\.0)?$'){exit 1}
    """)


def idle():
    return (json.loads(command([NODE, ROOT / 'raccoon.cjs', '--active'])) == [] and
            json.loads(command([NODE, ROOT / 'raccoon-idle.cjs'])) is True)


# Only the normal, signed, argument-free main process is eligible. Electron
# subprocesses and Raccoon's own Node-mode helpers share the same executable.
ORDINARY = r"""
$session=[Diagnostics.Process]::GetCurrentProcess().SessionId
$name=[IO.Path]::GetFileName($env:CA_EXE)
$all=@(Get-CimInstance Win32_Process -Filter ("Name='"+$name+"' AND SessionId="+$session))
if (!$all.Count) { 'null'; exit 0 }
$res=Join-Path (Split-Path -Parent $env:CA_EXE) 'resources'
$agent=Join-Path $res 'box-agent-runtime\bin\box-agent-acp.exe'
$main=@()
$helpers=@()
foreach($row in $all){
  $line=$row.CommandLine
  if(!$line -or $row.ExecutablePath -ne $env:CA_EXE -or $line -match '--remote-debugging|--inspect'){exit 1}
  if($line -match '(?:^|\s)--type='){continue}
  $argsOnly=$line.Trim() -replace ('^"?'+[regex]::Escape($env:CA_EXE)+'"?(?:\s+|$)'),''
  if(!$argsOnly){$main+=@($row);continue}
  if($argsOnly -notmatch ('^"?'+[regex]::Escape($res)+'\\browser-(gateway|tools)\\bootstrap\.js"?(?:\s+|$)')){exit 1}
  $helpers+=@($row)
}
if ($main.Count -ne 1){exit 1}
$client=$main[0]
foreach($helper in $helpers){
  $parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$helper.ParentProcessId)
  if(!$parent -or $parent.ExecutablePath -ne $agent -or $parent.SessionId -ne $session -or
     $parent.ParentProcessId -ne $client.ProcessId){exit 1}
}
$owner=Invoke-CimMethod -InputObject $client -MethodName GetOwnerSid
if($owner.ReturnValue -ne 0 -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){exit 1}
$app=Get-Process -Id $client.ProcessId
$null=$app.Handle
$ticks=$app.StartTime.ToUniversalTime().Ticks.ToString()
if($app.Path -ne $env:CA_EXE -or $app.SessionId -ne $session -or !$app.Responding -or
   $app.StartTime.ToUniversalTime().Ticks - $client.CreationDate.ToUniversalTime().Ticks -notin 0..9){exit 1}
if($env:CA_ACTION -eq 'query'){
  @{pid=$app.Id; ticks=$ticks; visible=($app.MainWindowHandle -ne 0);
    hwnd=$app.MainWindowHandle.ToInt64().ToString()} | ConvertTo-Json -Compress
  exit 0
}
if($app.Id -ne [int]$env:CA_PID -or $ticks -ne $env:CA_TICKS -or $app.HasExited -or
   (Test-Path -LiteralPath $env:CA_TICKET)){exit 1}
if($env:CA_ACTION -eq 'close'){
  if($app.MainWindowHandle -eq 0 -or $app.MainWindowHandle.ToInt64().ToString() -ne $env:CA_HWND -or
     !$app.CloseMainWindow()){exit 1}
  $null=$app.WaitForExit(3000)
}elseif($env:CA_ACTION -eq 'tray'){
  $app.Refresh()
  if($app.MainWindowHandle -ne 0 -or $app.Path -ne $env:CA_EXE -or $app.HasExited){exit 1}
  $app.Kill()
  if(!$app.WaitForExit(7000)){exit 1}
}else{exit 1}
'null'
"""


def ordinary(action='query', expected=None):
    expected = expected or {}
    try:
        return json.loads(desktop(ORDINARY, CA_ACTION=action, CA_PID=str(expected.get('pid', 0)),
                                  CA_TICKS=expected.get('ticks', ''), CA_HWND=expected.get('hwnd', ''),
                                  CA_TICKET=str(TICKET)))
    except (ValueError, subprocess.SubprocessError) as error:
        raise RuntimeError('Cannot verify one idle ordinary Raccoon client. Close it normally first.') from error


def check_regular_windows(client, visible):
    # MainWindowHandle alone may miss owned dialogs or a disabled owner.
    user = ctypes.WinDLL('user32', use_last_error=True)
    windows = []

    @ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_ssize_t)
    def collect(hwnd, _):
        handle = ctypes.c_void_p(hwnd)
        pid = ctypes.c_ulong()
        if (user.IsWindowVisible(handle) and user.GetWindowThreadProcessId(handle, ctypes.byref(pid))
                and pid.value == client['pid']):
            windows.append(hwnd)
        return True

    if not user.EnumWindows(collect, 0):
        raise RuntimeError('Cannot verify desktop windows')
    expected = int(client['hwnd'])
    if visible:
        if windows != [expected] or not user.IsWindowEnabled(ctypes.c_void_p(expected)):
            raise RuntimeError('Main window changed, disabled or another dialog is visible')
    elif windows:
        raise RuntimeError('Visible window or dialog prevents tray restart')


def reveal_regular(client, stopping):
    # In 1.3.7 an argument-free second instance restores the original main
    # window. Never terminate a hidden PID merely because its image matches.
    check_regular_windows(client, False)
    if stopping.is_set() or os.path.lexists(TICKET):
        raise RuntimeError('Restart withdrawn before tray restore')
    secondary = launch()
    try:
        if secondary.wait(timeout=12) != 0:
            raise RuntimeError('Tray activation failed')
    except subprocess.TimeoutExpired as error:
        raise RuntimeError('Unconfirmed second instance. No process was stopped.') from error
    deadline = time.monotonic() + 10
    while not stopping.is_set() and not os.path.lexists(TICKET):
        current = ordinary()
        if not current or (current['pid'], current['ticks']) != (client['pid'], client['ticks']):
            raise RuntimeError('Original desktop changed during tray restore')
        if current['visible']:
            return current
        if time.monotonic() >= deadline:
            break
        stopping.wait(.25)
    raise RuntimeError('Original tray window did not become available')


def stop_regular(client, stopping):
    if stopping.is_set() or os.path.lexists(TICKET) or not idle():
        raise RuntimeError('Client changed or busy before restart')
    if not client['visible']:
        client = reveal_regular(client, stopping)
        print('Verified tray activation.', flush=True)
        if stopping.is_set() or os.path.lexists(TICKET) or not idle():
            raise RuntimeError('Client changed or became busy after tray restore')
    check_regular_windows(client, True)
    ordinary('close', client)
    if running():
        time.sleep(1)
        if running():
            # An idle close can minimize the desktop to its tray. Never touch
            # a visible dialog, a replacement PID, or any other process.
            if stopping.is_set() or os.path.lexists(TICKET) or not idle():
                raise RuntimeError('Client changed or became busy during restart')
            check_regular_windows(client, False)
            ordinary('tray', client)
    deadline = time.monotonic()+10
    while running():
        if time.monotonic() >= deadline:
            raise RuntimeError('Ordinary client did not exit cleanly')
        time.sleep(.5)


def watch_input(stopping):
    # Read from the OS descriptor so a daemon reader cannot hold Python's
    # buffered stdin lock during interpreter shutdown.
    try:
        data = b''
        while len(data) < 32:
            chunk = os.read(0, 32)
            if not chunk:
                break
            data += chunk
            if b'\n' in data:
                break  # "finish" or malformed input both withdraw consent.
    except OSError:
        pass
    finally:
        stopping.set()


def wait_closed(port):
    deadline = time.monotonic()+10
    while any(endpoint._listeners(socket.AF_INET, port)) or (
            socket.has_ipv6 and any(endpoint._listeners(socket.AF_INET6, port))):
        if time.monotonic() >= deadline:
            raise RuntimeError('Endpoint closure not confirmed')
        time.sleep(.2)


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
    wait_closed(data['port'])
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


def serve(kernel, seconds, auto=False):
    # Serialize preflight and restoration as well as the ticket lifetime.
    kernel.CreateMutexW.restype = ctypes.c_void_p
    ctypes.set_last_error(0)
    lock = ctypes.c_void_p(kernel.CreateMutexW(None, True, 'Local\\CrossAgentRaccoonWindow'))
    if not lock or ctypes.get_last_error() == 183:
        if lock:
            kernel.CloseHandle(lock)
        raise RuntimeError('Another window controller is active')
    stopping = threading.Event()
    try:
        if os.path.lexists(TICKET):
            raise RuntimeError('Existing Raccoon window ticket. Inspect the original process.')
        if auto:
            threading.Thread(target=watch_input, args=(stopping,), daemon=True).start()
        elif running():
            raise RuntimeError('Exit Raccoon completely before starting a temporary window.')
        compatible()
        if not idle():
            raise RuntimeError('Finish all turns before opening a temporary window')
        client = ordinary() if auto else None
        if stopping.is_set():
            raise RuntimeError('Auto restart requires an open control pipe')
        try:
            if client:
                stop_regular(client, stopping)
            if os.path.lexists(TICKET) or running() or not idle() or stopping.is_set():
                raise RuntimeError('Client changed before temporary launch')
            temporary_window(kernel, seconds, stopping)
        except BaseException:
            if auto and not running():
                restore()
            raise
    finally:
        kernel.ReleaseMutex(lock)
        kernel.CloseHandle(lock)


def temporary_window(kernel, seconds, stopping):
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
            if stopping.is_set():
                raise RuntimeError('Temporary startup withdrawn')
            if child.poll() is not None:
                raise RuntimeError('Temporary client exited before startup')
            try:
                endpoint.verify_loopback(port, child.pid, EXE)
                break
            except RuntimeError:
                time.sleep(.5)
        if stopping.wait(5):
            raise RuntimeError('Temporary startup withdrawn')
        endpoint.verify_loopback(port, child.pid, EXE)
        kernel.CreateEventW.restype = ctypes.c_void_p
        ctypes.set_last_error(0)
        event = ctypes.c_void_p(kernel.CreateEventW(None, True, False, event_name(data)))
        if not event or ctypes.get_last_error() == 183:
            raise RuntimeError('Unexpected watchdog event')
        with TICKET.open('x', encoding='utf8') as f:
            json.dump(data, f)
        registered = True
        print('Temporary window ready.', flush=True)
        while not stopping.is_set() and time.monotonic() < deadline and child.poll() is None and TICKET.exists():
            if kernel.WaitForSingleObject(event, 500) != 258:
                break
    finally:
        if event:
            kernel.SetEvent(event)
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
                    # The launcher can disappear while we wait for an in-flight turn.
                    # Broken diagnostic pipes must never abandon the watchdog.
                    try:
                        print('Temporary client still open. Waiting for verified idle and safe closure.',
                              file=sys.stderr, flush=True)
                    except (OSError, ValueError):
                        pass
                    warned = True
                time.sleep(3)
        if registered:
            try:
                time.sleep(2)
                try:
                    wait_closed(port)
                finally:
                    restore()
            finally:
                try:
                    if TICKET.exists() and ticket() == data:
                        TICKET.unlink(missing_ok=True)
                except (RuntimeError, ValueError, OSError):
                    print('Ticket changed or inaccessible. Left untouched.', file=sys.stderr)
            print('Endpoint closed. Regular client restored.', flush=True)
        else:
            wait_closed(port)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(allow_abbrev=False)
    actions = parser.add_mutually_exclusive_group(required=True)
    actions.add_argument('--approved-temporary-debug', action='store_true')
    actions.add_argument('--approved-auto-restart', action='store_true')
    actions.add_argument('--finish', action='store_true')
    parser.add_argument('--seconds', type=int, default=180)
    args = parser.parse_args()
    if os.name != 'nt' or not sys.flags.isolated or not sys.dont_write_bytecode:
        parser.error('Use python -I -B on Windows')
    maximum = 14400 if args.approved_auto_restart else 900
    if not 60 <= args.seconds <= maximum:
        parser.error(f'Duration must be 60-{maximum} seconds')
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    try:
        if args.finish:
            finish(kernel)
        else:
            serve(kernel, args.seconds, args.approved_auto_restart)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(str(error) if isinstance(error, RuntimeError) else 'Temporary window not confirmed.', file=sys.stderr)
        sys.exit(1)
