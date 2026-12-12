// E-System service: roda como LocalSystem e mantém o "host" do app aberto, como
// SYSTEM, na sessão que está no monitor (inclusive na tela de login, antes de
// alguém entrar no Windows). É isso que permite acessar o UAC e a tela de bloqueio.
//
//   esystem-service.exe install    instala e inicia o serviço
//   esystem-service.exe uninstall  para e remove o serviço
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Threading;

class ESystemService : ServiceBase
{
    public const string Name = "ESystemRemoteAccess";

    // ---------- Win32 ----------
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
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attrs, int level, int type, out IntPtr newToken);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr token, int infoClass, ref uint info, int len);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("userenv.dll", SetLastError = true)] static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
    [DllImport("userenv.dll", SetLastError = true)] static extern bool DestroyEnvironmentBlock(IntPtr env);

    const uint TOKEN_ALL_ACCESS = 0xF01FF;
    const uint MAXIMUM_ALLOWED = 0x02000000;
    const int TokenSessionId = 12;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x400;
    const uint NO_SESSION = 0xFFFFFFFF;

    // ---------- estado ----------
    readonly object sync = new object();
    Thread worker;
    volatile bool running;
    IntPtr child = IntPtr.Zero;
    uint childSession = NO_SESSION;
    readonly string dir = AppDomain.CurrentDomain.BaseDirectory;
    string logFile;

    public ESystemService()
    {
        ServiceName = Name;
        CanStop = true;
        CanHandleSessionChangeEvent = true;
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "E-System");
        Directory.CreateDirectory(data);
        logFile = Path.Combine(data, "service.log");
    }

    void Log(string msg)
    {
        try
        {
            if (File.Exists(logFile) && new FileInfo(logFile).Length > 512 * 1024) File.Delete(logFile);
            File.AppendAllText(logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + msg + Environment.NewLine);
        }
        catch (Exception) { }
    }

    string AppExe()
    {
        // o serviço fica em <instalação>\resources\native\
        string root = Path.GetFullPath(Path.Combine(dir, "..", ".."));
        return Path.Combine(root, "E-System-Remote-Access.exe");
    }

    protected override void OnStart(string[] args)
    {
        running = true;
        worker = new Thread(Loop);
        worker.IsBackground = true;
        worker.Start();
        Log("serviço iniciado");
    }

    protected override void OnStop()
    {
        running = false;
        KillChild();
        Log("serviço parado");
    }

    protected override void OnSessionChange(SessionChangeDescription d)
    {
        Log("sessão mudou: " + d.Reason + " " + d.SessionId);
    }

    void Loop()
    {
        while (running)
        {
            try
            {
                uint session = WTSGetActiveConsoleSessionId();
                lock (sync)
                {
                    bool alive = child != IntPtr.Zero && WaitForSingleObject(child, 0) != 0;
                    if (session != NO_SESSION && (!alive || session != childSession))
                    {
                        if (alive) KillChild();
                        StartChild(session);
                    }
                }
            }
            catch (Exception e) { Log("erro: " + e.Message); }
            Thread.Sleep(2000);
        }
    }

    void StartChild(uint session)
    {
        IntPtr token, dup, env = IntPtr.Zero;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, out token)) { Log("OpenProcessToken falhou " + Marshal.GetLastWin32Error()); return; }
        try
        {
            if (!DuplicateTokenEx(token, MAXIMUM_ALLOWED, IntPtr.Zero, 2, 1, out dup)) { Log("DuplicateTokenEx falhou " + Marshal.GetLastWin32Error()); return; }
            try
            {
                uint s = session;
                if (!SetTokenInformation(dup, TokenSessionId, ref s, 4)) { Log("SetTokenInformation falhou " + Marshal.GetLastWin32Error()); return; }
                CreateEnvironmentBlock(out env, dup, false);
                var si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
                si.lpDesktop = "winsta0\\default";
                PROCESS_INFORMATION pi;
                string exe = AppExe();
                string cmd = "\"" + exe + "\" --system-host --no-sandbox --disable-gpu";
                if (!CreateProcessAsUser(dup, exe, cmd, IntPtr.Zero, IntPtr.Zero, false, CREATE_UNICODE_ENVIRONMENT,
                        env, Path.GetDirectoryName(exe), ref si, out pi))
                {
                    Log("CreateProcessAsUser falhou " + Marshal.GetLastWin32Error() + " " + exe);
                    return;
                }
                CloseHandle(pi.hThread);
                child = pi.hProcess;
                childSession = session;
                Log("host aberto na sessão " + session + " (pid " + pi.dwProcessId + ")");
            }
            finally
            {
                if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
                CloseHandle(dup);
            }
        }
        finally { CloseHandle(token); }
    }

    void KillChild()
    {
        lock (sync)
        {
            if (child == IntPtr.Zero) return;
            // o host abre processos filhos (Chromium e o agente); fecha a árvore toda
            try
            {
                int pid = GetProcessId(child);
                var p = Process.Start(new ProcessStartInfo("taskkill", "/F /T /PID " + pid) { CreateNoWindow = true, UseShellExecute = false });
                if (p != null) p.WaitForExit(5000);
            }
            catch (Exception) { }
            TerminateProcess(child, 0);
            CloseHandle(child);
            child = IntPtr.Zero;
            childSession = NO_SESSION;
        }
    }

    [DllImport("kernel32.dll")] static extern int GetProcessId(IntPtr h);

    // ---------- instalar / remover ----------
    static int Sc(string args)
    {
        var p = Process.Start(new ProcessStartInfo("sc.exe", args) { CreateNoWindow = true, UseShellExecute = false });
        p.WaitForExit();
        return p.ExitCode;
    }

    static int Main(string[] args)
    {
        string exe = System.Reflection.Assembly.GetExecutingAssembly().Location;
        if (args.Length > 0 && args[0] == "install")
        {
            Sc("stop " + Name);
            Thread.Sleep(1000);
            Sc("delete " + Name);
            Thread.Sleep(500);
            int r = Sc("create " + Name + " binPath= \"\\\"" + exe + "\\\"\" start= auto DisplayName= \"E-System Remote Access\"");
            Sc("description " + Name + " \"Permite o acesso remoto pelo E-System, inclusive no UAC e na tela de bloqueio.\"");
            Sc("failure " + Name + " reset= 60 actions= restart/2000/restart/5000/restart/10000");
            Sc("start " + Name);
            return r;
        }
        if (args.Length > 0 && args[0] == "uninstall")
        {
            Sc("stop " + Name);
            Thread.Sleep(1500);
            return Sc("delete " + Name);
        }
        ServiceBase.Run(new ESystemService());
        return 0;
    }
}
