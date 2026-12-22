# Teste de ponta a ponta no Windows (GitHub Actions), depois de instalar o app:
#  - o serviço abriu o host como SYSTEM e ele se registrou no servidor local;
#  - outra cópia do app conecta com ID e senha e recebe a imagem (captura pelo agente);
#  - o mouse remoto mexe o cursor de verdade;
#  - o painel de arquivos lista as pastas e baixa um arquivo;
#  - com a tela bloqueada, a imagem continua chegando (tela segura do Windows).
import asyncio, json, os, subprocess, sys, time
from playwright.async_api import async_playwright

PD = os.environ.get('ProgramData', r'C:\ProgramData')
results = {}

def ps(cmd):
    return subprocess.run(['powershell', '-NoProfile', '-STA', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + cmd], capture_output=True, text=True, encoding='utf-8', errors='replace').stdout.strip()

WIN_PS = r'''
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  public static int Apply(int cmd) {
    int n = 0;
    EnumWindows((h, l) => { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); var t = sb.ToString();
      if (IsWindowVisible(h) && t.EndsWith(" - E-System Remote Access")) { ShowWindow(h, 9); if (cmd == 1) MoveWindow(h, 704, 508, 320, 260, true); else MoveWindow(h, 0, 0, 1024, 740, true); n++; } return true; }, IntPtr.Zero);
    return n;
  }
}
"@
[W]::Apply(CMD)
'''

def show_session_window(cmd):
    print('janelas de acesso ajustadas:', ps(WIN_PS.replace('CMD', str(cmd))))


def host_state():
    import websocket  # websocket-client
    info = json.load(open(os.path.join(PD, 'E-System', 'host', 'local-api.json')))
    ws = websocket.create_connection(f"ws://127.0.0.1:{info['port']}", timeout=5)
    ws.send(json.dumps({'op': 'auth', 'token': info['token']}))
    st = json.loads(ws.recv())['state']
    ws.close()
    return st

