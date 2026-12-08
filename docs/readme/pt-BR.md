[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

Guias: [English](../guides/en.md) · [Русский](../guides/ru.md) · [简体中文](../guides/zh-Hans.md) · [Español](../guides/es.md) · [Deutsch](../guides/de.md) · [Français](../guides/fr.md) · [Português (Brasil)](../guides/pt-BR.md) · [हिन्दी](../guides/hi.md) · [日本語](../guides/ja.md) · [한국어](../guides/ko.md)

<p align="center"><img src="../../apps/desktop/build/icon.png" width="112" alt="Ícone do Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Gerenciador local de contas e roteador de limites para o OpenAI Codex.</p>

<p align="center">
  <a href="https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Versão mais recente" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Somente local" />
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 ou posterior" /></a>
</p>

O Codex Multi-Account Auto-Switcher é um aplicativo de desktop open source para quem usa várias
contas do ChatGPT com o OpenAI Codex. Ele reúne gerenciamento de contas, acompanhamento de cotas
informadas pelo provedor, troca automática por modelo, failover seguro, estatísticas de tokens,
importação de `auth.json` e limpeza do armazenamento local do Codex em macOS e Windows.

Em termos de função, o app pode ser descrito como um roteador local de contas no estilo Sub2API para
o Codex: o pool de contas, o roteamento por cota e o failover rodam no seu computador, sem um
gateway hospedado. É um aplicativo independente focado no Codex, não o próprio projeto Sub2API.

[Versão mais recente](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) · [Guia de uso](../guides/pt-BR.md) · [Instalação em inglês](../installation.md) · [Recuperação em inglês](../uninstall-and-recovery.md)

> Este é um projeto comunitário independente. Não é afiliado, endossado nem apoiado pela OpenAI.
> Consulte as notas de segurança e distribuição antes de instalar.

## Por que este projeto

Normalmente o Codex usa um único login nativo. O aplicativo mantém várias contas do usuário em um
cofre local criptografado e adiciona uma integração reversível. Você pode continuar trocando contas
manualmente ou deixar o roteador escolher uma conta compatível para novas tarefas. Contas de sessão
saudáveis são preferidas; continuações que dependem de uma âncora de resposta pertencente a uma
conta exigem seu proprietário verificado.

## Recursos

- **Contas:** OAuth no navegador, importação explícita de `auth.json` e OAuth do Sub2API, armazenamento
  criptografado, identidade separada por workspace, reautorização, ativação/desativação, atualização
  e rotação segura de tokens.
- **Limites:** janelas informadas pelo provedor, incluindo as de cinco horas e semanais quando disponíveis, contagem regressiva, plano e tempo restante da
  assinatura, créditos de reset, capacidade agregada do pool, saúde e ordenação.
- **Dois modos:** troca automática pelo roteador loopback gerenciado ou troca manual nativa com troca
  segura da credencial e reinício do Codex.
- **Roteamento:** usar até ficar indisponível, maior saldo verificado, distribuição uniforme, contas
  compatíveis, contas gratuitas primeiro com pagas como fallback, pools somente pagos/Free, lista
  selecionada, prioridades P1–P5 e confirmação de acesso ao modelo.
- **Recuperação:** tentativas limitadas por solicitação e conta, intervalos-base configuráveis, resfriamento de limite,
  verificação de modelo, afinidade de sessão e bloqueio de replay após saída ou efeito colateral.
- **Uso:** atividade de todas as contas e métricas locais do roteador para solicitações, failover,
  trocas de conta e tokens input, cached input, output e reasoning.
- **Versões do Codex:** versões oficiais atuais e anteriores disponíveis na plataforma, versão instalada e links de download.
- **Limpeza:** inspeção do histórico local, proteção de chats ativos, snapshots verificados e remoção de sessões subagent ou arquivadas selecionadas.
- **Diagnóstico:** logs detalhados opcionais, exportações com dados sensíveis ocultados, saúde do roteador, menu da bandeja, notificações, inicialização com o sistema, atualizações manuais e `codex-routerctl`.
- **Roteamento HTTP por padrão:** o modo padrão usa HTTP Responses e verificações de cota em segundo plano;
  o modo de compatibilidade mantém HTTP e desativa as verificações em segundo plano.
- **Idiomas:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 e 한국어.

## Download e instalação

Abra a [versão mais recente](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest), baixe o arquivo da sua plataforma e verifique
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

Para remover o aplicativo mantendo os dados locais:

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

Desconecte a integração antes de desinstalar. Adicione `--zap` somente se quiser excluir
permanentemente o cofre salvo, configurações, logs e dados de recuperação padrão; guarde os
backups necessários. Consulte o [guia de uso](../guides/pt-BR.md) para remoção e recuperação seguras.

O Homebrew também fornece o comando de recuperação `codex-routerctl`. O Cask remove a quarentena
do aplicativo instalado, mas não cria uma assinatura confiável.

### Assinatura e primeiro lançamento

Os releases não possuem certificado de editor confiável nem notarização. Os bundles macOS têm apenas
assinatura ad-hoc de integridade; os instaladores Windows não são assinados. Verifique primeiro o
checksum; o macOS pode mostrar o Gatekeeper e o Windows o SmartScreen. Veja as etapas completas
em [Instalação em inglês](../installation.md).

## Primeiros passos

1. Inicie o **Codex Multi-Account Auto-Switcher**.
2. Abra **Dashboard → Add account** e conclua a autorização no navegador.
3. Adicione as contas que você possui ou importe `auth.json` explicitamente.
4. Atualize os limites e escolha o pool.
5. Abra **Integration** e escolha **Automatic switching** ou **Native manual**.
6. Inicie o Codex e mantenha o Switcher na bandeja.

Para uma única conta, use **Use only this account** no Dashboard. No Native manual,
**Use and restart Codex** troca a credencial com o Codex parado. A troca de modo é reversível e
preserva as outras configurações do Codex. Conclua ou pause tarefas importantes antes de reiniciar:
quando o Codex faz parte do ChatGPT, o reinício pode fechar todo o aplicativo ChatGPT. Consulte o
[guia de uso](../guides/pt-BR.md) para reservas da conta de interface, conflitos de tokens e recuperação.

## Como funciona a troca automática

- **Usar até ficar indisponível** mantém uma conta saudável até o provedor confirmar erro de limite ou rate limit.
- **Maior saldo verificado** escolhe a conta compatível com maior capacidade verificada; entre janelas diferentes, usa o menor percentual conhecido.
- **Distribuir uniformemente** alterna novas sessões entre as contas elegíveis.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** e **Selected accounts** definem o pool; planos desconhecidos não são presumidos.
- As contas são separadas por workspace ou entitlement, além do e-mail. Assim, uma assinatura Plus
  pessoal e uma conta Team ou educacional com o mesmo e-mail podem manter limites e prioridades próprios.
- Cada conta tem uma prioridade de roteamento de **P1** a **P5**. O roteamento automático usa
  primeiro o nível de prioridade utilizável mais alto e depois aplica a estratégia escolhida nesse
  nível. Uma conta de alta prioridade indisponível não bloqueia níveis inferiores.
- O modelo selecionado nunca muda silenciosamente. Com a confirmação ativa, a conta precisa anunciar acesso ao modelo exato.
- A conta que aceitou a sessão é preferida enquanto estiver elegível; caso contrário, solicitações
  sem âncora seguem as regras atuais. Continuações que dependem de `previous_response_id` exigem
  um proprietário verificado; somente uma recuperação comprovadamente segura com a entrada
  completa pode remover uma âncora obsoleta.

Os modelos são descobertos no catálogo ativo do Codex de cada conta. Se a descoberta estiver
indisponível, o seletor usa o cache local do Codex e depois uma lista de emergência incluída que
contém GPT-6.1 Sol. Essas entradas não comprovam acesso da conta nem substituem o modelo
configurado. O fallback de GPT-6.1 Sol usa metadados do cliente Codex CLI 0.159.2, não os limites
de contexto da API pública.

A recuperação é limitada: por padrão, 100 tentativas por solicitação, 5 por conta, 8 horas e
intervalo-base de 5 segundos; é possível configurar até 5.000 tentativas, 10 consecutivas por conta, uma janela de recuperação mais curta e
intervalo-base de 1–15 segundos. Algumas vias de repetição variam ligeiramente a espera.
Um `Retry-After` limitado do provedor pode aumentá-la, mas não ultrapassar o prazo total. Erros de
rede, timeout, 5xx e capacity são repetidos. Credenciais comprovadamente inválidas, limite esgotado
e modelo incompatível excluem a conta. Nas vias compatíveis, um 401 pode causar uma única renovação
e uma repetição segura com um novo token, somente se o Switcher gerenciar sua rotação. O Switcher
não renova dessa forma tokens nativos gerenciados pelo Codex. Depois de uma saída visível ou evento
de ferramenta, a solicitação não é repetida em outra conta.
A recuperação longa exige a conexão original: cancelar, desconectar ou reiniciar a encerra.
Ela não retoma turnos encerrados. Consulte as [configurações de recuperação em inglês](../getting-started.md#priorities-ownership-and-recovery).

## Limites e uso

O Dashboard mostra o limite nativo e, no modo Automatic, uma linha **Pool** separada. Os percentuais
do pool são somados: `200%` representa dois limites completos entre as contas escolhidas. Dados de
cinco horas ausentes aparecem como desconhecidos, não como zero.

O Usage separa duas fontes:

- **All accounts:** atividade informada pelo Codex para todas as contas salvas. Funciona nos dois modos e pode incluir Native manual, mas pode atrasar e não trazer categorias.
- **Local router history:** dados exatos de solicitações, failover, trocas de conta, modelos, dias e tokens input, cached input, output e reasoning observados pelo Automatic. Prompts e respostas não são armazenados; Native manual pausa somente esta coleta detalhada.

## Limpeza e recuperação

**Storage** mede chats ativos, sessões subagent, arquivo, backups de integração e snapshots. Chats
principais ativos e registros desconhecidos ficam protegidos. A limpeza selecionada pode criar
primeiro um snapshot verificado; restauração e exclusão continuam explícitas. Se a interface não
iniciar, comece pelas verificações somente de leitura `codex-routerctl status` e `codex-routerctl doctor`.
Execute `codex-routerctl disconnect` apenas se quiser desconectar a integração, depois de encerrar
completamente o ChatGPT/Codex e todos os processos do Codex CLI, em um terminal separado fora do
ChatGPT/Codex. Consulte
[Desinstalação e recuperação em inglês](../uninstall-and-recovery.md).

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

Leia [PRIVACY.md em inglês](../../PRIVACY.md) e [SECURITY.md em inglês](../../SECURITY.md) antes de usar contas reais.

## Plataformas compatíveis

- macOS 26 Tahoe: Apple Silicon e Intel
- Windows 11: x64
- Uma versão atual do Codex compatível com o sistema operacional

Linux e Windows arm64 não fazem parte da versão 1. A compatibilidade de cada build do Codex está nas release notes.

## Documentação

- [Guia de uso: contas, cotas, privacidade e recuperação segura](../guides/pt-BR.md)
- [Instalação e checksum — em inglês](../installation.md)
- [Primeiros passos — em inglês](../getting-started.md)
- [Atualizações manuais — em inglês](../updates.md)
- [Limpeza do armazenamento — em inglês](../storage-cleanup.md)
- [Desinstalação e recuperação — em inglês](../uninstall-and-recovery.md)
- [Diagnóstico de desenvolvimento — em inglês](../development-diagnostics.md)
- [Contribuição — em inglês](../../CONTRIBUTING.md)
- [Changelog — em inglês](../../CHANGELOG.md)

## Desenvolvimento

Requisitos: Git e Node.js `22.20.0` com Corepack incluído. No macOS ou Linux:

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

Veja [CONTRIBUTING.md em inglês](../../CONTRIBUTING.md) para empacotamento, testes básicos, diagnósticos e versões.

## Licença e não afiliação

Este projeto é distribuído sob a [GNU GPL v3 ou posterior](../../LICENSE). Codex, ChatGPT e OpenAI são marcas de seus
respectivos proprietários. O projeto não é afiliado, endossado nem apoiado pela OpenAI.
