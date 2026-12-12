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
    return subprocess.run(['powershell', '-NoProfile', '-Command', cmd], capture_output=True, text=True).stdout.strip()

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
    print('RESULTADO:', json.dumps(results, ensure_ascii=False))
    hl = os.path.join(PD, 'E-System', 'host.log')
    if os.path.exists(hl):
        print('--- host.log ---')
        print(open(hl, encoding='utf-8', errors='replace').read()[-3000:])
    log = os.path.join(PD, 'E-System', 'service.log')
    if os.path.exists(log):
        print(open(log, encoding='utf-8', errors='replace').read()[-3000:])
    sys.exit(0 if all(results.get(k) for k in ['host_registrado', 'host_como_system', 'imagem', 'mouse', 'arquivos', 'tela_bloqueada']) else 1)

asyncio.run(main())