async def main():
    st = None
    for _ in range(60):
        try:
            st = host_state()
            if st.get('status') == 'ready' and st.get('id'):
                break
        except Exception as e:
            pass
        time.sleep(2)
    print('estado do host do serviço:', st)
    results['host_registrado'] = bool(st and st.get('status') == 'ready')
    owner = ps("$p = Get-CimInstance Win32_Process -Filter \"Name='E-System-Remote-Access.exe'\" | Where-Object { $_.CommandLine -like '*system-host*' } | Select-Object -First 1; if ($p) { (Get-Process -IncludeUserName -Id $p.ProcessId).UserName + ' ' + $p.CommandLine }")
    print('processo do host:', owner)
    results['host_como_system'] = (st or {}).get('runAs', '').upper() == 'SYSTEM' or (st or {}).get('runAs', '').endswith('$')

    svc = ps("(Get-CimInstance Win32_Service -Filter \"Name='ESystemRemoteAccess'\").PathName").strip('"')
    exe = os.path.abspath(os.path.join(os.path.dirname(svc), '..', '..', 'E-System-Remote-Access.exe'))
    print('app instalado em:', exe)
    env = dict(os.environ, ESYSTEM_PROFILE=os.path.join(os.environ['TEMP'], 'esys-viewer'), ESYSTEM_SERVER='127.0.0.1')
    viewer = subprocess.Popen([exe, '--remote-debugging-port=9302'], env=env)
    time.sleep(8)

    async with async_playwright() as p:
        b = await p.chromium.connect_over_cdp('http://127.0.0.1:9302')
        home = [pg for c in b.contexts for pg in c.pages if 'index.html' in pg.url][0]
        await home.screenshot(path='e2e-home.png')
        print('janela do app:', await home.evaluate('esys.getState().then(s => JSON.stringify({id: s.id, status: s.status, service: s.serviceMode}))'))
        await home.evaluate(f"esys.connect('{st['id']}')")
        await asyncio.sleep(3)
        ses = [pg for c in b.contexts for pg in c.pages if 'session.html' in pg.url][0]
        await ses.fill('#pw', st['password'])
        await ses.click('#go')
        w = 0
        for _ in range(40):
            await asyncio.sleep(0.5)
            w = await ses.evaluate('video.videoWidth')
            if w: break
        print('imagem recebida:', w, 'x', await ses.evaluate('video.videoHeight'))
        results['imagem'] = w > 0
        await asyncio.sleep(2)
        await ses.screenshot(path='e2e-session.png')

        # mouse: manda o movimento pelo mesmo canal do app. O mouse local fica fora do
        # vídeo, senão o cursor de verdade (que passa por cima da própria janela) realimenta.
        await ses.evaluate("video.style.pointerEvents = 'none'")
        await ses.evaluate("dc.send(JSON.stringify({ e: 'mm', x: 0.3, y: 0.6 }))")
        await asyncio.sleep(1.5)
        pos = ps('Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; $s=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "$($p.X) $($p.Y) $($s.Width) $($s.Height)"')
        print('cursor:', pos)
        print('sessões:', ps("'eu=' + (Get-Process -Id $PID).SessionId + ' console=' + [string](Get-CimInstance Win32_Process -Filter \"Name='esystem-agent.exe'\" | ForEach-Object { $_.SessionId }) ; query user 2>&1 | Out-String"))
        x, y, sw, sh = map(int, pos.split())
        results['mouse'] = abs(x / sw - 0.3) < 0.03 and abs(y / sh - 0.6) < 0.03

        # qualidade: compara um quadro recebido com a tela de verdade (PSNR)
        txt = os.path.join(os.environ['TEMP'], 'qualidade.txt')
        open(txt, 'w').write(('Qualidade da imagem E-System 0123456789 abcdefghijklmnopqrstuvwxyz ÁÉÍÓÚ çãõ\n') * 40)
        subprocess.run(['powershell', '-NoProfile', '-Command', f"Start-Process notepad.exe -ArgumentList '{txt}' -WindowStyle Maximized"])
        await asyncio.sleep(2)
        show_session_window(1)  # janela de acesso pequena no canto; a comparação usa o resto da tela
        await asyncio.sleep(5)
        for _ in range(2):
            st_txt = await ses.evaluate("""(async () => { const st = await pc.getStats(); const o = {}; st.forEach(x => {
                if (x.type === 'inbound-rtp' && x.kind === 'video') Object.assign(o, { w: x.frameWidth, h: x.frameHeight, fps: x.framesPerSecond, kbytes: Math.round(x.bytesReceived / 1024), frames: x.framesDecoded, qp: x.framesDecoded ? +(x.qpSum / x.framesDecoded).toFixed(1) : null, codec: x.codecId, decoder: x.decoderImplementation });
                if (x.type === 'candidate-pair' && x.nominated) Object.assign(o, { rtt: x.currentRoundTripTime, inKbps: Math.round((x.availableIncomingBitrate || 0) / 1000) }); }); return JSON.stringify(o); })()""")
            print('estatísticas do vídeo:', st_txt)
            await asyncio.sleep(2)
        data_url = await ses.evaluate("(() => { const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight; c.getContext('2d').drawImage(video, 0, 0); return c.toDataURL('image/png'); })()")
        host_png = os.path.join(os.environ['TEMP'], 'tela-real.png')
        ps(f"Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0,0,0,0,$bmp.Size); $bmp.Save('{host_png}')")
        try:
            import base64, io
            import numpy as np
            from PIL import Image
            got = np.asarray(Image.open(io.BytesIO(base64.b64decode(data_url.split(',', 1)[1]))).convert('RGB'), dtype=np.float64)
            real = np.asarray(Image.open(host_png).convert('RGB'), dtype=np.float64)
            if got.shape == real.shape:
                got, real = got[:480, :680], real[:480, :680]
                diff = abs(got - real)
                print('pixels muito diferentes (>40): %.2f%%' % (100.0 * (diff.max(axis=2) > 40).mean()), 'diferença média:', round(diff.mean(), 2))
                mask = diff.max(axis=2) > 40
                ys, xs = np.nonzero(mask)
                if len(ys):
                    print('área com diferença: x', xs.min(), '-', xs.max(), ' y', ys.min(), '-', ys.max())
                for nome, img in (('RECEBIDA', got), ('REAL', real)):
                    buf = io.BytesIO()
                    Image.fromarray(np.ascontiguousarray(img[60:260, 0:340]).astype('uint8')).save(buf, 'PNG')
                    b64 = base64.b64encode(buf.getvalue()).decode()
                    for i in range(0, len(b64), 3000):
                        print('IMG_%s_%03d %s' % (nome, i // 3000, b64[i:i + 3000]), flush=True)
                # compara o brilho (luminância): o vídeo guarda a cor com menos detalhe
                # (4:2:0), então as franjas coloridas do ClearType somem; o texto não
                luma = lambda im: im[..., 0] * 0.299 + im[..., 1] * 0.587 + im[..., 2] * 0.114
                mse = ((luma(got) - luma(real)) ** 2).mean()
                psnr = 99.0 if mse == 0 else 10 * np.log10(255 ** 2 / mse)
                print('qualidade (PSNR do brilho, quanto maior melhor):', round(psnr, 1), 'dB', got.shape)
                results['qualidade'] = bool(psnr >= 33)
                Image.fromarray(got.astype('uint8')).crop((0, 0, 700, 400)).save('e2e-qualidade-recebida.png')
                Image.fromarray(real.astype('uint8')).crop((0, 0, 700, 400)).save('e2e-qualidade-real.png')
            else:
                print('tamanhos diferentes:', got.shape, real.shape)
                results['qualidade'] = False
        except Exception as e:
            print('erro ao medir a qualidade:', e)
            results['qualidade'] = False
        show_session_window(0)
        subprocess.run(['taskkill', '/F', '/IM', 'notepad.exe'], capture_output=True)
        await asyncio.sleep(1)

        # copiar e colar pelo host do serviço (SYSTEM)
        try:
            await ses.evaluate("esysClip._request({ op: 'clip-text', rid: 'tc1', text: 'daqui para lá 123 ção' })")
            await asyncio.sleep(0.5)
            got_clip = ps('Get-Clipboard -Raw')
            print('área de transferência lá depois de colar:', repr(got_clip))
            ok_a = got_clip.strip() == 'daqui para lá 123 ção'
            ps("Set-Clipboard -Value 'de lá para cá 456'")
            r = await ses.evaluate("esysClip._request({ op: 'clip-get', rid: 'tc2' })")
            print('copiado lá, lido pelo app:', r.get('kind'), repr(r.get('text')))
            ok_b = r.get('kind') == 'text' and r.get('text', '').strip() == 'de lá para cá 456'
            ps(f"Add-Type -AssemblyName System.Windows.Forms; $l = New-Object System.Collections.Specialized.StringCollection; [void]$l.Add('{txt}'); [System.Windows.Forms.Clipboard]::SetFileDropList($l)")
            print('lista de arquivos na área de transferência (PowerShell):', ps('(Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }) -join ";"'))
            clip_exe = os.path.join(os.path.dirname(svc), 'esystem-clip.exe')
            print('esystem-clip get (usuário do teste):', subprocess.run([clip_exe, 'get'], capture_output=True, text=True, encoding='utf-8', errors='replace').stdout[:300])
            r = await ses.evaluate("esysClip._request({ op: 'clip-get', rid: 'tc3' })")
            print('arquivo copiado lá:', r.get('kind'), [i.get('rel') for i in r.get('items', [])][:3], 'saída:', repr(r.get('raw')))
            ok_c = r.get('kind') == 'files'
            results['copiar_colar'] = ok_a and ok_b and ok_c
        except Exception as e:
            print('erro no copiar e colar:', e)
            results['copiar_colar'] = False

        # arquivos
        open(os.path.join(os.environ['PUBLIC'], 'Desktop', 'teste-esystem.txt'), 'w').write('arquivo de teste ' * 5000)
        await ses.evaluate("document.querySelector('#filesBtn').click()")
        await asyncio.sleep(2)
        roots = await ses.inner_text('#filesList')
        print('raiz dos arquivos:', roots.replace('\n', ' | '))
        await ses.evaluate("[...document.querySelectorAll('.frow')].find(r => r.innerText.includes('Área de trabalho')).click()")
        await asyncio.sleep(2)
        await ses.evaluate("[...document.querySelectorAll('.frow')].find(r => r.innerText.includes('teste-esystem.txt')).querySelector('[data-dl]').click()")
        await asyncio.sleep(4)
        tr = await ses.inner_text('#transfers')
        print('transferências:', tr.replace('\n', ' | '))
        results['arquivos'] = 'Salvo' in tr
        await ses.screenshot(path='e2e-files.png')

        # tela bloqueada
        subprocess.run(['rundll32.exe', 'user32.dll,LockWorkStation'])
        await asyncio.sleep(6)
        badge = await ses.evaluate("document.querySelector('#deskBadge').hidden ? '' : document.querySelector('#deskBadge').innerText")
        print('aviso de tela segura:', badge or '(nenhum)')
        results['tela_bloqueada'] = bool(badge)
        await ses.screenshot(path='e2e-locked.png')

    viewer.kill()
    print('RESULTADO:', json.dumps({k: bool(v) for k, v in results.items()}, ensure_ascii=False))
    hl = os.path.join(PD, 'E-System', 'host.log')
    if os.path.exists(hl):
        print('--- host.log ---')
        print(open(hl, encoding='utf-8', errors='replace').read()[-3000:])
    log = os.path.join(PD, 'E-System', 'service.log')
    if os.path.exists(log):
        print(open(log, encoding='utf-8', errors='replace').read()[-3000:])
    sys.exit(0 if all(results.get(k) for k in ['host_registrado', 'host_como_system', 'imagem', 'mouse', 'arquivos', 'tela_bloqueada', 'qualidade', 'copiar_colar']) else 1)

asyncio.run(main())
