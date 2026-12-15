import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { requireMigration } from '../migration/errors.js'
import type { ResetTree } from './ownedTree.js'

// Node's unlink is path-based and its opens share delete access. Keep a
// native handle table for the offline transaction. EOF releases all pins.
const source = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

public static class ResetHandles {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint Attributes, BirthLow, BirthHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
    uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref int flags, int size);

  static ulong Join(uint high, uint low) { return ((ulong)high << 32) | low; }
  static readonly Dictionary<string, SafeFileHandle> targets = new Dictionary<string, SafeFileHandle>();
  static readonly Dictionary<string, SafeFileHandle> parents = new Dictionary<string, SafeFileHandle>();

  static Info Inspect(SafeFileHandle h, bool directory) {
    Info i;
    if (h.IsInvalid || !GetFileInformationByHandle(h, out i)) throw new IOException("open");
    if ((i.Attributes & 0x410) != (directory ? 0x10 : 0) || (!directory && i.Links != 1))
      throw new IOException("type");
    return i;
  }

  static SafeFileHandle Open(string name, uint access, uint share = 1) {
    // OPEN_EXISTING, OPEN_REPARSE_POINT | BACKUP_SEMANTICS.
    return CreateFile(@"\\?\" + name, access, share, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
  }

  static void PinParent(string name) {
    if (name == null || parents.ContainsKey(name)) return;
    PinParent(Path.GetDirectoryName(name));
    // Allow publishing children (SQLite hard links), never FILE_SHARE_DELETE.
    var h = Open(name, 0x81, 3);
    Inspect(h, true);
    parents.Add(name, h);
  }

  static void Execute(string[] fields) {
    string name = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(fields[1]));
    if (fields[0] == "release") {
      parents[name].Dispose();
      parents.Remove(name);
      return;
    }
    if (fields[0] == "remove") {
      var target = targets[name];
      var info = Inspect(target, fields[2] == "directory");
      // FileDispositionInfoEx with IGNORE_READONLY_ATTRIBUTE for Git objects.
      bool readOnly = (info.Attributes & 1) != 0;
      int flags = readOnly ? 17 : 1;
      if (!SetFileInformationByHandle(target, readOnly ? 21 : 4, ref flags, 4))
        throw new IOException("disposition");
      target.Dispose();
      targets.Remove(name);
      return;
    }
    bool file = fields[0] == "file";
    bool keep = fields[0] == "keep";
    if (keep) PinParent(name);
    else {
      var parent = Path.GetDirectoryName(name);
      if (!parents.ContainsKey(parent) && !targets.ContainsKey(parent)) throw new IOException("identity");
    }
    // DELETE plus GENERIC_READ for files or LIST_DIRECTORY | READ_ATTRIBUTES for directories.
    var h = keep ? parents[name] : Open(name, file ? 0x80010000u : 0x10081u);
    var i = Inspect(h, !file);
    long birth = checked(((long)Join(i.BirthHigh, i.BirthLow) - 116444736000000000L) * 100);
    if (i.Volume != uint.Parse(fields[2]) || Join(i.IndexHigh, i.IndexLow) != ulong.Parse(fields[3])
        || birth != long.Parse(fields[4])) throw new IOException("identity");
    if (file) {
      using (var borrowed = new SafeFileHandle(h.DangerousGetHandle(), false))
      using (var stream = new FileStream(borrowed, FileAccess.Read))
      using (var hash = SHA256.Create()) {
        if (stream.Length != long.Parse(fields[5]) ||
            BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant() != fields[6])
          throw new IOException("content");
      }
    }
    if (!keep) targets.Add(name, h);
  }

  public static void Run() {
    string line;
    while ((line = Console.ReadLine()) != null) {
      try { Execute(line.Split(' ')); }
      catch (Exception e) {
        Console.WriteLine(e is IOException ? e.Message : "failed");
        return;
      }
      Console.WriteLine("ok");
    }
  }
}
'@
[ResetHandles]::Run()
`

export function openWindowsResetHandles(signal: AbortSignal) {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(source, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  const stop = () => { child.kill() }
  child.on('error', () => child.stdout.destroy())
  child.stdin.on('error', stop)
  signal.addEventListener('abort', stop, { once: true })
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function send(command: string, target: string, args: readonly (string | number)[]) {
    signal.throwIfAborted()
    child.stdin.write([command, Buffer.from(target).toString('base64'), ...args].join(' ') + '\n')
    const { value } = await replies.next()
    requireMigration(value !== 'identity' && value !== 'type', 'reset-storage-identity-changed')
    requireMigration(value !== 'content', 'reset-storage-content-changed')
    requireMigration(value === 'ok', 'reset-windows-handle-unavailable')
  }
  return {
    keep: (target: string, id: string[]) => send('keep', target, id),
    pin: (target: string, entry: ResetTree['entries'][number]) =>
      entry.kind === 'file' ? send('file', target, [...entry.id, entry.size, entry.sha256])
        : entry.retain ? send('keep', target, entry.id) : send('directory', target, entry.id),
    release: (target: string) => send('release', target, []),
    remove: (target: string, kind: string) => send('remove', target, [kind]),
    async close() {
      signal.removeEventListener('abort', stop)
      child.stdin.end()
      await closed
    },
  }
}
