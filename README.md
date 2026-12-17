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

### Copiar e colar entre os computadores

Funciona como no AnyDesk, com arquivos, pastas e texto:

- **Daqui para lá**: copie (Ctrl+C) no seu computador, clique na janela de acesso e cole (Ctrl+V) no outro.
- **De lá para cá**: copie (Ctrl+C) no outro computador, saia da janela de acesso e cole (Ctrl+V) no seu.

Um aviso no canto da janela mostra o andamento. Para mais de 2 GB de uma vez, use o botão **Arquivos**.

### UAC, tela de bloqueio e computador reiniciado

O instalador coloca um **serviço do Windows** ("E-System Remote Access"), que roda como SYSTEM, igual ao AnyDesk e ao RustDesk.
Por isso a instalação pede permissão de administrador. O serviço abre o atendimento dos acessos na tela que está no monitor. Assim, dá para:

- clicar em **Sim** nas janelas do UAC (administrador);
- desbloquear o computador digitando a senha do Windows;
- acessar depois de **reiniciar**, antes de alguém entrar no Windows.

Quando o outro computador está numa dessas telas, aparece um aviso amarelo no canto da janela de acesso.

Quando você fecha a janela do app, ele continua na bandeja, perto do relógio. Os acessos são atendidos pelo serviço, mesmo com o app fechado.

## Servidor

O servidor roda de graça na **Cloudflare** (Workers + Durable Objects), em
`https://esystem-server.patrickptkk9.workers.dev`. Ele é publicado sozinho pela Cloudflare
a cada alteração na pasta `server-cloudflare/`. O app já vem com esse endereço em `app/config.json`.

Abra o endereço no navegador: se aparecer *servidor ok*, está funcionando.

### TURN (opcional)

Na maioria das redes, os dois computadores se conectam direto. Em algumas redes mais fechadas
(por exemplo, certas operadoras de 4G), é preciso passar por um TURN. Para ligar o TURN da Cloudflare,
que é grátis até 1.000 GB por mês:

1. No painel da Cloudflare, abra **Realtime › TURN Server** e crie uma chave (TURN key).
2. Em **Workers & Pages › esystem-server › Settings › Variables and Secrets**, adicione dois segredos:
   `TURN_KEY_ID` (o ID da chave) e `TURN_KEY_TOKEN` (o token da chave).

### Outra opção: servidor próprio

A pasta `server/` tem a versão para uma VM Linux, como a Oracle Cloud. Ela vem com TURN próprio:

```bash
curl -fsSL https://raw.githubusercontent.com/patrickptkk9-hub/E-System-Remote-Access/main/server/instalar.sh | sudo bash
```

Para usar essa versão, troque o endereço em `app/config.json` pelo IP da VM, ou crie no GitHub a variável
`ESYSTEM_SERVER` em *Settings › Secrets and variables › Actions › Variables*.

## Instalador

A cada alteração, o GitHub Actions gera o instalador e testa num Windows de verdade:
acesso, mouse, arquivos e tela bloqueada. Se passar, ele publica em
**Releases › E-System Remote Access (última versão)**: `E-System-Remote-Access-Setup.exe`.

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
