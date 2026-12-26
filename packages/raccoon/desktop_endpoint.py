"""Check the OS owner and bind address of a pre-authorized Windows listener."""
import ctypes
from pathlib import Path
import socket
import struct


def require_watchdog(pid, port, expires):
    kernel = ctypes.WinDLL('kernel32')
    kernel.OpenEventW.restype = ctypes.c_void_p
    handle = ctypes.c_void_p(kernel.OpenEventW(0x100000, False,
        f'Local\\CrossAgentRaccoon-{pid}-{port}-{expires}'))
    if not handle:
        raise RuntimeError('Missing native watchdog')
    try:
        if kernel.WaitForSingleObject(handle, 0) != 258:
            raise RuntimeError('Window closing')
    finally:
        kernel.CloseHandle(handle)


def _listeners(family, port):
    # TCP_TABLE_OWNER_PID_LISTENER. The table can grow between the two calls.
    query = ctypes.windll.iphlpapi.GetExtendedTcpTable
    size = ctypes.c_ulong()
    for _ in range(4):
        buf = ctypes.create_string_buffer(size.value) if size.value else None
        result = query(buf, ctypes.byref(size), 0, family, 3, 0)
        if result == 122 and 4 <= size.value <= 16 * 1024 * 1024:
            continue
        if result or buf is None:
            break
        ipv4 = family == socket.AF_INET
        stride, addr, offset, owner = (24, 4, 8, 20) if ipv4 else (56, 0, 20, 52)
        count = struct.unpack_from('<I', buf)[0]
        if 4 + count * stride > len(buf):
            break
        for index in range(count):
            start = 4 + stride * index
            if struct.unpack_from('!H', buf, start + offset)[0] == port:
                address = buf[start + addr:start + addr + (4 if ipv4 else 16)]
                yield socket.inet_ntop(family, address), struct.unpack_from('<I', buf, start + owner)[0]
        return
    raise RuntimeError('Cannot confirm desktop listener')


def verify_loopback(port, pid, expected):
    if type(port) is not int or not 1024 <= port <= 65535 or type(pid) is not int or not 0 < pid < 2**32:
        raise ValueError('Invalid local endpoint')
    if list(_listeners(socket.AF_INET, port)) != [('127.0.0.1', pid)] or (
            socket.has_ipv6 and list(_listeners(socket.AF_INET6, port))):
        raise RuntimeError('Expected a private IPv4 loopback desktop listener')
    kernel = ctypes.WinDLL('kernel32')
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = ctypes.c_void_p(kernel.OpenProcess(0x1000, False, pid))
    if not handle:
        raise RuntimeError('Desktop process missing')
    try:
        image = ctypes.create_unicode_buffer(32768)
        size = ctypes.c_ulong(len(image))
        if not kernel.QueryFullProcessImageNameW(handle, 0, image, ctypes.byref(size)) or Path(image.value) != Path(expected):
            raise RuntimeError('Unexpected desktop process')
        times = [ctypes.c_ulonglong() for _ in range(4)]
        if not kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
            raise RuntimeError('Cannot verify desktop process lifetime')
        return times[0].value
    finally:
        kernel.CloseHandle(handle)
