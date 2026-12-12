# E-System Remote Access

Acesso remoto simples: conecte com **ID e senha**, sem propaganda e sem precisar de conta.

![Tela inicial](docs/tela-escura.png)

## Como funciona

- **app/**: o programa do Windows (Electron). A mesma tela serve para acessar e para ser acessado.
- **server/**: um servidor pequeno que roda na sua Oracle Cloud. Ele só apresenta um computador ao outro.
  Depois disso, a imagem e o controle vão direto entre os dois (WebRTC). Se a rede não deixar, eles passam pelo TURN do próprio servidor.

Na tela inicial ficam:

- o campo para digitar o ID e conectar;
- o **ID** e a **senha** deste computador, lado a lado;
- **Criar senha permanente**: com ela você entra sempre com a mesma senha, e a senha temporária continua valendo;
- **Tamanho da tela**: Original (100%) ou Ajustar à janela;
- o **Histórico**, com bolinha verde para quem está online. Clique para conectar, ou clique com o botão direito para renomear, trocar o ícone ou remover;
- **Entrar**: uma conta opcional, guardada no seu servidor, para ter o mesmo histórico em todos os computadores;
- o tema: escuro, claro ou o mesmo do sistema.

Na janela de acesso, passe o mouse no topo da tela para abrir a barra. Nela ficam:

- **Arquivos**: navegue pelas pastas do outro computador, baixe arquivos (eles vão para `Downloads\E-System`) e envie arquivos pelo botão ou arrastando para a janela;
- **Ctrl+Alt+Del**: para a tela de login e de bloqueio;
- o tamanho da tela e o botão de desconectar.

### UAC, tela de bloqueio e computador reiniciado

O instalador coloca um **serviço do Windows** ("E-System Remote Access"), que roda como SYSTEM, igual ao AnyDesk e ao RustDesk.
Por isso a instalação pede permissão de administrador. O serviço abre o atendimento dos acessos na tela que está no monitor. Assim, dá para:

- clicar em **Sim** nas janelas do UAC (administrador);
- desbloquear o computador digitando a senha do Windows;
- acessar depois de **reiniciar**, antes de alguém entrar no Windows.

Quando o outro computador está numa dessas telas, aparece um aviso amarelo no canto da janela de acesso.

Quando você fecha a janela do app, ele continua na bandeja, perto do relógio. Os acessos são atendidos pelo serviço, mesmo com o app fechado.

## 1. Instalar o servidor na Oracle Cloud

1. Crie uma VM **Ubuntu** (a gratuita serve) e entre nela por SSH.
2. Rode:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/patrickptkk9-hub/E-System-Remote-Access/main/server/instalar.sh | sudo bash
   ```

3. No painel da Oracle, abra as portas que o script mostra no final, em *Rede › VCN › Lista de segurança › Regras de entrada*:
   `TCP 21200`, `TCP 3478`, `UDP 3478` e `UDP 50000-50100`.
4. Abra `http://IP-DA-VM:21200` no navegador. Se aparecer *servidor ok*, está funcionando.

## 2. Gerar o instalador com o endereço do servidor

1. No GitHub, abra **Settings › Secrets and variables › Actions › Variables** e crie a variável
   `ESYSTEM_SERVER` com o IP da VM (por exemplo `150.230.10.20`).
2. Abra **Actions › Instalador do Windows › Run workflow**. Ele também roda sozinho a cada alteração no código.
3. Quando terminar, baixe o instalador em **Releases › E-System Remote Access (última versão)**:
   `E-System-Remote-Access-Setup.exe`. Ele só é publicado lá se passar no teste automático no Windows
   (acesso, mouse, arquivos e tela bloqueada).

Se você instalar o app antes de configurar o servidor, a barra de baixo mostra *Servidor não configurado*.

## Limites conhecidos

- Ele mostra só o **monitor principal** do computador acessado.
- O Windows local fica com algumas teclas, como `Alt+Tab` e a tecla Windows, e elas não chegam ao computador acessado.
- A imagem é capturada por GDI (cerca de 20 quadros por segundo), então vídeo e jogos ficam travados. Para trabalho e suporte, funciona bem.
- Ainda não tem chat nem áudio.
- A conexão com o servidor não é criptografada (`ws://`). A imagem e o controle são criptografados pelo WebRTC.

## Rodar em desenvolvimento

```bash
cd server && npm install && npm start          # servidor local na porta 21200
cd app && npm install && ESYSTEM_SERVER=127.0.0.1 npm start
```
