// E-System clip: lê e grava arquivos e texto na área de transferência do Windows,
// para o copiar e colar entre os dois computadores.
//
//   esystem-clip get          imprime "seq N", depois "F caminho" para cada arquivo
//                             copiado, ou "T base64" com o texto copiado
//   esystem-clip set LISTA    coloca na área de transferência os arquivos listados
//                             (um caminho por linha, UTF-8), como "copiar"; imprime "seq N"
//   esystem-clip text ARQ     coloca o texto do arquivo (UTF-8); imprime "seq N"
using System;
using System.Collections.Specialized;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Clip
{
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();

    static void Out(string s)
    {
        var bytes = Encoding.UTF8.GetBytes(s + "\n");
        using (var o = Console.OpenStandardOutput()) o.Write(bytes, 0, bytes.Length);
    }

    static T Retry<T>(Func<T> f)
    {
        for (int i = 0; ; i++)
        {
            try { return f(); }
            catch (ExternalException) { if (i >= 9) throw; Thread.Sleep(60); }
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string cmd = args.Length > 0 ? args[0] : "get";
            if (cmd == "get")
            {
                var sb = new StringBuilder();
                sb.Append("seq ").Append(GetClipboardSequenceNumber()).Append('\n');
                bool files = Retry(() => Clipboard.ContainsFileDropList());
                if (files)
                {
                    foreach (var p in Retry(() => Clipboard.GetFileDropList())) sb.Append("F ").Append(p).Append('\n');
                }
                else if (Retry(() => Clipboard.ContainsText()))
                {
                    string t = Retry(() => Clipboard.GetText());
                    sb.Append("T ").Append(Convert.ToBase64String(Encoding.UTF8.GetBytes(t))).Append('\n');
                }
                Out(sb.ToString().TrimEnd('\n'));
                return 0;
            }
            if (cmd == "set" && args.Length > 1)
            {
                var list = new StringCollection();
                foreach (var line in File.ReadAllLines(args[1], Encoding.UTF8))
                    if (line.Trim().Length > 0) list.Add(line.Trim());
                var data = new DataObject();
                data.SetFileDropList(list);
                // "copiar" (e não "recortar") ao colar
                data.SetData("Preferred DropEffect", new MemoryStream(new byte[] { 1, 0, 0, 0 }));
                Retry(() => { Clipboard.SetDataObject(data, true); return true; });
                Out("seq " + GetClipboardSequenceNumber());
                return 0;
            }
            if (cmd == "text" && args.Length > 1)
            {
                string t = File.ReadAllText(args[1], Encoding.UTF8);
                Retry(() => { if (t.Length == 0) Clipboard.Clear(); else Clipboard.SetText(t); return true; });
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
