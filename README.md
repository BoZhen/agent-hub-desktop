# Agent Hub 桌面版与 Android 客户端

Agent Hub 桌面版用于统一管理 AI 编程助手的命令行客户端（CLI）及其会话。目前支持 **Claude Code、Codex、pi、OpenCode 和 Kimi Code**。

工作台按项目组织会话，集中显示运行状态和待审批的命令。用户可以在多个终端之间切换、回复消息、处理审批，并在终端旁预览生成的文件。桌面版支持管理本机会话，也支持通过 Nebula 或 Tailscale 连接远程工作台。Android 客户端通过手机访问远程会话，支持系统通知、命令审批和通知栏回复。

[下载桌面版](https://github.com/BoZhen/agent-hub-desktop/releases/latest) · [下载 Android 版](https://github.com/BoZhen/agent-hub-desktop/releases/tag/android-v0.1.1) · [版本记录](https://github.com/BoZhen/agent-hub-desktop/releases)

## 界面预览

**电脑端**按项目列出会话。图中左侧显示待审批的命令，中间是生成路线报告的终端，右侧是报告中的海拔剖面图。

<p align="center">
  <img src="figs/modern-desktop.png" alt="Agent Hub 桌面版中，左侧按项目列出会话，中间是路线报告终端，右侧预览海拔剖面图" width="100%">
</p>

**手机端**通过 Android 客户端或浏览器访问服务器的 `/m` 页面，将待审批和有新回复的会话置于列表顶部。进入会话后，可在终端中查看命令及上下文，选择批准或拒绝执行。

<p align="center">
  <img src="figs/modern-phone-sessions.png" alt="手机会话列表，轨迹导入正在等待审批" width="36%">
  <img src="figs/modern-phone-terminal.png" alt="手机终端显示轨迹导入的测试命令及批准和拒绝按钮" width="36%">
</p>

截图采集自隔离环境，项目、对话、终端输出和审批请求均为模拟数据。

## 支持平台与安装

| 平台 | 适用设备 | 安装包 | 校验文件 |
| --- | --- | --- | --- |
| macOS 13 及以上 | Apple 芯片（ARM64） | [下载 DMG](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-desktop-0.1.6-mac-arm64.dmg) | [SHA-256](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-desktop-0.1.6-mac-arm64.dmg.sha256) |
| Ubuntu 24.04、KDE neon | x86-64 | [下载 DEB](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-desktop_0.1.6_amd64.deb) | [SHA256SUMS](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/SHA256SUMS) |
| Android 10 及以上 | 手机、平板 | [下载 APK](https://github.com/BoZhen/agent-hub-desktop/releases/download/android-v0.1.1/agent-hub-android-0.1.1.apk) | [SHA-256](https://github.com/BoZhen/agent-hub-desktop/releases/download/android-v0.1.1/agent-hub-android-0.1.1.apk.sha256) |

桌面安装包包含 Electron、Python 运行环境、Agent Hub 后端、Web Terminal、Web File Manager、tmux 和本地预览资源。

### macOS

1. 将 DMG 和校验文件保存至同一目录，在该目录执行 `shasum -a 256 -c agent-hub-desktop-0.1.6-mac-arm64.dmg.sha256`。
2. 校验通过后打开磁盘映像，将 **Agent Hub** 拖至 **应用程序** 文件夹。复制完成后推出磁盘映像。
3. 从 **应用程序** 启动 Agent Hub，再配置 CLI 接入，确保接入脚本指向正式安装路径。

macOS 版采用临时签名，未经 Apple 公证。若系统提示无法验证开发者，请先确认安装包来源，再按 [Apple 的说明](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac) 在 **系统设置 → 隐私与安全性** 中选择 **仍要打开**。

关闭主窗口后，应用在后台运行。单击 Dock 图标可恢复工作台，按 **⌘Q** 可退出应用并停止内置服务。

### Linux

将 DEB 和 `SHA256SUMS` 保存至同一目录，在该目录依次执行校验和安装命令。

```sh
sha256sum --ignore-missing -c SHA256SUMS
sudo apt install ./agent-hub-desktop_0.1.6_amd64.deb
```

APT 负责安装系统图形库，首次安装可能需要联网。安装完成后，使用普通用户从应用菜单启动 **Agent Hub**，或在终端执行 `agent-hub-desktop`。

### Android

1. 下载并安装 **Agent Hub Mobile**。首次启动时，在 **服务器地址** 中输入已部署的工作台根地址，如 `http://hub.example:7800`。
2. 选择 **连接**。验证通过后，客户端保存地址并打开手机会话列表。通知权限由 Android 系统管理。
3. 更换服务器时，长按应用图标，选择 **服务器地址**。

Android 客户端使用远程电脑的 CLI、终端和文件服务。网络配置见下文，通知机制、构建与签名说明见 [Android 客户端文档](android/README.md)。

## 本机工作台

本机模式下，应用优先连接 `127.0.0.1:7800` 上已有的 Agent Hub，沿用该服务的终端、文件管理器和 CLI 配置。连接失败时，应用自动启动内置服务。

### 接入 CLI

1. 在本机安装目标 CLI 并完成登录。OpenCode 和 Kimi Code 支持 2.x 版本。
2. 在内置工作台打开 **CLI setup**，选择目标工具并确认 **启用接入**。新安装的工具可通过 **重新检测** 识别。
3. 重新启动对应的 CLI，刷新工作台，选择 **New session** 创建会话。部分工具在收到首条消息后开始上报会话事件。

应用在修改配置前自动备份原文件。CLI 提示确认钩子（hook）时，请核对脚本路径。

### 终端与会话

- **New session → Shell** 打开本机终端。选择工作目录后，单击 **Create session** 创建会话。终端右上角的文件夹按钮用于浏览工作目录。
- **End session** 终止会话并保留历史记录。**Delete record** 删除已结束会话的记录。内置服务默认保留已结束的会话记录 14 天。
- 退出应用后，内置服务停止采集事件，tmux 会话继续运行。再次启动应用可重新连接终端。

## 通过 Nebula 或 Tailscale 连接远程电脑

远程模式使用服务器上的 CLI、登录配置、终端和文件。远程电脑运行独立部署的 [Agent Hub Web 服务](https://github.com/BoZhen/agent-hub/blob/main/SETUP.md)，桌面版内置服务仅供本机访问。

1. 将客户端和服务器接入同一个 [Nebula](https://nebula.defined.net/docs/guides/quick-start/) 或 [Tailscale](https://tailscale.com/docs/how-to/quickstart) 私有网络。
2. 在浏览器访问 `http://<HUB_IP>:7800`，其中 `<HUB_IP>` 为服务器的私有网络 IPv4 地址。启用 Tailscale [MagicDNS](https://tailscale.com/docs/features/magicdns) 后，也可使用设备名，例如 `http://hub-demo:7800`。
3. 在桌面应用中选择 **Agent Hub → 连接服务器…**，或单击内置工作台的 **Connect**。选择 **远程服务器**，输入工作台根地址，单击 **保存并连接**。
4. 应用通过 `/openapi.json` 验证服务。连接成功后，窗口标题显示远程主机和端口。

桌面应用和 Android 客户端使用工作台根地址 `http://<HUB_IP>:7800`。手机浏览器使用 `http://<HUB_IP>:7800/m`。

| 服务 | 默认 TCP 端口 |
| --- | --- |
| Agent Hub 工作台及手机页面 | 7800 |
| Web Terminal 交互终端 | 7700 |
| Web File Manager 文件预览 | 7701 |

连接设置仅包含工作台模式和服务器地址。应用启动时自动连接上次选择的工作台。连接中断后，可选择 **重新连接**，或通过 **连接服务器 → 本机** 切换至本机工作台。切换至远程时，内置服务停止采集本机事件，已有的 tmux 会话继续运行。远程服务独立于桌面客户端运行。

HTTP 连接仅适用于可信的专用网络。登录文件服务前，请核对主机和端口。macOS 的本地网络访问权限可在 [系统设置](https://support.apple.com/zh-hans/guide/mac-help/mchla4f49138/mac) 中管理。

## 快捷键

| 操作 | macOS | Linux |
| --- | --- | --- |
| 连接服务器 | ⌘⇧S | Ctrl+Shift+S |
| 接入命令行工具 | ⌘, | Ctrl+, |
| 刷新工作台 | ⌘R | F5 |
| 检查更新 | ⌘⌥U | Ctrl+Alt+U |
| 退出应用 | ⌘Q | Ctrl+Shift+Q |

## 应用更新

自 0.1.6 起，桌面版通过 [独立仓库的 GitHub Releases](https://github.com/BoZhen/agent-hub-desktop/releases) 获取更新。0.1.5 及更早版本需手动升级一次。

应用默认在启动 20 秒后检查更新。一次检查成功后，自动检查间隔为 24 小时，每个新版本提醒一次。在 **帮助 → 检查更新** 中可手动检查新版本，或开启和关闭自动检查。

用户决定下载和安装时间。选择 **下载并校验** 后，应用核对安装包的 SHA-256，并将文件保存至应用设置目录下的 `updates/`。

- **macOS** 使用系统工具校验磁盘映像。打开映像后，按 **⌘Q** 退出旧版，将新版拖至 **应用程序** 文件夹并替换旧版。
- **Linux** 核对软件包名称、版本和架构后，由系统安装器完成升级。

Android 版通过 [GitHub Releases](https://github.com/BoZhen/agent-hub-desktop/releases) 提供 APK 更新，下载新版后由系统安装器完成升级。独立部署的 Agent Hub Web 服务单独更新。

## 桌面版数据与配置

内置服务使用独立的数据库和 tmux 套接字。工作台、终端和文件预览仅监听本机回环地址。应用每次启动时生成新的连接凭据，端口冲突时自动选择可用端口。

| 默认路径 | macOS | Linux |
| --- | --- | --- |
| 应用设置 | `~/Library/Application Support/Agent Hub/` | `~/.config/agent-hub-desktop/` |
| 本机数据 | `~/Library/Application Support/Agent Hub/Local/` | `~/.local/share/agent-hub-desktop/` |
| tmux 运行目录 | `/private/tmp/agent-hub-<UID>/` | `$XDG_RUNTIME_DIR/agent-hub-desktop/` |

本机数据目录中的 `hub.db` 保存会话历史，`config-backups/` 保存 CLI 配置备份。备份可能包含个人设置，请妥善保管。

### CLI 默认配置路径

| 工具 | 配置文件或插件 |
| --- | --- |
| Claude Code | `~/.claude/settings.json` |
| Codex | `~/.codex/hooks.json`、`~/.codex/config.toml` |
| pi | `~/.pi/agent/extensions/agent-hub-desktop.js` |
| OpenCode | `~/.config/opencode/plugins/agent-hub-desktop.js` |
| Kimi Code | `~/.kimi-code/config.toml` |

自动接入使用默认账号。已有同类接入配置或符号链接时，请先核对目标文件。卸载前，在 **CLI setup** 中选择 **移除接入**。Linux 卸载命令为 `sudo apt remove agent-hub-desktop`，个人会话历史保留在本机数据目录。

### 内置服务启动与会话查询

退出应用后，可通过 `--builtin` 为本次启动指定内置服务。应用保留原有服务器设置。各平台的第一条命令用于启动应用，第二条命令用于在另一终端列出内置服务的 tmux 会话。

**macOS**

```sh
open -a "Agent Hub" --args --builtin
TMUX_TMPDIR="/private/tmp/agent-hub-$(id -u)" "/Applications/Agent Hub.app/Contents/Resources/backend/bin/tmux" ls
```

**Linux**

```sh
agent-hub-desktop --builtin
TMUX_TMPDIR="$XDG_RUNTIME_DIR/agent-hub-desktop" /opt/agent-hub-desktop/resources/backend/bin/tmux ls
```

Linux 安装包为 `/opt/agent-hub-desktop/agent-hub-desktop` 提供专用 AppArmor 配置，应用在 Chromium 沙箱中运行。

## 桌面版构建与发布

macOS 和 Linux 共用 `backend/upstream/` 中的 Agent Hub、Web Terminal 和 Web File Manager 源码。执行 `node packaging/sources.cjs verify` 可按清单验证各文件的 SHA-256。源码版本和同步流程见[后端来源说明](backend/README.md)。

首次构建下载 Electron、Python 运行环境和依赖，后续构建可复用本地缓存。桌面安装包均输出至 `dist/`。

### Linux 安装包

构建环境为 Ubuntu 24.04 amd64。构建工具包括 Bash、Git、Node.js 22、npm、uv 管理的 CPython 3.13、tmux 3.4、libevent、libutempter、ImageMagick、unzip、patch、desktop-file-utils 和 dpkg。安装包包含构建机的 tmux、相关运行库及许可文件。

可通过 `ELECTRON_ZIP` 指定 Electron 44.9.3 压缩包，构建脚本会核对 SHA-256。

```sh
uv python install 3.13
bash build-linux.sh
```

### macOS 磁盘映像

Linux 交叉构建使用 Node.js 22、npm、Chrome、ImageMagick、xorriso、7z 和 C 编译器。Python 3.12 及以上环境需安装 packaging、conda-package-handling、ds-store 1.3.3 和 mac-alias 2.2.3。运行时锁文件记录 Python、wheel 包、tmux 及其依赖库的版本和 SHA-256。

脚本支持复用 Codex Console Desktop 的 mac-tools 工具目录，也可通过 `MAC_TOOLS` 指定目录。单项工具路径由 `RCODESIGN`、`HFSPLUS_SOURCE`、`HFSPLUS_TOOL` 和 `DMG_TOOL` 配置。

```sh
bash build-mac.sh
node mac/verify-dmg.cjs dist/agent-hub-desktop-0.1.6-mac-arm64.dmg
```

磁盘映像布局及离线签名测试改编自 Codex Console Desktop，许可见 `mac/LICENSE.codex-console-desktop`。在 macOS 上执行以下命令验证原生签名，并启动应用测试终端功能。

```sh
codesign --verify --deep --strict --verbose=2 "/Applications/Agent Hub.app"
```

### 测试

| 测试入口 | 验证范围 |
| --- | --- |
| `node --test tests/*.test.cjs` | 服务器地址、服务识别、权限范围、配置存储和应用更新 |
| `tests/remote.cjs` | 远程连接、文件服务登录、断线重连、工作台切换和重启 |
| `tests/smoke.cjs` | 本机终端、文件预览、退出和重新连接 |
| `tests/portable.py` | 断网 Ubuntu 容器中的独立启动、CLI 接入和会话终止 |

桌面测试使用 Playwright Core、启用 Chromium 沙箱的同版 Electron 和解包后的 `resources/app` 目录。远程测试使用独立的 HTTP 和 WebSocket 测试服务。本机测试使用临时用户目录和独立的 tmux 套接字。容器测试使用包内的 Python 运行，以解包后的 `resources/backend` 目录为参数。

### 发布

在本仓库创建桌面版 GitHub 正式版，标签与应用版本对应（如 `v0.1.6`）。发布附件包括同一版本的 `.deb`、`.dmg`、`.dmg.sha256` 和 `SHA256SUMS`。
