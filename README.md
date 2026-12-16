# Agent Hub 桌面版

支持 **macOS 13 及以上的 Apple 芯片 Mac** 和 **Ubuntu 24.04、KDE neon 的 x86-64 电脑**。安装包包含 Electron、独立的 Python 运行环境、Agent Hub 后端、Web Terminal、Web File Manager、tmux 和本地预览资源。无需克隆仓库，也无需预装 Python、Node.js、uv 或 tmux。

[下载最新稳定版](https://github.com/BoZhen/agent-hub-desktop/releases/latest) · [版本记录](https://github.com/BoZhen/agent-hub-desktop/releases)

## 在 Mac 上安装

1. 下载 [Mac 安装包](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-desktop-0.1.6-mac-arm64.dmg)。若同时下载了 [SHA-256 校验文件](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-desktop-0.1.6-mac-arm64.dmg.sha256)，在下载目录运行 `shasum -a 256 -c agent-hub-desktop-0.1.6-mac-arm64.dmg.sha256`。
2. 打开磁盘映像，把 **Agent Hub** 拖到 **Applications（应用程序）**。拷贝完成后推出磁盘映像，从“应用程序”打开。完成安装后再设置 CLI 接入，确保配置指向安装位置。
3. 当前版本使用临时签名，未经 Apple 公证。如果系统提示无法验证开发者，确认来源可信后，按照 [Apple 的打开说明](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac) 在“系统设置 → 隐私与安全性”中选择“仍要打开”。
4. 首次使用可选 **New session → Shell** 打开本机终端。Mac 的 **⌘,** 打开接入设置，**⌘R** 刷新，**⌘⌥U** 检查更新。关闭主窗口会隐藏工作台，点 Dock 图标即可重新显示。按 **⌘Q** 退出应用和内置服务。

使用同一台 Mac 已有的 Hub 时，应用会自动连接环回地址。要强制使用独立环境，先退出应用，再执行 `open -a "Agent Hub" --args --builtin`。内置数据库位于 `~/Library/Application Support/Agent Hub/Local/hub.db`，接入配置备份在同目录的 `config-backups/`。如需从终端查看应用专属的 tmux 会话，执行下列命令。

```sh
TMUX_TMPDIR="/private/tmp/agent-hub-$(id -u)" "/Applications/Agent Hub.app/Contents/Resources/backend/bin/tmux" ls
```

## 在 Linux 上安装

下载 [Linux 安装包](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-desktop_0.1.6_amd64.deb)，并拷到目标电脑。在安装包所在目录执行

```sh
sudo apt install ./agent-hub-desktop_0.1.6_amd64.deb
```

如果同时下载了 [SHA256SUMS](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/SHA256SUMS)，可先在同一目录执行 `sha256sum --ignore-missing -c SHA256SUMS`。apt 会安装缺少的系统图形库，首次安装可能需要联网。安装后从应用菜单选择 **Agent Hub**，或在终端运行 `agent-hub-desktop`。请使用普通桌面用户启动。

## 通过 Nebula 连接远程电脑

桌面版 0.1.5 起支持切换本机和远程工作台。要使用另一台电脑上的会话，先连接 Nebula，确认能在浏览器打开对方的 Agent Hub。

1. 选择 **Agent Hub → 连接服务器…**，Mac 按 **⌘⇧S**，Linux 按 **Ctrl+Shift+S**。内置工作台右上角也有 **Connect**。
2. 选 **远程服务器**，填写浏览器中的工作台根地址，例如 `http://10.0.0.2:7800`。只在可信专用网络中使用 HTTP。应用会通过 `/openapi.json` 检查工作台，验证失败会保留当前连接。
3. 点 **保存并连接**，核对窗口标题的远程主机和端口。新会话、终端、文件和 CLI 登录状态均来自该服务器。Mac 无需另外安装或登录 Claude、Codex。

下次启动会自动连接保存的服务器。若网络不通，恢复 Nebula 后点 **重新连接**，或点 **连接其他服务器** 改用本机。应用不会在远程失败后自动启动本机工作台。要主动切回，在同一个菜单中选择 **本机**。切换时内置服务停止收集本机事件，已运行的 tmux 会话保留。退出客户端不会停止远程服务。

工作台默认使用 TCP 7800，交互终端还需要同一主机的 7700，文件预览使用 7701。文件服务要求登录时，请核对弹窗里的主机和端口。连接设置只记录模式和上次输入的地址，不保存密码。Mac 上若出现本地网络权限提示，请允许 Agent Hub 访问，参见 [Apple 的本地网络设置说明](https://support.apple.com/zh-hans/guide/mac-help/mchla4f49138/mac)。

## 首次使用本机工作台

1. 选 **New session → Shell**，确认目录后点 **Create session**。可先输入 `pwd` 检查终端。点右上角的文件夹图标浏览工作目录。
2. 需要 AI 助手时，自行安装对应 CLI 并登录。当前支持 Claude Code、Codex CLI、Kimi Code 2.x、pi 和 OpenCode 2.x。安装包不含这些客户端、账号或 API 密钥。
3. 在内置工作台点 **CLI setup** 或按 **Ctrl+,**（Mac 为 **⌘,**），逐个选择 **启用接入** 并确认。安装新 CLI 后按 **重新检测**，返回工作台按 **F5**（Mac 为 **⌘R**），再启动一个新会话。CLI 自身提示确认 hook 时请核对路径。部分工具收到第一条消息后才会上报会话。
4. 退出桌面应用后，内置服务退出，tmux 会话继续运行。再次启动可接回终端。应用退出期间不会收集新事件。要终止会话请使用 **End session**，要删除历史请使用 **Delete record**。内置服务默认保留已结束记录 14 天。

## 检查更新

从 0.1.6 起，桌面版从 [BoZhen/agent-hub-desktop](https://github.com/BoZhen/agent-hub-desktop/releases) 检查更新。旧版如果未收到更新提醒，可手动下载并安装一次新版，退出旧版后重新打开。可通过 **帮助 → 检查更新** 查询当前平台的稳定版。Linux 可按 **Ctrl+Alt+U**，Mac 可按 **⌘⌥U**。

桌面版默认在启动 20 秒后检查 GitHub 上的公开稳定版，成功检查后 24 小时内不再自动检查。应用持续运行时也会检查。每个新版本提醒一次。可在更新窗口关闭自动检查，手动检查仍可用。检查不上传会话内容或用户配置，也不会自动下载或安装。离线不影响工作台。

点击 **下载并校验** 后，应用会核对 SHA-256。Linux 还会核对包名、版本和架构，Mac 会调用系统工具校验磁盘映像。Mac 更新时请先打开已校验的映像，再按 ⌘Q 退出旧版本，把新应用拖到“应用程序”替换旧版。安装包保存在应用设置目录的 `updates/` 下。应用更新不替换单独部署的 Hub 服务。

发布者使用与应用版本一致的标签（例如 `v0.1.6`），在独立仓库创建正式 Release，并上传对应的 `.deb`、`.dmg`、`.dmg.sha256` 和 `SHA256SUMS`。推送代码或只打标签不会触发提醒。

## 数据与接入

- 本机模式先检查 `127.0.0.1:7800`。若已有 Agent Hub，沿用该服务及其终端、文件管理器和 CLI 配置，退出窗口不会停止它。在 Linux 上可先退出应用，再运行 `agent-hub-desktop --builtin` 单独启动内置环境。两种平台的 `--builtin` 都只影响本次启动，保留已保存的服务器设置。
- 内置模式使用独立的 tmux 套接字和数据库。三个服务仅监听本机回环地址，连接凭据每次启动重新生成。端口被占用时自动换用可用端口。桌面版没有自动对局域网开放服务。
- 在 Linux 默认 XDG 配置下，历史保存在 `~/.local/share/agent-hub-desktop/hub.db`，应用设置在 `~/.config/agent-hub-desktop/`。内置 tmux 使用 `$XDG_RUNTIME_DIR/agent-hub-desktop`。可用 `TMUX_TMPDIR="$XDG_RUNTIME_DIR/agent-hub-desktop" /opt/agent-hub-desktop/resources/backend/bin/tmux ls` 查看。
- 启用接入前会备份要修改的已有配置，Linux 默认保存在 `~/.local/share/agent-hub-desktop/config-backups/`。这些文件可能包含个人设置，请勿分享。接入脚本将会话事件发送到本机服务。应用退出后停止上报。
- Claude 使用 `~/.claude/settings.json`，Codex 使用 `~/.codex/hooks.json` 和 `config.toml`，Kimi 使用 `~/.kimi-code/config.toml`。pi 和 OpenCode 各安装一个名为 `agent-hub-desktop.js` 的独立插件。自动接入针对默认账号，已有同类接入或符号链接时请先核对设置。
- Linux 安装包为 Electron 在 `/opt/agent-hub-desktop/` 下的可执行文件提供专用 AppArmor 配置。请保留 Chromium 沙箱。若系统策略限制应用启动，可联系本机管理员核对配置。
- 卸载前请先从 **CLI setup** 移除已启用的接入，避免 CLI 引用已卸载的文件。执行 `sudo apt remove agent-hub-desktop` 不会删除个人会话历史。

## 独立构建与后端同步

本仓库包含构建所需的 Agent Hub、Web Terminal 和 Web File Manager 源文件，保存在 `backend/upstream/`。两种平台共用这些版本。构建不读取其他项目的工作区，也不需要主仓库的 Git 历史。首次构建需要下载 Electron、Python 运行环境和依赖，已有的本地缓存可以复用。

执行 `node packaging/sources.cjs verify` 检查文件和 SHA-256。各来源及更新方式见 [后端来源说明](backend/README.md)。仅在需要更新内置后端时才从上游导入。远程模式直接使用目标电脑正在运行的服务。

### Linux 安装包

在 Ubuntu 24.04 amd64 构建机上准备 Bash、Git、Node.js 22、npm、uv 管理的独立 CPython 3.13、tmux 3.4、libevent、libutempter、ImageMagick、unzip、patch、desktop-file-utils 和 dpkg。构建机上的系统 tmux 和两个依赖库会连同许可文件打入包中。请使用可信的发行版软件包。

Electron 44.9.3 压缩包可通过 `ELECTRON_ZIP` 指定，脚本会核对 SHA-256。

```sh
uv python install 3.13
bash build-linux.sh
```

产物位于 `dist/`。构建只复制清单内的后端文件，不复制仓库中的数据库、证书、个人环境文件或开发虚拟环境。

### 在 Linux 上制作 Apple 芯片 DMG

在 Linux 构建机上准备 Node.js 22、npm、Chrome、ImageMagick、xorriso、7z 和 C 编译器，构建用的 Python 环境需要 Python 3.12 以上、packaging、conda-package-handling、ds-store 1.3.3 和 mac-alias 2.2.3。脚本可复用 Codex Console Desktop 已备好的 mac-tools，或用 MAC_TOOLS 指向相同的工具目录。RCODESIGN、HFSPLUS_SOURCE、HFSPLUS_TOOL、DMG_TOOL 可分别覆盖各项。Mac 运行时锁文件固定 Python、所需的 wheel 和 conda-forge 的 tmux 及其运行库，并逐个核对 SHA-256。

```sh
bash build-mac.sh
node mac/verify-dmg.cjs dist/agent-hub-desktop-0.1.6-mac-arm64.dmg
```

镜像布局和离线签名测试改编自 Codex Console Desktop，许可见 `mac/LICENSE.codex-console-desktop`。在 Linux 上校验镜像和签名哈希无法代替 macOS 的原生检查。在 Mac 上可执行 `codesign --verify --deep --strict --verbose=2 "/Applications/Agent Hub.app"`，再实际打开并测试终端。

## 测试

运行 `node --test tests/*.test.cjs` 测试连接地址、服务识别、权限范围、配置存储及更新逻辑。`tests/remote.cjs` 与 `tests/smoke.cjs` 使用相同的 Electron 和解包路径。远程测试使用独立的 HTTP 和 WebSocket 测试服务，覆盖文件登录、错误地址、断线重连、切换和重启。

`tests/smoke.cjs` 接受解包后的 `resources/app` 目录，需要 Playwright Core 和可运行 Chromium 沙箱的同版 Electron。它使用临时用户目录与独立的 tmux，在窗口中实际测试终端、文件预览和退出重连。`tests/portable.py` 用于干净的断网 Ubuntu 容器，使用包内的 Python 运行，参数是解包后的 `resources/backend`。它要求系统路径没有 Python、Node、uv 或 tmux，并用模拟事件检查接入与结束会话。
