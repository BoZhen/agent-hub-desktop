# 内置服务的来源

桌面代码维护在本仓库。内置服务随版本固定，正常构建只读取 `upstream/` 里的源文件和清单。每个清单记载来源提交、是否从工作区导入及每个文件的 SHA-256，构建时逐项校验并只复制清单中的文件。

| 清单 | 上游 | 导入范围 |
| --- | --- | --- |
| `hub.json` | [Agent Hub](https://github.com/BoZhen/agent-hub) | Python 包、工作台静态文件和模板、pi 与 OpenCode 接入脚本、MIT 许可 |
| `terminal.json` | [Web Terminal](https://github.com/BoZhen/webterminal) | 终端服务与静态资源，包括 xterm 和字体 |
| `files.json` | [Web File Manager](https://github.com/BoZhen/web-file-manager) | 文件服务、PDF.js、MathJax 及相应许可 |

首次导入的 Hub 包含其工作区尚未提交的桌面适配和工作台变更，因此清单中 `worktree` 为 true。此时提交号只标记基础版本，文件哈希标记实际打包内容。两个伴随服务均直接从清单中的 Git 提交导入。Web Terminal 的上游 README 声明使用 MIT 许可，xterm 的许可另见 `packaging/xterm-LICENSE`。打包期间对终端应用 `packaging/terminal-contrast.patch` 并为文件预览准备本地依赖。

## 更新某个来源

在桌面仓库根目录运行。每个组件可单独更新。下例假设上游仓库位于同级目录，最后一个参数可以是完整提交号或 HEAD。

```sh
node packaging/sources.cjs sync hub ../agent-home HEAD
node packaging/sources.cjs sync terminal ../web-terminal HEAD
node packaging/sources.cjs sync files ../web-file-manager HEAD
node packaging/sources.cjs verify
git diff --stat -- backend/upstream
```

需要验证上游尚未提交的修改时，可以把最后一个参数改成 `--worktree`。这个模式只导入上游 Git 已跟踪的指定源文件。更新后检查差异、许可和依赖版本，再验证两种安装包。上游已经包含终端配色修复时，同步调整补丁步骤。

集成脚本和内置服务入口分别为 `integration.py` 和 `runner.py`。用户的 CLI 设置、认证文件、数据库、会话记录和端口凭据只在运行时使用。
