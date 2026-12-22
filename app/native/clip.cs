// E-System clip: lê e grava arquivos e texto na área de transferência do Windows,
// para o copiar e colar entre os dois computadores.
//
//   esystem-clip get          imprime "seq N", depois "F caminho" para cada arquivo
//                             copiado, ou "T base64" com o texto copiado
//   esystem-clip set LISTA    coloca na área de transferência os arquivos listados
//                             (um caminho por linha, UTF-8), como "copiar"; imprime "seq N"
//   esystem-clip text ARQ     coloca o texto do arquivo (UTF-8); imprime "seq N"
//
// Usa a API do Win32 direto (OpenClipboard/GetClipboardData). Quando roda como SYSTEM
// (host do serviço), abre a si mesmo como o usuário logado: o Windows só entrega ao
// próprio usuário os arquivos que ele copiou (o SYSTEM vê só um formato interno do OLE).
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Clip
{
    const uint CF_UNICODETEXT = 13, CF_HDROP = 15;
    const uint GMEM_MOVEABLE = 0x0002;

    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint fmt);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint fmt);
    [DllImport("user32.dll", SetLastError = true)] static extern uint EnumClipboardFormats(uint fmt);
    [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint fmt, IntPtr mem);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr mem);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr mem);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr mem);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern uint DragQueryFile(IntPtr drop, uint index, StringBuilder file, uint len);

    static string outFile; // quando aberto pelo SYSTEM: grava a resposta aqui

    static void Out(string s)
    {
        var bytes = Encoding.UTF8.GetBytes(s + "\n");
        if (outFile != null) { File.WriteAllBytes(outFile, bytes); return; }
        using (var o = Console.OpenStandardOutput()) o.Write(bytes, 0, bytes.Length);
    }

    // ---------- rodar como o usuário logado ----------
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQueryUserToken(uint session, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("userenv.dll", SetLastError = true)] static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
    [DllImport("userenv.dll")] static extern bool DestroyEnvironmentBlock(IntPtr env);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    static bool IsSystem()
    {
        return System.Security.Principal.WindowsIdentity.GetCurrent().IsSystem;
    }

    // devolve null se não deu para rodar como o usuário (ninguém logado, por exemplo)
    static int? RunAsUser(string[] args)
    {
        IntPtr token;
        if (!WTSQueryUserToken(WTSGetActiveConsoleSessionId(), out token)) return null;
        string dir = Path.Combine(Environment.GetEnvironmentVariable("PUBLIC") ?? "C:\\Users\\Public", "E-System", "clip");
        Directory.CreateDirectory(dir);
        try
        {
            // o usuário precisa gravar a resposta nesta pasta criada pelo SYSTEM
            var acl = Directory.GetAccessControl(dir);
            var users = new System.Security.Principal.SecurityIdentifier("S-1-5-32-545");
            acl.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(users,
                System.Security.AccessControl.FileSystemRights.Modify,
                System.Security.AccessControl.InheritanceFlags.ContainerInherit | System.Security.AccessControl.InheritanceFlags.ObjectInherit,
                System.Security.AccessControl.PropagationFlags.None, System.Security.AccessControl.AccessControlType.Allow));
            Directory.SetAccessControl(dir, acl);
        }
        catch (Exception) { }
        string id = Guid.NewGuid().ToString("N");
        string outPath = Path.Combine(dir, id + ".out");
        var childArgs = new List<string> { "--out", outPath, args[0] };
        if (args.Length > 1)
        {
            string input = Path.Combine(dir, id + ".in");
            File.Copy(args[1], input);
            childArgs.Add(input);
        }
        string exe = System.Reflection.Assembly.GetExecutingAssembly().Location;
        var cmd = new StringBuilder("\"" + exe + "\"");
        foreach (var a in childArgs) cmd.Append(" \"").Append(a).Append('"');
        IntPtr env = IntPtr.Zero;
        try
        {
            CreateEnvironmentBlock(out env, token, false);
            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.lpDesktop = "winsta0\\default";
            PROCESS_INFORMATION pi;
            if (!CreateProcessAsUser(token, exe, cmd.ToString(), IntPtr.Zero, IntPtr.Zero, false, 0x08000400, env, dir, ref si, out pi))
                return null;
            CloseHandle(pi.hThread);
            WaitForSingleObject(pi.hProcess, 15000);
            uint code;
            GetExitCodeProcess(pi.hProcess, out code);
            CloseHandle(pi.hProcess);
            if (File.Exists(outPath))
            {
                var bytes = File.ReadAllBytes(outPath);
                using (var o = code == 0 ? Console.OpenStandardOutput() : Console.OpenStandardError()) o.Write(bytes, 0, bytes.Length);
            }
            else if (code != 0) Console.Error.WriteLine("Não deu para usar a área de transferência do usuário.");
            return (int)code;
        }
        finally
        {
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            CloseHandle(token);
            try { foreach (var f in Directory.GetFiles(dir, id + ".*")) File.Delete(f); } catch (Exception) { }
        }
    }

    static void Open()
    {
        for (int i = 0; ; i++)
        {
            if (OpenClipboard(IntPtr.Zero)) return;
            if (i >= 20) throw new Exception("A área de transferência está ocupada por outro programa.");
            Thread.Sleep(50);
        }
    }

    static IntPtr Global(byte[] data)
    {
        IntPtr h = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)(uint)data.Length);
        IntPtr p = GlobalLock(h);
        Marshal.Copy(data, 0, p, data.Length);
        GlobalUnlock(h);
        return h;
    }

    static void Put(uint fmt, byte[] data)
    {
        IntPtr h = Global(data);
        if (SetClipboardData(fmt, h) == IntPtr.Zero) GlobalFree(h);
    }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length > 2 && args[0] == "--out")
            {
                outFile = args[1];
                var rest = new string[args.Length - 2];
                Array.Copy(args, 2, rest, 0, rest.Length);
                args = rest;
            }
            else if (IsSystem() && args.Length > 0)
            {
                int? r = RunAsUser(args);
                if (r.HasValue) return r.Value;
            }
            string cmd = args.Length > 0 ? args[0] : "get";
            if (cmd == "get")
            {
                var sb = new StringBuilder();
                Open();
                try
                {
                    sb.Append("seq ").Append(GetClipboardSequenceNumber()).Append('\n');
                    IntPtr drop = GetClipboardData(CF_HDROP);
                    if (drop != IntPtr.Zero)
                    {
                        uint n = DragQueryFile(drop, 0xFFFFFFFF, null, 0);
                        for (uint i = 0; i < n; i++)
                        {
                            uint len = DragQueryFile(drop, i, null, 0);
                            var f = new StringBuilder((int)len + 1);
                            DragQueryFile(drop, i, f, len + 1);
                            sb.Append("F ").Append(f.ToString()).Append('\n');
                        }
                    }
                    else if (IsClipboardFormatAvailable(CF_UNICODETEXT))
                    {
                        IntPtr h = GetClipboardData(CF_UNICODETEXT);
                        IntPtr p = h == IntPtr.Zero ? IntPtr.Zero : GlobalLock(h);
                        if (p != IntPtr.Zero)
                        {
                            string t = Marshal.PtrToStringUni(p);
                            GlobalUnlock(h);
                            sb.Append("T ").Append(Convert.ToBase64String(Encoding.UTF8.GetBytes(t ?? ""))).Append('\n');
                        }
                    }
                }
                finally { CloseClipboard(); }
                Out(sb.ToString().TrimEnd('\n'));
                return 0;
            }
            if (cmd == "set" && args.Length > 1)
            {
                var list = new List<string>();
                foreach (var line in File.ReadAllLines(args[1], Encoding.UTF8))
                    if (line.Trim().Length > 0) list.Add(line.Trim());
                // DROPFILES (20 bytes) + caminhos em UTF-16, cada um terminado em \0, e \0 no fim
                var names = Encoding.Unicode.GetBytes(string.Join("\0", list.ToArray()) + "\0\0");
                var data = new byte[20 + names.Length];
                BitConverter.GetBytes(20).CopyTo(data, 0);   // pFiles
                BitConverter.GetBytes(1).CopyTo(data, 16);   // fWide
                names.CopyTo(data, 20);
                Open();
                try
                {
                    EmptyClipboard();
                    Put(CF_HDROP, data);
                    // "copiar" (e não "recortar") ao colar
                    Put(RegisterClipboardFormat("Preferred DropEffect"), new byte[] { 1, 0, 0, 0 });
                }
                finally { CloseClipboard(); }
                Out("seq " + GetClipboardSequenceNumber());
                return 0;
            }
            if (cmd == "text" && args.Length > 1)
            {
                string t = File.ReadAllText(args[1], Encoding.UTF8);
                Open();
                try
                {
                    EmptyClipboard();
                    if (t.Length > 0) Put(CF_UNICODETEXT, Encoding.Unicode.GetBytes(t + "\0"));
                }
                finally { CloseClipboard(); }
                Out("seq " + GetClipboardSequenceNumber());
                return 0;
            }
            Console.Error.WriteLine("uso: esystem-clip get | set LISTA | text ARQ");
            return 2;
        }
        catch (Exception e)
        {
            if (outFile != null) { try { File.WriteAllText(outFile, "erro " + e.Message); } catch (Exception) { } }
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
