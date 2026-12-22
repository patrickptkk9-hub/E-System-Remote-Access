// E-System clip: lê e grava arquivos e texto na área de transferência do Windows,
// para o copiar e colar entre os dois computadores.
//
//   esystem-clip get          imprime "seq N", depois "F caminho" para cada arquivo
//                             copiado, ou "T base64" com o texto copiado
//   esystem-clip set LISTA    coloca na área de transferência os arquivos listados
//                             (um caminho por linha, UTF-8), como "copiar"; imprime "seq N"
//   esystem-clip text ARQ     coloca o texto do arquivo (UTF-8); imprime "seq N"
//
// Usa a API do Win32 direto (OpenClipboard/GetClipboardData), e não o OLE: o host do
// serviço roda como SYSTEM e o OLE não consegue ler o que o Explorer do usuário copiou.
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

    static void Out(string s)
    {
        var bytes = Encoding.UTF8.GetBytes(s + "\n");
        using (var o = Console.OpenStandardOutput()) o.Write(bytes, 0, bytes.Length);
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
            string cmd = args.Length > 0 ? args[0] : "get";
            if (cmd == "get")
            {
                var sb = new StringBuilder();
                Open();
                try
                {
                    sb.Append("seq ").Append(GetClipboardSequenceNumber()).Append('\n');
                    var fmts = new StringBuilder();
                    for (uint f0 = EnumClipboardFormats(0); f0 != 0; f0 = EnumClipboardFormats(f0)) fmts.Append(f0).Append(',');
                    sb.Append("formats ").Append(fmts).Append(" err ").Append(Marshal.GetLastWin32Error()).Append('\n');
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
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
