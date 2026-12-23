<p align="center"><img src="src/ui/logo.png" width="140" alt="Logo do MELYX"></p>

# MELYX

YouTube Music e Spotify em um só app para Windows, com troca rápida entre os dois.

**[Baixar em melyx.vercel.app](https://melyx.vercel.app)**

[![Downloads](https://raw.githubusercontent.com/hyz-3/melyx-app/badges/downloads.svg)](https://github.com/hyz-3/melyx-app/releases/latest)

> **Projeto não oficial.** O MELYX não tem ligação com Google, YouTube ou Spotify, nem é apoiado por eles. As marcas pertencem aos seus donos.

## O que ele faz

- Um botão troca entre YT Music e Spotify, com as duas contas conectadas.
- Layout próprio para o YouTube Music: início, busca, biblioteca, playlists e player.
- Página da música com fila, letra, relacionados e vídeo, com legendas, modo teatro e tela cheia.
- Cria playlists, adiciona músicas e sugere outras para completar.
- Abre links dos dois serviços colados na busca.
- Continua tocando na bandeja com a janela fechada.
- Pode iniciar com o Windows.
- Atualiza sozinho.

O Spotify aparece pelo site oficial dele, dentro do app.

## Instalar

1. Baixe o `MELYX-Instalador.exe` em [melyx.vercel.app](https://melyx.vercel.app) ou na [última versão](https://github.com/hyz-3/melyx-app/releases/latest).
2. Escolha **Completa** (só para o seu usuário, sem pedir administrador) ou **Portátil** (tudo em uma pasta).

O instalador não tem assinatura digital da Microsoft, então o Windows pode mostrar "O Windows protegeu o computador". Só continue se você baixou o arquivo desta página ou do site do projeto.

Precisa de Windows 10 ou 11 de 64 bits e do WebView2, que normalmente já vem no sistema.

## Bom saber

- **API não oficial:** o layout do YouTube Music usa a API interna do site. Isso pode violar os termos do YouTube, e o app pode parar de funcionar se o site mudar.
- **Sem bloqueio de anúncios e sem downloads de músicas.**
- **Seus logins ficam no seu computador**, em `%LOCALAPPDATA%\MELYX` ou, na versão portátil, na pasta `dados`. Nunca compartilhe essa pasta.
- **Conexões do próprio app:** ele consulta o GitHub para procurar atualizações. O resto do tráfego é dos sites do YouTube Music e do Spotify.

## Atualizações

O app procura versões novas ao abrir e se atualiza sozinho na tela de abertura. Se abriu junto com o Windows, faz isso na bandeja, sem abrir janela. Depois, procura a cada 6 horas e mostra o botão **Atualizar**, para não cortar a música. Só aceita pacotes assinados com a chave do projeto (`src/update.pub`).

## Compilar

Precisa do [Rust](https://rustup.rs) com a variante `x86_64-pc-windows-gnu`. O Visual Studio não é necessário.

```powershell
.\build.ps1
```

O programa sai em `app\` e o instalador, em `MELYX-Instalador.exe`. O `release.ps1` gera e assina uma versão para publicar, e exige a chave privada do projeto.

## Licença

[GPL-3.0](LICENSE). Você pode usar, estudar e modificar. Quem distribuir uma versão modificada precisa abrir o código dela também.
