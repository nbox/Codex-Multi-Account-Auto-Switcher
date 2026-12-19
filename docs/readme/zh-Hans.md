[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

在 macOS 和 Windows 上用多个 ChatGPT 账号运行 Codex。Switcher 会显示各账号的剩余额度，为新任务选择可用账号，并在暂时出错时重试。你仍然在原来的 Codex 应用里工作。

**[下载 Switcher](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![显示示例账号、额度和重置时间的 Switcher 概览](../assets/screenshots/dashboard.png)

## Switcher 能做什么

- **自动或手动切换账号。** 设置账号优先级，手动切换 Codex 的账号，或只为新对话固定一个账号。
- **查看额度。** 查看各账号还剩多少额度、何时恢复。如 OpenAI 提供额度重置机会，可在账号菜单中使用。
- **添加账号。** 在浏览器中登录，或导入已有的 `auth.json`。
- **释放磁盘空间。** 清理已完成的子代理会话和过期的插件目录缓存。未归档的主对话不会被删除。
- **查找官方 Codex 下载。** 查看已安装的版本，并打开适用于你电脑的官方下载。
- **快速查找账户。** 在 Windows/Linux 上按 **Ctrl+F**，或在 macOS 上按 **Cmd+F**，即可搜索当前页面；按 Enter/Shift+Enter 切换匹配项，按 Esc 关闭搜索。

## 下载与安装

在发布页选择适合 Apple Silicon 或 Intel 的 DMG（**macOS 26**），或 **Windows 11 x64** 的 EXE。在 Mac 上将 Switcher 拖入「应用程序」，在 Windows 上运行 EXE。[验证下载和处理系统警告](../installation.md)（英文）。

### Homebrew (macOS)

如果已安装 [Homebrew](https://brew.sh/)，请在「终端」中运行以下命令，然后从「应用程序」打开 Switcher。

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## 首次使用

1. 安装 [Codex](https://openai.com/codex/) 并登录。
2. 在 Switcher 中打开**仪表板 → 添加账户**，然后在浏览器中登录。按同样步骤添加其他账户。
3. 打开 **Codex 集成**，确认更改后点击**连接 Codex**。如果 Windows 要求将登录信息保存在本地文件中，请确认并点击**配置并连接**。重启 Codex 前请先暂停任务。
4. 在 Codex 中发送一条消息。使用自动切换时请保持 Switcher 运行。[简体中文用户指南](../guides/zh-Hans.md)。

## 让长任务继续运行

模型繁忙、OpenAI 返回 HTTP 502/503/504 等错误，或到 OpenAI 的连接暂时中断时，Switcher 会在 Codex 开始回答或调用工具之前重试。账号额度用尽时，能切换的请求可以交给其他可用账号；开启额度检查后，也可以等待确认恢复额度。

如需通宵运行，请打开**仪表板 → 配置选择方式 → 可靠性**，设为 **8 小时**、**每个请求 3,000 次尝试**和**间隔 10 秒**。保持 Codex、Switcher 和电脑运行，不要让电脑进入睡眠。

<details>
<summary>截图：账号选择和设置</summary>

![自动选择账号和重试设置](../assets/screenshots/automatic-routing.png)

![语言、更新和兼容性设置](../assets/screenshots/settings.png)

</details>

## Codex 没有响应时

先打开 Switcher，再试着发一条消息。如果仍未解决，请断开集成、选择账号并重启 Codex。[按安装方式恢复](../uninstall-and-recovery.md)（英文）。

<details>
<summary>隐私与安全</summary>

Switcher 会加密自己保存的登录凭据，不收集遥测数据。Codex 自己的 `auth.json` 单独保存，不加密，请勿分享。

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). 独立项目，与 OpenAI 无隶属关系。
