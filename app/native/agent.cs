// E-System agent: captura a tela e aplica mouse/teclado na área de trabalho ativa.
// Quando roda como SYSTEM (aberto pelo serviço), acompanha a troca para a tela do
// UAC e para a tela de bloqueio/login (desktop "Winlogon").
//
// Entrada (stdin, uma linha por comando):
//   m X Y         move o mouse (X, Y de 0 a 1 no monitor principal)
//   d B / u B     aperta / solta botão (0 esq, 1 meio, 2 dir)
//   w DY DX       roda do mouse
//   k SCAN EXT DOWN   tecla por scan code
//   t BASE64      digita texto (UTF-8)
//   c             Ctrl+Alt+Del
//   f FPS QUAL    começa a capturar a tela
//   s             para a captura
// Saída (stdout, binário): [uint32 tamanho][byte tipo][dados]
//   tipo 4 = partes da tela que mudaram (RGBA, sem perda), tipo 2 = nome da área de
//   trabalho atual (texto), tipo 3 = mensagem de diagnóstico
//   r             manda a tela inteira de novo
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Agent
{
    // ---------- Win32 ----------
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr hDesktop);
    [DllImport("user32.dll", SetLastError = true)] static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);
    [DllImport("msvcrt.dll", CallingConvention = CallingConvention.Cdecl)] static extern int memcmp(IntPtr a, IntPtr b, UIntPtr count);
    [DllImport("sas.dll")] static extern void SendSAS(bool asUser);

    const uint DESKTOP_ALL = 0x01FF;

    // ---------- área de trabalho ativa (por thread) ----------
    [ThreadStatic] static string threadDesktop;

    static string DesktopName(IntPtr h)
    {
        var sb = new StringBuilder(256);
        int needed;
        if (GetUserObjectInformation(h, 2, sb, sb.Capacity * 2, out needed)) return sb.ToString();
        return "";
    }

    // Prende a thread atual à área de trabalho que está recebendo entrada agora.
    static string SyncDesktop()
    {
        IntPtr h = OpenInputDesktop(0, false, DESKTOP_ALL);
        if (h == IntPtr.Zero) return threadDesktop ?? "";
        string name = DesktopName(h);
        if (name != threadDesktop)
        {
            if (SetThreadDesktop(h)) threadDesktop = name;
            else { Log("SetThreadDesktop(" + name + ") falhou, erro " + Marshal.GetLastWin32Error()); CloseDesktop(h); return threadDesktop ?? ""; }
            // o handle antigo fica com a thread; não fechamos o que está em uso
        }
        else CloseDesktop(h);
        return threadDesktop;
    }

    // ---------- saída ----------
    static readonly object outLock = new object();
    static Stream stdout;

    static void Emit(byte type, byte[] data, int len)
    {
        lock (outLock)
        {
            var header = new byte[5];
            BitConverter.GetBytes((uint)(len + 1)).CopyTo(header, 0);
            header[4] = type;
            stdout.Write(header, 0, 5);
            stdout.Write(data, 0, len);
            stdout.Flush();
        }
    }

    // ---------- entrada ----------
    static int sendFailures;
    static void Send(INPUT i)
    {
        uint n = SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
        if (n == 0 && sendFailures++ < 20) Log("SendInput falhou, erro " + Marshal.GetLastWin32Error() + ", desktop " + threadDesktop);
    }
    static void Log(string msg)
    {
        var b = Encoding.UTF8.GetBytes(msg);
        Emit(3, b, b.Length);
    }
    static INPUT Mouse(int dx, int dy, uint data, uint flags)
    {
        var i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags; return i;
    }
    static void Move(double nx, double ny)
    {
        int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        double px = Math.Max(0, Math.Min(1, nx)) * (w - 1), py = Math.Max(0, Math.Min(1, ny)) * (h - 1);
        int ax = (int)Math.Round((px - vx) * 65535.0 / Math.Max(1, vw - 1));
        int ay = (int)Math.Round((py - vy) * 65535.0 / Math.Max(1, vh - 1));
        Send(Mouse(ax, ay, 0, 0x0001 | 0x8000 | 0x4000));
    }
    static void Button(int b, bool down)
    {
        uint f = b == 2 ? (down ? 0x0008u : 0x0010u) : b == 1 ? (down ? 0x0020u : 0x0040u) : (down ? 0x0002u : 0x0004u);
        Send(Mouse(0, 0, 0, f));
    }
    static void Wheel(int dy, int dx)
    {
        if (dy != 0) Send(Mouse(0, 0, unchecked((uint)dy), 0x0800));
        if (dx != 0) Send(Mouse(0, 0, unchecked((uint)dx), 0x1000));
    }
    static void Key(int scan, bool ext, bool down)
    {
        var i = new INPUT(); i.type = 1; i.u.ki.wScan = (ushort)scan;
        i.u.ki.dwFlags = 0x0008u | (ext ? 0x0001u : 0u) | (down ? 0u : 0x0002u);
        Send(i);
    }
    static void Text(string s)
    {
        foreach (char c in s)
        {
            var a = new INPUT(); a.type = 1; a.u.ki.wScan = c; a.u.ki.dwFlags = 0x0004u; Send(a);
            var b = new INPUT(); b.type = 1; b.u.ki.wScan = c; b.u.ki.dwFlags = 0x0004u | 0x0002u; Send(b);
        }
    }
    static void CtrlAltDel()
    {
        try { SendSAS(false); }
        catch (Exception) { }
    }

    // ---------- captura ----------
    static volatile bool capturing;
    static volatile int fps = 20;
    static volatile int quality = 70;
    static Thread captureThread;

    // Captura sem perda: compara a tela em blocos de 64x64 e manda só as faixas que
    // mudaram, em RGBA cru. A compressão fica com o WebRTC (VP9), que trata bem texto.
    // Mensagem tipo 4: [u16 largura][u16 altura][u16 n] + n x ([u16 x][u16 y][u16 w][u16 h] + RGBA)
    const int TILE = 64;
    static volatile bool forceFull;

    static unsafe void CaptureLoop()
    {
        Bitmap bmp = null;
        byte[] cur = null, prev = null, outBuf = null;
        string lastDesktop = null;
        int w = 0, h = 0;

        while (capturing)
        {
            var start = DateTime.UtcNow;
            try
            {
                string desk = SyncDesktop();
                if (desk != lastDesktop)
                {
                    lastDesktop = desk;
                    var nb = Encoding.UTF8.GetBytes(desk);
                    Emit(2, nb, nb.Length);
                    forceFull = true;
                }
                int nw = GetSystemMetrics(0), nh = GetSystemMetrics(1);
                if (nw <= 0 || nh <= 0) { Thread.Sleep(200); continue; }
                if (bmp == null || nw != w || nh != h)
                {
                    if (bmp != null) bmp.Dispose();
                    w = nw; h = nh;
                    bmp = new Bitmap(w, h, PixelFormat.Format32bppRgb);
                    cur = new byte[w * h * 4];
                    prev = new byte[w * h * 4];
                    outBuf = new byte[6 + ((h + TILE - 1) / TILE) * 8 + w * h * 4];
                    forceFull = true;
                }
                using (var g = Graphics.FromImage(bmp))
                {
                    g.CopyFromScreen(0, 0, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
                }
                var rect = new Rectangle(0, 0, w, h);
                var bd = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
                try
                {
                    int stride0 = w * 4;
                    if (bd.Stride == stride0) Marshal.Copy(bd.Scan0, cur, 0, stride0 * h);
                    else for (int y = 0; y < h; y++) Marshal.Copy(bd.Scan0 + y * bd.Stride, cur, y * stride0, stride0);
                }
                finally { bmp.UnlockBits(bd); }

                bool full = forceFull;
                forceFull = false;
                int pos = 6, count = 0;
                fixed (byte* pc = cur, pp = prev, po = outBuf)
                {
                    int stride = w * 4;
                    int tilesX = (w + TILE - 1) / TILE;
                    for (int ty = 0; ty * TILE < h; ty++)
                    {
                        int y0 = ty * TILE, y1 = Math.Min(h, y0 + TILE);
                        int minTx = int.MaxValue, maxTx = -1;
                        if (full) { minTx = 0; maxTx = tilesX - 1; }
                        else
                        {
                            for (int tx = 0; tx < tilesX; tx++)
                            {
                                int x0 = tx * TILE, bytes = (Math.Min(w, x0 + TILE) - x0) * 4;
                                for (int y = y0; y < y1; y++)
                                {
                                    int off = y * stride + x0 * 4;
                                    if (memcmp((IntPtr)(pc + off), (IntPtr)(pp + off), (UIntPtr)(uint)bytes) != 0)
                                    {
                                        if (tx < minTx) minTx = tx;
                                        maxTx = tx;
                                        break;
                                    }
                                }
                            }
                        }
                        if (maxTx < 0) continue;
                        int rx = minTx * TILE, rw = Math.Min(w, (maxTx + 1) * TILE) - rx;
                        *(ushort*)(po + pos) = (ushort)rx;
                        *(ushort*)(po + pos + 2) = (ushort)y0;
                        *(ushort*)(po + pos + 4) = (ushort)rw;
                        *(ushort*)(po + pos + 6) = (ushort)(y1 - y0);
                        pos += 8;
                        for (int y = y0; y < y1; y++)
                        {
                            byte* src = pc + y * stride + rx * 4;
                            byte* dst = po + pos;
                            for (int x = 0; x < rw; x++)
                            {
                                dst[0] = src[2]; dst[1] = src[1]; dst[2] = src[0]; dst[3] = 255;
                                src += 4; dst += 4;
                            }
                            pos += rw * 4;
                        }
                        count++;
                    }
                    *(ushort*)(po) = (ushort)w;
                    *(ushort*)(po + 2) = (ushort)h;
                    *(ushort*)(po + 4) = (ushort)count;
                }
                if (count > 0)
                {
                    Emit(4, outBuf, pos);
                    var t = prev; prev = cur; cur = t;
                }
            }
            catch (Exception e)
            {
                // a troca de área de trabalho pode falhar por um instante; tenta de novo
                threadDesktop = null;
                forceFull = true;
                if (sendFailures++ < 40) Log("captura: " + e.Message);
                Thread.Sleep(100);
            }
            int wait = 1000 / Math.Max(1, fps) - (int)(DateTime.UtcNow - start).TotalMilliseconds;
            if (wait > 0) Thread.Sleep(wait);
        }
        if (bmp != null) bmp.Dispose();
    }

    static void StartCapture(int f, int q)
    {
        fps = Math.Max(1, Math.Min(60, f));
        quality = Math.Max(20, Math.Min(95, q));
        if (capturing) return;
        capturing = true;
        captureThread = new Thread(CaptureLoop);
        captureThread.IsBackground = true;
        captureThread.Start();
    }

    // ---------- principal ----------
    static int Main(string[] args)
    {
        SetProcessDPIAware();
        stdout = Console.OpenStandardOutput();
        Log("agente iniciado");

        if (args.Length > 0 && args[0] == "--test-capture")
        {
            // usado no teste automático: salva um quadro e diz a área de trabalho
            string desk = SyncDesktop();
            int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
            using (var bmp = new Bitmap(w, h))
            using (var g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(0, 0, 0, 0, new Size(w, h));
                bmp.Save(args.Length > 1 ? args[1] : "frame.jpg", ImageFormat.Jpeg);
            }
            Console.Error.WriteLine("desktop=" + desk + " size=" + w + "x" + h);
            return 0;
        }

        var inv = System.Globalization.CultureInfo.InvariantCulture;
        var stdin = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        string line;
        while ((line = stdin.ReadLine()) != null)
        {
            try
            {
                var p = line.Split(' ');
                if (p[0] != "f" && p[0] != "s") SyncDesktop();
                switch (p[0])
                {
                    case "m": Move(double.Parse(p[1], inv), double.Parse(p[2], inv)); break;
                    case "d": Button(int.Parse(p[1]), true); break;
                    case "u": Button(int.Parse(p[1]), false); break;
                    case "w": Wheel(int.Parse(p[1]), int.Parse(p[2])); break;
                    case "k": Key(int.Parse(p[1]), p[2] == "1", p[3] == "1"); break;
                    case "t": Text(Encoding.UTF8.GetString(Convert.FromBase64String(p[1]))); break;
                    case "c": CtrlAltDel(); break;
                    case "f": StartCapture(int.Parse(p[1]), int.Parse(p[2])); break;
                    case "s": capturing = false; break;
                    case "r": forceFull = true; break;
                }
            }
            catch (Exception e) { Log("comando '" + line + "': " + e.Message); threadDesktop = null; }
        }
        capturing = false;
        return 0;
    }
}
