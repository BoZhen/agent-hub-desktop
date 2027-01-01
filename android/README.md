# Agent Hub Mobile

Agent Hub Mobile 是 Agent Hub 的 Android 客户端，支持 Android 10（API 29）及以上版本。应用通过 WebView 显示服务器的 `/m` 页面，通过前台服务订阅会话事件，提供命令审批、完成提醒和通知栏回复。

[下载 APK](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-android-0.1.6.apk) · [SHA-256 校验文件](https://github.com/BoZhen/agent-hub-desktop/releases/download/v0.1.6/agent-hub-android-0.1.6.apk.sha256) · [版本说明](https://github.com/BoZhen/agent-hub-desktop/releases/tag/v0.1.6)

## 连接服务器

1. 在运行 CLI 的电脑上[部署 Agent Hub Web 服务](https://github.com/BoZhen/agent-hub/blob/main/SETUP.md)。手机与服务器接入同一个可信网络，可使用 Nebula 或 Tailscale。
2. 安装 APK，启动 **Agent Hub Mobile**。首次启动显示空白的服务器地址输入框。输入工作台根地址，例如 `http://hub.example:7800`，选择 **连接**。应用也接受指向 `/m` 的地址。
3. 客户端通过 `/openapi.json` 验证 Hub 的会话和事件接口。验证通过后，地址保存在当前设备上，应用加载手机页面并启动通知服务。
4. 更换服务器时，长按应用图标，选择 **服务器地址**。连接失败时也可通过应用内的地址面板修改设置。

工作台默认使用 TCP 7800，交互终端和文件预览分别使用 TCP 7700 和 7701。HTTP 适用于可信私有网络。应用仅保存验证通过的工作台地址，文件服务的登录信息可在登录时选择保存。

## 会话通知

- **命令审批**。请求持续 10 秒后显示通知，支持批准、拒绝及 CLI 提供的持续授权操作。
- **会话回复**。一轮对话结束 15 秒后，尚未查看的回复通过通知显示，支持在通知栏直接回复。
- **服务消息**。接收服务器通过 `/api/notify` 发送的通知。

应用在前台时，会话状态直接显示在手机页面。系统通知权限和后台运行权限由 Android 应用设置管理。客户端通过 `/api/stream` 订阅事件，连接中断后自动重试。

## 构建与测试

构建工具为 JDK 17、Android SDK Platform 35、Build Tools 35.0.0 和 Gradle 8.13。设置 `JAVA_HOME` 和 `ANDROID_HOME` 后，在 `android/` 目录执行以下命令。

```sh
./gradlew :app:testDebugUnitTest :app:lintRelease :app:assembleRelease
```

Gradle 默认使用官方仓库，可通过 `-PuseMirrors=true` 启用镜像。测试使用 Robolectric 模拟 Android 15 和本地 HTTP 服务，覆盖初次启动、服务器校验、地址保存、开机启动和快捷方式。

## 签名与发布

正式版应用标识为 `com.bozhen.agenthub.mobile`，调试构建使用 `.debug` 后缀。构建输出位于 `app/build/outputs/apk/release/app-release-unsigned.apk`。使用仓库外的发布密钥和 Android SDK 的 [apksigner](https://developer.android.com/tools/apksigner) 完成签名。

```sh
apk=agent-hub-android-0.1.6.apk
apksigner sign --ks "$ANDROID_RELEASE_KEYSTORE" --out "$apk" app/build/outputs/apk/release/app-release-unsigned.apk
apksigner verify --verbose --print-certs "$apk"
sha256sum "$apk" > "$apk.sha256"
```

Android 的 `versionName` 取自仓库根目录的 [`app/package.json`](../app/package.json)，与 macOS 和 Linux 共用版本号。发布时沿用正式版应用标识和签名证书，递增 `versionCode`，将 APK 及其校验文件与桌面安装包放在同一条 GitHub Release（如 `v0.1.6`）下。
