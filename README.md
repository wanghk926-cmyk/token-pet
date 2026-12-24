<p align="center">
  <img src="assets/tokenpet-icon.png" width="128" alt="墨团 Token Pet" />
</p>

<h1 align="center">墨团 Token Pet</h1>

<p align="center">住在 Windows 桌面上的 AI 额度小精灵：用一只小黑毛球的状态，告诉你 Codex 与 Antigravity 还剩多少额度。</p>

---

## 功能

- **桌面悬浮萌宠**：透明背景，只显示萌宠本体，透明区域不拦截鼠标；支持拖动、置顶、扒住屏幕边缘、多显示器。
- **额度驱动情绪**：按当前关注平台最低的有效额度窗口切换 6 种状态（充沛 / 良好 / 疲惫 / 不足 / 虚弱 / 耗尽），数据未同步时显示「疑惑」，不会误判成 0%。
- **脑洞大开**：单击萌宠，脑袋打开，升起各平台能量星球和额度卡片，分别显示 5h 与 7d 剩余额度和重置时间。
- **重置提醒**：额度窗口到达重置时间时，萌宠头顶浮出提示气泡，并播放「吞星复活」动画。
- **10 种随机动作**：挥手、张望、小跳、追萤火虫、打盹等，每 18～34 秒随机一次，可在右键面板手动触发。
- **多账号管理**：网页控制台管理多个 Codex / Antigravity 账号，邮箱默认打码显示。

## 数据来源与隐私

| 平台 | 读取方式 |
| --- | --- |
| OpenAI Codex | 只读各账号 `CODEX_HOME/sessions/**/*.jsonl` 里的 `rate_limits` 与 Token 事件，**不读取 `auth.json`** |
| Google Antigravity | 调用官方 `agy usage --json`；多账号可用手动快照 |

- 所有配置只保存在本机 `data/` 目录，该目录已加入 `.gitignore`，不会被提交。
- 本地服务只监听 `127.0.0.1`，不向任何第三方上传数据。

## 环境要求

- Windows 10 / 11
- [Node.js](https://nodejs.org/) 18 或更高版本（需在 `PATH` 中，或设置环境变量 `NODE_EXE` 指向 `node.exe`）
- .NET Framework 4.x（Windows 自带，用于编译桌面程序）
- 可选：Codex CLI、Antigravity `agy` CLI（不在 `PATH` 时可设置环境变量 `AGY_CLI_PATH`）

## 快速开始

```bat
:: 1. 编译桌面萌宠，生成 TokenPet.exe
build-pet.cmd

:: 2. 首次配置账号（交互式向导）
配置多账号.cmd

:: 3. 启动（会自动在后台拉起本地服务）
启动桌面插件.cmd
```

启动后：

- 桌面萌宠：单击展开额度，右键打开快捷面板，拖到屏幕边缘可扒边。
- 账号控制台：<http://127.0.0.1:18421/>
- 萌宠预览页：<http://127.0.0.1:18421/pet.html>
- 关闭全部：`停止全部服务.cmd`

## 目录结构

```text
server.mjs           本地 HTTP 服务（零依赖）
lib/collector.mjs    Codex / Antigravity 额度采集
setup-accounts.mjs   命令行账号配置向导
web/                 网页控制台与萌宠预览页
native/TokenPet.cs   Windows 桌面萌宠（WPF）
assets/              萌宠分层素材与程序图标
scripts/build-icon.cs 程序图标生成脚本
```

## 许可协议

本项目采用 [PolyForm Noncommercial License 1.0.0](LICENSE.md)：

- ✅ 允许个人学习、研究、兴趣项目、非营利组织使用，允许修改和非商业再分发
- ❌ 禁止任何商业用途

> 注意：该协议限制商用，因此不属于 OSI 定义的「开源协议」。

## 免责声明

本项目为个人兴趣作品，与 OpenAI、Google 无任何关联。额度数据来自本机日志与官方 CLI 输出，仅供参考，请以各平台官方显示为准。
