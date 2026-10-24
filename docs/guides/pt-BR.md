# Guia de uso do Codex Switcher

Guias: [English](en.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

READMEs do projeto: [English](../../README.md) · [Русский](../../README.ru.md) · [简体中文](../../README.zh-Hans.md) · [Español](../../README.es.md) · [Deutsch](../../README.de.md) · [Français](../../README.fr.md) · [Português (Brasil)](../../README.pt-BR.md) · [हिन्दी](../../README.hi.md) · [日本語](../../README.ja.md) · [한국어](../../README.ko.md)

O Codex Multi-Account Auto-Switcher é um gerenciador local de contas e um roteador que considera
as cotas do Codex. Use contas que pertencem a você, troque entre elas explicitamente ou encaminhe
novas tarefas para um grupo compatível. O projeto é independente da OpenAI: não contorna cotas,
não concede acesso a modelos e não executa modelos sem conexão.

## Instalar e verificar o download

Instale primeiro um aplicativo ChatGPT/Codex compatível e a CLI do Codex. Baixe o Switcher da
página de versões indicada no [README do projeto](../../README.pt-BR.md#download-e-instalação),
junto com `SHA256SUMS.txt`. A versão 1 é destinada ao macOS 26 Tahoe e ao Windows 11 x64;
confira as notas de compatibilidade de cada versão.

| Computador            | Download                                                            |
| --------------------- | ------------------------------------------------------------------- |
| Mac com Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| Mac com Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows x64           | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

Calcule o SHA-256 do arquivo baixado e compare com sua entrada em `SHA256SUMS.txt`.
Substitua `<version>` e, no Mac, a arquitetura conforme necessário:

```sh
shasum -a 256 "codex-multi-account-auto-switcher-<version>-macos-arm64.dmg"
```

```powershell
Get-FileHash ".\codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe" -Algorithm SHA256
```

Os aplicativos macOS têm uma assinatura ad hoc de integridade, não uma assinatura de editor
confiável nem notarização. Os instaladores Windows não são assinados. Após verificar o download,
copie o aplicativo Mac para `/Applications` ou execute o instalador Windows. Se houver bloqueio,
siga os passos específicos de Gatekeeper ou SmartScreen na
[referência de instalação em inglês](../installation.md); não desative a proteção do sistema globalmente.

No Homebrew, adicione o tap indicado na página da versão e execute:

```sh
brew install --cask codex-multi-account-auto-switcher
```

O Cask remove a quarentena apenas do aplicativo instalado; ele não cria uma assinatura confiável.

No Windows, tanto a troca manual nativa quanto o login da conta de interface do modo automático
exigem esta configuração em `%USERPROFILE%\.codex\config.toml`:

```toml
cli_auth_credentials_store = "file"
```

Preserve as demais configurações e evite atribuições duplicadas. Salve e reinicie o ChatGPT/Codex
quando nenhuma tarefa importante estiver em execução. Credenciais de um chaveiro não compatível
não são substituídas silenciosamente.

## Adicionar contas e escolher um modo

Abra **Dashboard → Add account**, autorize no navegador do sistema e volte ao Switcher. O OAuth
no navegador salva as credenciais da sessão em um cofre local criptografado; o Switcher não é
um gerenciador de senhas ou códigos de dois fatores. **Importar arquivo de credenciais** adiciona explicitamente
um arquivo de credenciais existente. Mantenha esse arquivo privado. Use **Test**, **Refresh quota**
ou **Re-authenticate** quando necessário. Contas com o mesmo e-mail podem permanecer separadas
se tiverem espaços de trabalho ou direitos de acesso diferentes. Escolha **Settings → Language**
para alterar o idioma da interface, ou **System default** para seguir o idioma do sistema.

Em **Integration**, escolha:

- **Native manual:** selecione uma conta e depois **Use and restart Codex**. O Switcher troca sua
  credencial nativa com o Codex parado e guarda um valor criptografado para reverter a mudança.
- **Automatic switching:** confira a confirmação, o aviso sobre a visibilidade dos chats e as
  configurações do grupo; depois confirme **Enable automatic switching and restart Codex**.
  Apenas selecionar uma aba não muda nada. Aguarde **Connected and healthy** e mantenha o
  Switcher em execução; fechar a janela deixa o aplicativo na bandeja do sistema.

Um reinício pode fechar todo o aplicativo de desktop ChatGPT quando o Codex funciona dentro dele.
Conclua ou pause tarefas importantes antes de trocar de conta, limpar, restaurar ou reiniciar.
Se a detecção for ambígua, siga as instruções de reinício manual exibidas; não presuma que outro
aplicativo foi fechado. Ao passar de Native manual para o modo automático, a visibilidade dos chats
existentes é preservada automaticamente quando necessário; a confirmação mostra um aviso, não
uma caixa de seleção para desativá-la. A tela separada de conexão inicial pode mostrar uma opção
de visibilidade dos chats. Se ela aparecer, mantenha-a ativada, a menos que entenda seu aviso.
Os ajustes no histórico mudam os metadados do provedor, não o conteúdo dos chats, com um snapshot
de recuperação verificado.

No modo manual nativo, um login direto no Codex que entre em conflito oferece **Use Codex sign-in**
para aceitar essa sessão sem reiniciar, ou **Restore saved sign-in and restart Codex**. Se qualquer
sessão mudar, atualize o estado antes de decidir novamente. Alterações inesperadas nas credenciais
do modo automático são bloqueadas, não adotadas silenciosamente. Confira o motivo e o progresso
exibidos quando uma atualização de token ou recuperação bloquear temporariamente os controles.
**Import from Codex** adiciona explicitamente um login nativo que o Switcher não gerenciava.

## Entender o roteamento automático

**Usar até ficar indisponível** reutiliza uma conta saudável; **Maior saldo verificado** escolhe a
maior capacidade verificada; **Distribuir uniformemente** distribui as novas tarefas. Escolha contas
compatíveis, somente pagas, somente gratuitas, gratuitas primeiro com pagas como alternativa,
ou uma seleção explícita. Planos desconhecidos não são presumidos. Mantenha
**Require confirmed model access** ativado: a conta escolhida precisa declarar acesso ao modelo
exato; uma entrada no catálogo de reserva não comprova esse acesso. O Switcher nunca muda o modelo silenciosamente.

As prioridades P1–P5 selecionam o nível utilizável mais alto antes de aplicar a estratégia.
**Use only this account** é um bloqueio intencional: uma conta fixada indisponível não provoca
troca silenciosa para outra. Volte à seleção automática para remover o bloqueio. A conta que
aceitou a sessão é preferida enquanto estiver elegível; caso contrário, solicitações sem âncora
seguem as regras atuais de roteamento. Uma continuação que depende de `previous_response_id`
exige sua conta proprietária verificada e é recusada por segurança quando a propriedade é
desconhecida ou não corresponde. O Switcher só pode remover uma âncora obsoleta quando a entrada
completa permite recuperação segura por uma nova solicitação com essa entrada.

O modo automático também precisa de uma **conta de interface** nativa real para funções que
dependem da conta, como ditado. Seu perfil não precisa corresponder à conta usada pelo roteador.
A seleção favorece uma reserva verificada, depois uma conta paga dentro de um nível de reserva
comparável e uma prioridade de usuário mais baixa. Para novas tarefas sem proprietário, essa
conta é usada depois das demais contas elegíveis; contas fixadas e propriedade existente continuam
tendo precedência. Com várias contas no grupo, uma cota restante recém-verificada de 10% ou menos
bloqueia essa última alternativa para preservar a capacidade da interface. Uma única conta pode
ser usada normalmente, mas esgotá-la ainda pode ativar o bloqueio nativo do Codex em 0%. A política
de reserva não garante acesso à voz nem trabalho ininterrupto, e o Switcher não troca o login
nativo durante a execução.

A recuperação é limitada: os padrões são 100 tentativas por solicitação, 5 por conta, uma janela
de 10 minutos e um intervalo-base de cinco segundos. As configurações podem alterar esses limites.
Algumas vias de repetição variam ligeiramente a espera; um `Retry-After` limitado do provedor pode
aumentá-la, mas não ultrapassar o prazo total. Credenciais comprovadamente inválidas excluem
a conta. Nas vias compatíveis, um 401 pode causar uma única renovação e uma repetição segura com
um novo token, somente se o Switcher gerenciar sua rotação. O Switcher não renova dessa forma tokens
nativos gerenciados pelo Codex. Solicitações seguras que ainda não produziram saída podem se
recuperar de falhas temporárias ou usar outra conta elegível. Quando
já há saída visível, uma ferramenta pode ter causado um efeito colateral ou há dúvida sobre a
propriedade ou recuperação, a repetição em outra conta é recusada. Inicie um chat novo em vez
de forçar a continuação em outra conta. Consulte a [referência de roteamento em inglês](../getting-started.md).

Para falhas prolongadas, escolha explicitamente **8h** e tentativas suficientes (por exemplo
**3.000** com **10s**); as configurações permitem até **5.000**. Esperas do provedor e períodos de
resfriamento podem aumentar o intervalo. Isso vale somente para a solicitação com a conexão
original: cancelar, desconectar ou reiniciar encerra a recuperação, sem retomar turnos encerrados.

## Consultar cotas e créditos de redefinição

Com as verificações de cota ativadas, voltar ao Switcher a partir de qualquer tela verifica
as contas habilitadas operacionais. Verificações dos últimos 60 segundos são reutilizadas e
as esperas após erros são respeitadas. Um indicador compacto mostra dados antigos ou verificações
na fila/em andamento. Passe o mouse ou use o foco do teclado na cota para ver o horário dos dados,
o estado e o primeiro horário possível de verificação em segundo plano. Isso não garante
conclusão nem cota recuperada. O foco não remove estados que precisam de atenção.

As janelas de cota vêm do provedor; nem todos os planos têm a mesma janela de cinco horas,
semanal ou de outro tipo. O roteamento usa o percentual restante conhecido mais restritivo.
Os nomes de planos e o acesso a modelos são evidências separadas, não promessas inferidas
do nome da assinatura.

Atualize observações desatualizadas antes de confiar nelas. Valores ausentes são desconhecidos,
não zero. Os percentuais de **Pool** no modo automático são equivalentes de conta somados:
200% representa duas cotas completas de conta distribuídas pelo grupo selecionado, não 200%
em uma só conta. Períodos de espera e redefinições de cota podem remover temporariamente uma
conta; disponibilidade atualizada e confirmada permite que ela volte a ser elegível.

A opção **Mostrar os limites do grupo no ChatGPT**, nas configurações, fica ativada por padrão.
No modo automático, ela adiciona uma linha com os limites agregados do grupo por uma porta
DevTools de loopback separada, sem autenticação adicional. Loopback não autentica o usuário do
sistema: outros processos locais podem conectar-se à porta, que permite um acesso de depuração
mais amplo, não apenas à linha. Desative a opção para remover a linha e parar suas atualizações.
Uma porta já aberta só fecha após reiniciar o ChatGPT sem os parâmetros de depuração: conclua ou
pause tarefas importantes e depois reinicie o ChatGPT com segurança pelo Switcher, mantendo a
opção desativada. Isso pode fechar todo o aplicativo ChatGPT. A opção não altera o roteamento,
o áudio/ditado nativo nem a exibição de cotas no Switcher.

Créditos de redefinição são diferentes das contagens regressivas normais das janelas. Abra os
detalhes do controle de redefinição para ver datas e horários de expiração; vários créditos têm
um indicador de quantidade e uma lista de vencimentos. Uma expiração nas próximas 24 horas tem
um pequeno indicador de fogo. A ausência de informação de expiração é mostrada explicitamente
como desconhecida. Ver os detalhes não consome crédito. **Use reset credit** exige confirmação
e gasta um crédito limitado emitido pelo provedor; o Switcher não o gasta automaticamente.

## Consultar Usage e armazenamento

**Usage** separa duas fontes:

- **All accounts:** atividade das contas informada pelo provedor, disponível nos dois modos.
  Pode chegar com atraso ou estar parcialmente indisponível; dados ausentes não são substituídos por zero.
- **Local router history:** solicitações automáticas retidas, trocas para contas alternativas,
  mudanças de conta, detalhamento por modelo e dia, e tokens de entrada, entrada em cache,
  saída e raciocínio. O modo manual nativo pausa apenas essa coleta detalhada; o histórico
  automático anterior continua visível.

O orçamento do histórico local é de 100 MiB por padrão; altere-o em
**Settings → Usage history storage**. A retenção remove primeiro os grupos concluídos mais
antigos. **Clear statistics** remove registros locais de roteamento e tokens, não a atividade
do provedor, contas, credenciais, cotas, chats ou snapshots de recuperação.

Em **Storage**, analise antes de excluir. Chats principais ativos e registros não reconhecidos
ficam protegidos. Teste primeiro a limpeza em chats arquivados ou subagentes descartáveis;
excluir um chat pai arquivado também exclui seus descendentes. Mantenha
**Create a recovery snapshot** ativado, confira a prévia exata e confirme
**Clean and restart Codex**.

Um snapshot no mesmo disco pode continuar ocupando espaço até ser excluído.
**Delete without a snapshot** exige confirmação adicional e não pode ser desfeito pelo Switcher.
Restaurar um snapshot de limpeza verificado reinicia o Codex e recusa sobrescrever um arquivo
de chat diferente. Reverter o histórico é outra operação: uma restauração exata do histórico
de integração pode substituir chats adicionados depois do backup. Não escolha entre esses
caminhos de recuperação sem entender a diferença. Os arquivos ativos de recuperação da integração
permanecem protegidos; snapshots externos de limpeza sobrevivem à desinstalação. Consulte
[limpeza de armazenamento em inglês](../storage-cleanup.md) e a
[referência de recuperação em inglês](../uninstall-and-recovery.md).

## Atualizar, desconectar ou desinstalar

**Settings → Updates → Check** verifica versões; o Switcher nunca baixa nem instala atualizações
automaticamente. Conclua as tarefas que usam o roteador, feche o Switcher, verifique o novo
arquivo e substitua o aplicativo ou execute seu instalador. No Homebrew, execute `brew update`
e depois `brew upgrade --cask codex-multi-account-auto-switcher`. Atualizações normais preservam
os dados locais. Volte a uma versão anterior somente se as notas confirmarem compatibilidade
com o banco de dados; não exclua dados para contornar um aviso de esquema mais novo. Consulte
[atualizações manuais em inglês](../updates.md).

Antes de desinstalar, escolha **Integration → Disconnect / restore native**, ou
**Restore native configuration and chats** quando aparecer, e aguarde **Not connected**. Esse
processo protegido restaura a base nativa preservada e a vinculação; credenciais atualizadas
não precisam corresponder byte a byte aos tokens antigos. Voltar ao modo automático pode
instalar outra conta de interface. Se a interface não iniciar, consulte a referência de
recuperação e comece por `codex-routerctl status` e `codex-routerctl doctor`, que são somente
leitura. Feche completamente o Codex e sua CLI antes de comandos que alterem dados.

Uma desinstalação normal preserva os dados do aplicativo. O `--zap` do Homebrew ou a exclusão
separada do diretório de dados removem permanentemente o cofre salvo, configurações, logs,
histórico e snapshots padrão. Desconecte primeiro e guarde os backups necessários; não exclua
bancos de dados ou arquivos de sessão do Codex para corrigir um problema de conexão.

## Privacidade e suporte seguro

Roteamento local não é execução de modelos sem conexão: as solicitações ainda vão para o
provedor. OAuth e atualização de tokens usam `auth.openai.com`; solicitações e sondagens de
cota usam `chatgpt.com`; verificações manuais de versões consultam o repositório GitHub
configurado. As verificações de versão e histórico de versões do Codex leem metadados de
`persistent.oaistatic.com`. Quando você solicita, links de download do provedor, incluindo a
Microsoft Store, abrem no navegador padrão; eles são separados da fonte de atualizações do
próprio Switcher. O roteador e o callback OAuth escutam somente no loopback. Não há analytics,
endpoint de telemetria, banco de dados na nuvem nem envio automático de relatórios de falha.

O cofre local e a credencial nativa para reversão são criptografados pelo sistema operacional.
O histórico Usage não armazena prompts nem respostas, mas o roteamento processa os corpos
completos das solicitações. Corpos grandes podem ocupar arquivos temporários privados do
sistema com prompts ou anexos; a limpeza é tentada ao concluir, cancelar ou falhar, mas crashes
ou falhas do sistema de arquivos podem deixá-los para trás. Snapshots de recuperação contêm
os arquivos de conversa selecionados. Logs e exportações ocultam segredos; revise qualquer
pacote de diagnóstico antes de compartilhar. Mantenha backups privados e não exclua o item
do Keychain que protege o cofre para resolver uma solicitação de acesso.

Leia [Privacidade em inglês](../../PRIVACY.md) e [Segurança em inglês](../../SECURITY.md).
Reporte vulnerabilidades pelo canal privado de segurança do repositório, nunca com tokens,
chats privados ou diagnósticos sem remoção de dados sensíveis em uma issue pública. Se o
canal privado não estiver disponível, use a alternativa segura de contato indicada em
Segurança. Este projeto comunitário não é afiliado, endossado nem apoiado pela OpenAI.
