[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-Hans.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português (Brasil)](README.pt-BR.md) · [हिन्दी](README.hi.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

<p align="center"><img src="apps/desktop/build/icon.png" width="112" alt="Ícone do Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Gerenciador local de contas e roteador de limites para o OpenAI Codex.</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Versão mais recente" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Somente local" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 ou posterior" /></a>
</p>

O Codex Multi-Account Auto-Switcher é um aplicativo de desktop open source para quem usa várias
contas do ChatGPT com o OpenAI Codex. Ele reúne gerenciamento de contas, acompanhamento de limites
de cinco horas e semanais, troca automática por modelo, failover seguro, estatísticas de tokens,
importação de `auth.json` e limpeza do armazenamento local do Codex em macOS e Windows.

Em termos de função, o app pode ser descrito como um roteador local de contas no estilo Sub2API para
o Codex: o pool de contas, o roteamento por cota e o failover rodam no seu computador, sem um
gateway hospedado. É um aplicativo independente focado no Codex, não o próprio projeto Sub2API.

[Versão mais recente](../../releases/latest) · [Instalação](docs/installation.md) · [Primeiros passos](docs/getting-started.md) · [Recuperação](docs/uninstall-and-recovery.md)

> Este é um projeto comunitário independente. Não é afiliado, endossado nem apoiado pela OpenAI.
> Consulte as notas de segurança e distribuição antes de instalar.

## Capturas de tela

O README reserva dois espaços para capturas da versão final. Depois da revisão visual, substitua as
descrições abaixo por imagens de `docs/assets/screenshots/`.

| Dashboard                                                                  | Troca automática                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Nomes, planos, limites de cinco horas e semanais, resets e ações da conta. | Pool de contas, compatibilidade de modelos, tentativas, saúde do roteador e conta em uso. |

## Por que este projeto

Normalmente o Codex usa um único login nativo. O aplicativo mantém várias contas do usuário em um
cofre local criptografado e adiciona uma integração reversível. Você pode continuar trocando contas
manualmente ou deixar o roteador escolher uma conta compatível para cada nova sessão, mantendo as
continuações na conta que aceitou a sessão.

## Recursos

- **Contas:** OAuth no navegador, importação explícita de `auth.json` e OAuth do Sub2API, armazenamento
  criptografado, identidade separada por workspace, reautorização, ativação/desativação, atualização
  e rotação segura de tokens.
- **Limites:** janelas de cinco horas e semanais, contagem regressiva, plano e tempo restante da
  assinatura, créditos de reset, capacidade agregada do pool, saúde e ordenação.
- **Dois modos:** troca automática pelo roteador loopback gerenciado ou troca manual nativa com troca
  segura da credencial e reinício do Codex.
- **Roteamento:** usar até ficar indisponível, maior saldo verificado, distribuição uniforme, contas
  compatíveis, contas gratuitas primeiro com pagas como fallback, pools somente pagos/Free, lista
  selecionada, prioridades P1–P5 e confirmação de acesso ao modelo.
- **Recuperação:** tentativas limitadas por solicitação e conta, intervalos fixos, resfriamento de limite,
  verificação de modelo, afinidade de sessão e bloqueio de replay após saída ou efeito colateral.
- **Uso:** atividade de todas as contas e métricas locais do roteador para solicitações, failover,
  trocas de conta e tokens input, cached input, output e reasoning.
- **Versões do Codex:** versões oficiais atuais e anteriores disponíveis na plataforma, versão instalada e links de download.
- **Limpeza:** inspeção do histórico local, proteção de chats ativos, snapshots verificados e remoção de sessões subagent ou arquivadas selecionadas.
- **Diagnóstico:** logs detalhados opcionais, exportações redigidas, saúde do roteador, menu da bandeja, notificações, inicialização com o sistema, atualizações manuais e `codex-routerctl`.
- **Modo de compatibilidade:** fallback HTTP-only para builds do Codex com problemas em WebSocket Responses ou sondagens de limite em segundo plano.
- **Idiomas:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 e 한국어.

## Download e instalação

Abra a [versão mais recente](../../releases/latest), baixe o arquivo da sua plataforma e verifique
`SHA256SUMS.txt` antes de abrir.

| Plataforma          | Arquivo                                                             |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

O tap público será indicado na página da versão. Depois de adicioná-lo, instale o Cask:

```sh
brew install --cask codex-multi-account-auto-switcher
```

Para remover o aplicativo e os dados do Homebrew:

```sh
brew uninstall --cask --zap codex-multi-account-auto-switcher
```

O Homebrew também fornece o comando de recuperação `codex-routerctl`. O Cask remove a quarentena
do aplicativo instalado, mas não cria uma assinatura confiável.

### Assinatura e primeiro lançamento

Os releases não possuem certificado de editor confiável nem notarização. Os bundles macOS têm apenas
assinatura ad-hoc de integridade. Verifique primeiro o checksum; o macOS pode mostrar o Gatekeeper e
o Windows o SmartScreen. Veja as etapas completas em [Instalação](docs/installation.md).

## Primeiros passos

1. Inicie o **Codex Multi-Account Auto-Switcher**.
2. Abra **Dashboard → Add account** e conclua a autorização no navegador.
3. Adicione as contas que você possui ou importe `auth.json` explicitamente.
4. Atualize os limites e escolha o pool.
5. Abra **Integration** e escolha **Automatic switching** ou **Native manual**.
6. Inicie o Codex e mantenha o Switcher na bandeja.

Para uma única conta, use **Use only this account** no Dashboard. No Native manual,
**Use and restart Codex** troca a credencial com o Codex parado. A troca de modo é reversível e
preserva as outras configurações do Codex.

## Como funciona a troca automática

- **Use until unavailable** mantém uma conta saudável até o provedor confirmar erro de limite ou rate limit.
- **Highest verified balance** escolhe a conta compatível com maior capacidade verificada; entre janelas diferentes, usa o menor percentual conhecido.
- **Distribute evenly** alterna novas sessões entre as contas elegíveis.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** e **Selected accounts** definem o pool; planos desconhecidos não são presumidos.
- As contas são separadas por workspace ou entitlement, além do e-mail. Assim, uma assinatura Plus
  pessoal e uma conta Team ou educacional com o mesmo e-mail podem manter limites e prioridades próprios.
- Cada conta tem uma prioridade de roteamento de **P1** a **P5**. O roteamento automático usa
  primeiro o nível de prioridade utilizável mais alto e depois aplica a estratégia escolhida nesse
  nível. Uma conta de alta prioridade indisponível não bloqueia níveis inferiores.
- O modelo selecionado nunca muda silenciosamente. Com a confirmação ativa, a conta precisa anunciar acesso ao modelo exato.
- A sessão permanece na conta aceita; uma continuation com anchor da conta não é transferida.

A recuperação é limitada: por padrão, 100 tentativas por solicitação, 5 por conta, 10 minutos e
intervalo fixo de 5 segundos; é possível configurar até 200 tentativas, 10 por conta, 30 minutos e
intervalo de 1–15 segundos. Um `Retry-After` limitado do provedor pode aumentar uma espera. Erros de
rede, timeout, 5xx e capacity são repetidos. Credencial inválida, limite esgotado confirmado e modelo
incompatível removem a conta imediatamente. Depois de uma saída visível ou evento de ferramenta, a
solicitação não é repetida em outra conta.

## Limites e uso

O Dashboard mostra o limite nativo e, no modo Automatic, uma linha **Pool** separada. Os percentuais
do pool são somados: `200%` representa dois limites completos entre as contas escolhidas. Dados de
cinco horas ausentes aparecem como desconhecidos, não como zero.

O Usage separa duas fontes:

- **All accounts:** atividade informada pelo Codex para todas as contas salvas. Funciona nos dois modos e pode incluir Native manual, mas pode atrasar e não trazer categorias.
- **Local router history:** dados exatos de solicitações, failover, trocas de conta, modelos, dias e tokens input, cached input, output e reasoning observados pelo Automatic. Prompts e respostas não são armazenados; Native manual pausa somente esta coleta detalhada.

## Limpeza e recuperação

**Storage** mede chats ativos, sessões subagent, arquivo, backups de integração e snapshots. Chats
principais ativos e registros desconhecidos ficam protegidos. É possível criar um snapshot verificado
antes da limpeza. Se a interface não iniciar, use `codex-routerctl doctor` e
`codex-routerctl disconnect`. Consulte [Desinstalação e recuperação](docs/uninstall-and-recovery.md).

## Recuperação

Antes de desinstalar, abra **Integration → Disconnect / restore native** e aguarde **Not connected**.
Se a interface não iniciar, `codex-routerctl` oferece `status`, `doctor`, `disconnect` e operações de
avaliação, visualização, restauração e reversão do histórico. No Homebrew o comando fica disponível
diretamente; na instalação macOS ele fica dentro do bundle.

## Privacidade e segurança

- Credenciais são criptografadas pelo armazenamento seguro do sistema e ficam no processo principal.
- O roteador e o callback OAuth escutam somente no loopback e usam uma capability local.
- IPC do renderer, logs e diagnósticos não incluem tokens, prompts ou respostas; logs detalhados são opcionais e temporários.
- Não há analytics, telemetry, SDK de anúncios, banco de dados na nuvem ou upload automático de crashes.
- O failover nunca ultrapassa o limite de uma saída visível ou efeito colateral.

Leia [PRIVACY.md](PRIVACY.md) e [SECURITY.md](SECURITY.md) antes de usar contas reais.

## Plataformas compatíveis

- macOS 26 Tahoe: Apple Silicon e Intel
- Windows 11: x64
- Uma versão atual do Codex compatível com o sistema operacional

Linux e Windows arm64 não fazem parte da versão 1. A compatibilidade de cada build do Codex está nas release notes.

## Documentação

- [Instalação e checksum](docs/installation.md)
- [Primeiros passos](docs/getting-started.md)
- [Atualizações manuais](docs/updates.md)
- [Limpeza do armazenamento](docs/storage-cleanup.md)
- [Desinstalação e recuperação](docs/uninstall-and-recovery.md)
- [Diagnóstico de desenvolvimento](docs/development-diagnostics.md)
- [Contribuição](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Desenvolvimento

Requisitos: Git e Node.js `22.20.0` com Corepack:

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

Verificações:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Veja [CONTRIBUTING.md](CONTRIBUTING.md) para packaging, smoke tests, diagnósticos e releases.

## Licença e não afiliação

Este projeto é distribuído sob a [GNU GPL v3 ou posterior](LICENSE). Codex, ChatGPT e OpenAI são marcas de seus
respectivos proprietários. O projeto não é afiliado, endossado nem apoiado pela OpenAI.
