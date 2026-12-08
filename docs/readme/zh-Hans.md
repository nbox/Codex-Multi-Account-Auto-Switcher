[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

<p align="center"><img src="../../apps/desktop/build/icon.png" width="112" alt="Codex Multi-Account Auto-Switcher 图标" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">面向 OpenAI Codex 的本地桌面账户管理器和配额路由器。</p>

<p align="center">
  <a href="https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="最新版本" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="仅本地运行" />
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 或更高版本" /></a>
</p>

Codex Multi-Account Auto-Switcher 是一款开源桌面应用，适合使用多个 ChatGPT 账户运行 OpenAI
Codex 的用户。它在 macOS 和 Windows 上集中提供账户管理、提供方配额监控、模型感知的
自动切换、安全故障转移、令牌使用统计、`auth.json` 导入以及 Codex 本地存储清理。

从功能定位看，它是面向 Codex 的本地 Sub2API 风格账户路由器：账户池、配额路由和故障转移都在你的电脑上运行，而不是依赖外部 gateway。它是独立的 Codex 专用应用，并非 Sub2API 项目本身。

[最新版本](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) · [用户指南](../guides/zh-Hans.md) · [安装（English）](../installation.md) · [恢复（English）](../uninstall-and-recovery.md)

> 这是独立的社区项目，与 OpenAI 无关联、未获 OpenAI 认可或支持。安装前请阅读安全和分发说明。

## 项目用途

Codex 通常一次只使用一个原生登录。此应用将多个属于用户的账户加密保存在本地，并提供可逆的
集成层。你可以继续手动切换，也可以让本地路由器为新任务选择兼容账户。健康的会话账户
会被优先使用；依赖账户专属响应绑定的续接请求必须使用经过验证的所属账户。

## 功能

- **账户管理：** 浏览器 OAuth、明确的 `auth.json` 和 Sub2API OAuth 导入、本地加密存储、按工作
  区分账户、重新授权、启用/停用、令牌刷新和安全的凭据轮换。
- **配额面板：** 提供方报告的窗口，包括可用时的五小时和每周窗口、重置倒计时、套餐和剩余订阅时间、重置额度、账户池总量、
  健康状态和排序。
- **两种模式：** 通过受管理 loopback 路由器自动切换，或安全修改 Codex 凭据并重启的原生手动模式。
- **自动路由：** 用到不可用、最高已验证余额、均匀分配、兼容账户、优先使用免费账户并以付费
  账户作为后备、仅付费/仅 Free 账户、指定账户列表、P1–P5 优先级和模型访问确认。
- **安全恢复：** 请求和账户级有限重试、可配置基础重试间隔、配额冷却、模型检查、会话粘性，以及输出或工具副作用后的禁止重放。
- **使用统计：** 所有已保存账户的上游活动，以及路由器观察到的请求、故障转移、账户切换和 input、cached input、output、reasoning 令牌。
- **Codex 版本：** 平台提供历史源时显示当前及以前的官方版本、已安装版本和下载链接。
- **存储清理：** 检查 Codex 历史记录、保护活动聊天、创建已验证恢复快照并删除选定的子代理或归档会话。
- **诊断：** 按需详细日志、脱敏诊断导出、路由器健康、托盘菜单、本地通知、登录时启动、手动更新检查和 `codex-routerctl` 恢复命令。
- **默认使用 HTTP 路由：** 标准模式使用 HTTP Responses 和后台额度检查；兼容模式继续使用 HTTP，
  但会关闭后台额度检查。
- **界面语言：** English、Русский、简体中文、Español、Deutsch、Français、Português (Brasil)、हिन्दी、日本語和 한국어。

## 下载与安装

打开[最新版本](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)，下载对应平台的文件，并在运行前验证 `SHA256SUMS.txt`。

| 平台                | 文件                                                                |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

公共 tap 会在发布页面提供。添加 tap 后安装 Cask：

```sh
brew install --cask codex-multi-account-auto-switcher
```

卸载应用但保留本地数据：

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

卸载前先断开集成。只有明确要永久删除保管库、设置、日志和默认恢复数据时才添加
`--zap`，并保留所需备份。安全卸载方法见[用户指南](../guides/zh-Hans.md)。

Homebrew 会提供内置的 `codex-routerctl` 恢复命令。Cask 只会移除已安装应用的下载隔离属性，
不会创建受信任的签名。

### 签名和首次启动

发布文件没有受信任的发布者证书，也未进行 notarization。macOS 文件只有 ad-hoc 完整性签名。
请先验证 checksum；macOS 可能显示 Gatekeeper，Windows 可能显示 SmartScreen。完整步骤请参阅[英文安装指南](../installation.md)。

## 首次使用

1. 启动 **Codex Multi-Account Auto-Switcher**。
2. 打开 **Dashboard → Add account**，在浏览器中完成授权。
3. 添加你拥有的其他账户，或明确导入 `auth.json`。
4. 刷新配额并选择要使用的账户池。
5. 打开 **Integration**，选择 **Automatic switching** 或 **Native manual**。
6. 启动 Codex，并让 Switcher 在托盘中运行。

在 Dashboard 使用 **Use only this account** 可锁定一个账户。Native manual 模式中的
**Use and restart Codex** 会在 Codex 停止时切换凭据。模式切换可逆，不会覆盖其他 Codex 设置。
重启前请完成或暂停重要任务：如果 Codex 在 ChatGPT 内运行，重启可能关闭整个 ChatGPT
应用。界面账户储备、令牌冲突及恢复规则详见[用户指南](../guides/zh-Hans.md)。

## 自动切换方式

- **使用至不可用** 在服务确认配额或速率错误前继续使用健康账户。
- **选择最大已验证余额** 选择已验证容量最高的兼容账户；五小时和每周窗口不一致时使用较低的已知百分比。
- **均匀分配** 将新会话轮流分配给可用账户。
- **Compatible accounts**、**Free accounts first, paid fallback**、**Paid accounts only**、**Free
  accounts only** 和 **Selected accounts** 定义账户池；未知套餐不会被猜测。
- 账户除了按邮箱，还会按工作区或 entitlement 范围分开管理。因此，同一邮箱下的个人 Plus
  与 Team、教育或其他工作区可以拥有独立的配额和优先级。
- 每个账户都有从 **P1** 到 **P5** 的路由优先级。自动路由会先选择当前可用的最高优先级，
  再在该级别内应用所选策略。高优先级账户不可用时不会阻塞较低级别。
- 选择的模型不会被静默更换。启用确认后，账户必须明确支持该模型才能被选择。
- 已接受会话的账户只在仍符合条件时优先使用；无绑定请求仍遵循当前路由规则。
  依赖 `previous_response_id` 的续接需要经过验证的所属账户；只有完整输入允许安全
  恢复时，才可移除过期绑定。

模型来自每个账户的实时 Codex 目录。无法获取时，模型选择先使用 Codex 本地缓存，
再使用包含 GPT-6.1 Sol 的内置备用列表。备用条目不证明账户有访问权限，也不会替换
配置的模型。GPT-6.1 Sol 的备用信息使用 Codex CLI 0.159.2 客户端元数据，而非公共 API
的上下文限制。

恢复有明确上限：默认每个请求 100 次、每个账户 5 次、总计 8 小时，基础间隔为 5 秒；设置中最高可到 5,000 次、每个账户连续 10 次、更短的恢复时限和 1–15 秒基础间隔。部分重试路径会对等待时间施加小幅随机变化；提供方返回的受限 `Retry-After` 可以延长单次等待，但不能突破总截止时间。网络、timeout、5xx 和 capacity 错误会重试；确认失效的凭据、配额耗尽或不支持的模型会排除该账户。对于支持的 401 恢复路径，只有由 Switcher 管理令牌轮换时，才会尝试一次刷新，并使用不同的新令牌安全重试。由 Codex 管理的原生令牌不会由 Switcher 这样刷新。输出或工具事件可见后不会跨账户重放请求。
长时间恢复要求原始连接仍有效：取消、断开或重启即结束，不会重新启动已结束的回合。详见[恢复设置（English）](../getting-started.md#priorities-ownership-and-recovery)。

## 配额与使用统计

Dashboard 显示原生账户配额；Automatic 模式还显示单独的 **Pool** 行。池百分比按账户等价额度相加：`200%` 表示所选池中剩余两个完整账户额度。缺失的五小时数据显示为未知，不会显示为零。

Usage 将两种数据分开：

- **All accounts：** Codex 为每个已保存账户报告的延迟活动数据，在两种模式下都可用，也可能包含 native-manual 活动，但可能延迟且没有令牌类别。
- **Local router history：** Automatic 模式观察到的精确请求、故障转移、账户切换、模型、日期以及 input、cached input、output、reasoning 数据。不会保存 prompts 或回复；Native manual 只暂停这部分详细采集。

## 存储清理与恢复

**Storage** 测量活动聊天、子代理会话、归档、集成备份和恢复快照。活动顶级聊天及无法识别的记录受到保护。清理前可以创建已验证快照；如果界面无法启动，请先运行只读检查 `codex-routerctl status` 和 `codex-routerctl doctor`。仅在明确要断开集成时，完全退出 ChatGPT/Codex 并结束所有 Codex CLI 进程后，在 ChatGPT/Codex 之外的独立终端运行 `codex-routerctl disconnect`。详情见[卸载与恢复（English）](../uninstall-and-recovery.md)。

## 恢复

卸载前打开 **Integration → Disconnect / restore native**，并等待 **Not connected**。如果界面无法启动，内置 `codex-routerctl` 提供 `status`、`doctor`、`disconnect` 以及历史记录的检查、预览、恢复和回退命令。Homebrew 安装可直接使用该命令；macOS 直接安装的命令位于应用 bundle 中。

## 隐私与安全

- 凭据使用操作系统安全存储加密，并只在主进程中使用。
- 路由器和 OAuth 回调仅监听 loopback，并使用本地 capability。
- Renderer IPC、日志和诊断导出不包含令牌、prompts 或回复；详细日志按需启用并限时保存。
- 没有分析服务、telemetry、广告 SDK、云数据库或自动崩溃上传。
- 自动故障转移不会越过可见输出或副作用边界。

使用真实账户前请阅读[英文隐私政策](../../PRIVACY.md)和[英文安全政策](../../SECURITY.md)。
主要规则也在[简体中文用户指南](../guides/zh-Hans.md)中完整说明。

## 支持的平台

- macOS 26 Tahoe：Apple Silicon 和 Intel
- Windows 11：x64
- 操作系统支持的当前 Codex 版本

Linux 和 Windows arm64 不属于版本 1。具体 Codex 构建的兼容性请查看其 release notes。

## 文档

- [用户指南：账户、配额、隐私与安全恢复](../guides/zh-Hans.md)
- [安装与校验和（English）](../installation.md)
- [开始使用（English）](../getting-started.md)
- [手动更新（English）](../updates.md)
- [Codex 存储清理（English）](../storage-cleanup.md)
- [卸载与恢复（English）](../uninstall-and-recovery.md)
- [开发诊断（English）](../development-diagnostics.md)
- [参与贡献（English）](../../CONTRIBUTING.md)
- [变更记录（English）](../../CHANGELOG.md)

## 开发

需要 Git 和带有 Corepack 的 Node.js `22.20.0`：

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

验证命令：

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

打包、smoke 测试和发布流程见 [CONTRIBUTING.md（English）](../../CONTRIBUTING.md)。

## 许可证与非隶属声明

本项目采用 [GNU GPL v3 或更高版本](../../LICENSE)。Codex、ChatGPT 和 OpenAI 是其各自所有者的商标。本项目与
OpenAI 无关联、未获 OpenAI 认可或支持。
