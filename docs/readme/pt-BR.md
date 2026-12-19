[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

Use suas contas do ChatGPT no Codex para macOS e Windows. O Switcher mostra os limites por conta, escolhe uma conta compatível para novas tarefas e repete solicitações após falhas temporárias. Você continua trabalhando no mesmo aplicativo Codex.

**[Baixar o Switcher](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![Painel com contas de demonstração e limites](../assets/screenshots/dashboard.png)

## O que você pode fazer com o Switcher

- **Troque de conta automaticamente ou à mão.** Defina prioridades, selecione uma conta para o Codex ou fixe uma só para novos chats.
- **Veja os limites.** Confira quanto resta e quando cada limite será renovado. Se a OpenAI conceder um crédito de redefinição, use-o no menu da conta.
- **Adicione contas.** Entre pelo navegador ou importe um arquivo `auth.json`.
- **Libere espaço.** Remova sessões de subagentes concluídos e o cache antigo do catálogo de plugins. Chats principais não arquivados são mantidos.
- **Encontre downloads oficiais do Codex.** Veja a versão instalada e abra os arquivos disponíveis para seu computador.
- **Encontre contas rapidamente.** Pressione **Ctrl+F** no Windows/Linux ou **Cmd+F** no macOS para pesquisar a página atual; Enter/Shift+Enter percorre os resultados e Esc fecha a pesquisa.

## Download e instalação

Na página da versão, escolha o DMG para Apple Silicon ou Intel (**macOS 26**) ou o EXE para **Windows 11 x64**. No Mac, arraste o Switcher para **Aplicativos**. No Windows, execute o EXE. [Como conferir a soma de verificação e lidar com avisos do sistema](../installation.md) (em inglês).

### Homebrew (macOS)

Se você já tem o [Homebrew](https://brew.sh/), execute este comando no Terminal e abra o Switcher em **Aplicativos**:

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## Primeiros passos

1. Instale o [Codex](https://openai.com/codex/) e entre na sua conta.
2. No Switcher, abra **Painel → Adicionar conta** e entre pelo navegador. Repita para as outras contas.
3. Abra **Integração com o Codex**, confirme a alteração e clique em **Conectar o Codex**. Se o Windows pedir para configurar o login em arquivo local, confirme e clique em **Configurar e conectar**. Pause suas tarefas antes de reiniciar o Codex.
4. Envie uma mensagem pelo Codex. Mantenha o Switcher aberto no modo automático. [Guia em português](../guides/pt-BR.md).

## Deixe tarefas longas rodando

Se o modelo estiver sobrecarregado, a OpenAI retornar um erro como HTTP 502/503/504 ou a conexão com a OpenAI cair, o Switcher repete a solicitação antes de o Codex começar a responder ou usar ferramentas. Quando um limite acaba, uma solicitação elegível pode mudar de conta ou aguardar a renovação confirmada se a verificação de limites estiver ativa.

Para rodar à noite, abra **Painel → Configurar seleção → Confiabilidade** e configure **8 horas**, **3.000 tentativas por solicitação** e **10 segundos entre tentativas**. Deixe Codex e Switcher abertos e desative a suspensão do computador.

<details>
<summary>Capturas: seleção de contas e configurações</summary>

![Seleção automática de contas e opções de repetição](../assets/screenshots/automatic-routing.png)

![Configurações de idioma, atualizações e compatibilidade](../assets/screenshots/settings.png)

</details>

## Se o Codex não responder

Abra o Switcher e tente enviar a mensagem de novo. Se não resolver, desconecte a integração, escolha uma conta e reinicie o Codex. [Recuperação por tipo de instalação](../uninstall-and-recovery.md) (em inglês).

<details>
<summary>Privacidade e segurança</summary>

O Switcher criptografa os dados de login no cofre e não coleta telemetria. O `auth.json` do Codex é separado e não é criptografado. Não compartilhe o arquivo.

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). Projeto independente, sem vínculo com a OpenAI.
