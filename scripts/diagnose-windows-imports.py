"""Report unavailable DLL imports when a Windows native test cannot start."""

import ctypes
import os
from pathlib import Path
import struct
import sys


def imports(path):
    data = path.read_bytes()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    optional = pe + 24
    is_64 = struct.unpack_from("<H", data, optional)[0] == 0x20B
    directories = optional + (112 if is_64 else 96)
    table_rva = struct.unpack_from("<I", data, directories + 8)[0]
    sections = optional + struct.unpack_from("<H", data, pe + 20)[0]
    mappings = []
    for index in range(struct.unpack_from("<H", data, pe + 6)[0]):
        virtual_size, rva, size, offset = struct.unpack_from(
            "<IIII", data, sections + index * 40 + 8
        )
        mappings.append((rva, max(size, virtual_size), offset))

    def offset(rva):
        for base, size, start in mappings:
            if base <= rva < base + size:
                return start + rva - base
        raise ValueError(f"Unmapped RVA: {rva:x}")

    def string(rva):
        start = offset(rva)
        return data[start:data.index(b"\0", start)].decode("ascii")

    cursor = offset(table_rva)
    while any(data[cursor:cursor + 20]):
        lookup, _, _, name, address = struct.unpack_from("<IIIII", data, cursor)
        entries = offset(lookup or address)
        names = []
        width = 8 if is_64 else 4
        while True:
            entry = int.from_bytes(data[entries:entries + width], "little")
            if not entry:
                break
            names.append(entry & 0xFFFF if entry >> (width * 8 - 1) else string(entry + 2))
            entries += width
        yield string(name), names
        cursor += 20


def main():
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LoadLibraryExW.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint]
    kernel.LoadLibraryExW.restype = ctypes.c_void_p
    kernel.GetProcAddress.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    kernel.GetProcAddress.restype = ctypes.c_void_p
    kernel.FreeLibrary.argtypes = [ctypes.c_void_p]
    kernel.GetModuleFileNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint]
    kernel.SetDllDirectoryW.argtypes = [ctypes.c_wchar_p]
    executables = list(Path(sys.argv[1]).rglob("lumo_lib-*.exe"))
    print(f"::notice title=Windows native diagnostics::Found {len(executables)} test executable(s)", flush=True)
    for executable in executables:
        kernel.SetDllDirectoryW(str(executable.parent.resolve()))
        os.environ["PATH"] = str(executable.parent.resolve()) + os.pathsep + os.environ["PATH"]
        pending = [executable]
        seen = set()
        while pending:
            current = pending.pop()
            if str(current).lower() in seen:
                continue
            seen.add(str(current).lower())
            inspect_imports(kernel, current, pending)


def inspect_imports(kernel, current, pending):
    try:
        dependencies = list(imports(current))
    except (ValueError, OSError, struct.error) as error:
        print(f"::warning title=Windows import inspection failed::{current}: {error}", flush=True)
        return
    if current.suffix.lower() == ".exe":
        print(f"::notice title=Windows native imports::{current}: {[dll for dll, _ in dependencies]}", flush=True)
    for dll, names in dependencies:
            module = kernel.LoadLibraryExW(dll, None, 1)
            if not module:
                print(f"::warning title=Windows native DLL unavailable::{dll} (error {ctypes.get_last_error()})", flush=True)
                continue
            try:
                source = ctypes.create_unicode_buffer(32768)
                kernel.GetModuleFileNameW(module, source, len(source))
                if source.value:
                    pending.append(Path(source.value))
                missing = []
                for name in names:
                    symbol = ctypes.c_char_p(name.encode()) if isinstance(name, str) else ctypes.c_void_p(name)
                    if not kernel.GetProcAddress(module, ctypes.cast(symbol, ctypes.c_void_p)):
                        missing.append(name)
                if missing:
                    print(f"::warning title=Windows native entry point unavailable::{source.value}: {missing}", flush=True)
            finally:
                kernel.FreeLibrary(module)


if __name__ == "__main__":
    main()
