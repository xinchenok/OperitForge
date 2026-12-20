# Magpie 模型网关

在 [Operit2](https://github.com/AAswordman/Operit2) 的侧边栏或工具箱打开 **Magpie 控制台**，选择本机或空间设备。默认配置无需输入网关 IP、端口和密钥。本插件是 [Magpie](https://github.com/yetone/magpie) 的非官方客户端。

## 安卓手机独立使用

1. 在 Operit2 中安装并启用插件。手机需为 ARM64，默认终端选可用的 Linux（PRoot 或 chroot）或已连接的 Termux。普通 Android 系统 Shell 不支持安装。
2. 打开 **Magpie 控制台 → 本机 → 安装或打开 Magpie**。首次下载约 100 MB，需要终端能访问 GitHub Releases，并有 curl 或 wget、sha256sum 和 mktemp。请保持页面打开。
3. 插件先使用当前终端 `~/.local/share/operit-magpie/bin/magpie` 或 PATH 中的程序。仅当两处均找不到时，才查询 GitHub 最新正式版，按终端类型下载 Android 或 Linux ARM64 文件并校验 SHA-256。查询失败时使用已核验的 v0.1.6918 安装包。不会修改系统 PATH。
4. 在管理页配置上游供应商或登录已有账号。返回插件，点 **刷新设备和模型 → 设为聊天模型**。无需电脑。不同 Linux 实例和 Termux 各有独立目录，若切换终端后找不到已有安装，先切回原来的默认终端。

## 自启与更新

- **Magpie 控制台 → 本机 → 随 Operit 启动网关** 默认关闭。开启后立即检查服务，Operit 创建和回到前台时也会尝试启动本机已有程序。自启不下载文件，不弹出管理页。设置按设备保存，关闭后不会中断当前对话。这个选项不负责手机开机启动或系统后台保活。
- **检查主程序版本** 显示终端中安装的版本，安卓端还会查询官方正式版。**更新 Magpie 主程序** 调用官方 `magpie update`，可能重启服务。也可以使用 Magpie 自己的更新按钮。更新后直接重新打开即可，不会按旧版哈希覆盖程序。
- Operit 插件版本和 Magpie 主程序版本分别管理。已经安装旧版插件时，直接更新插件，无需卸载。

测试范围包括官方安装文件校验、模拟终端和 Windows Core。尚未在安卓真机上验证安装与 WebView。

## 桌面端快速开始

1. 从 [GitHub 发布页](https://github.com/xinchenok/OperitForge/releases/tag/package-io-github-xinchenok-magpie-v1.3.0) 下载 .toolpkg，在 Operit2 导入并启用。从旧版升级可直接导入，保留现有供应商。
2. 打开 **Magpie 控制台**。已有网关会自动读取模型。首次使用可点 **打开 Magpie 控制台** 启动本机 Magpie Web 并进入管理页，配置上游供应商。已有配置只需点 **启动网关**。这两个按钮要求 Operit 终端可以运行 magpie 命令。
3. 返回面板点 **刷新设备和模型**。选用模型会自动创建或复用对应设备的 Operit 供应商，并切换全局聊天模型。也可在原生模型设置中继续添加模型。
4. 点击 **路由组详情** 或 **查看额度** 可读取所选设备的 Magpie 信息。退出页面后服务继续运行，可从 Operit 终端关闭对应的 Operit Magpie Web 或 Gateway 会话。

## 手机连接电脑

在 Operit Link 配对两台设备并加入同一空间，确保双方具有 runtime.execute 权限。在手机插件面板点电脑名称，必要时点 **启动远端网关**。模型查询和对话通过 Tools.device 在电脑本机执行，无需向局域网开放网关端口。设备离线不会自动切换到其他设备。完整 Web 管理页面使用本机回环地址，需在网关所在设备打开。

默认网关使用 127.0.0.1 的 3425 端口，安卓 Web 管理页自动选择空闲端口，桌面默认 3430。使用非默认端口、独立服务器或自定义密钥时，在 Operit 原生模型设置中配置 Magpie 供应商，面板会读取已有配置。不要填入上游供应商密钥。远程直连建议使用 HTTPS 和专用网关密钥。

## 聊天快捷命令

- `/magpie devices` 查看空间设备和设备 ID。
- `/magpie autostart on`、`off`、`status` 设置或查询自启。命令更改在下次启动或回到前台时生效。
- `/magpie version` 查看本机主程序版本。
- `/magpie list` 查看本机模型，末尾可加设备 ID。
- `/magpie use group/work` 选用路由组，末尾可加设备 ID。

## 能力与边界

- 支持多轮文本、系统提示、模型列表、连接测试、输入量估算，以及上游返回的输入、输出和缓存用量。路由与故障切换由 Magpie 执行。
- 一次性返回完整文本。暂不支持流式输出、多模态和原生工具调用。输入估算值仅供参考。账户管理使用 Magpie 自带的 Web 界面。
- 对话历史和网关密钥会发送给配置的网关。网关按自身设置转发请求。插件不读取本地订阅、不保存密钥、不上报统计。
- 列表为空时检查 Magpie 供应商和密钥权限。出现 HTTP 401 时检查网关密钥，出现 429 时检查限流和路由组额度。

## 开发

包 ID 为 `io.github.xinchenok.magpie`，ToolPkg API 为 `2.0.1`。在源码目录执行 `node --test test.cjs` 和 `python build.py`。仅依赖 Node.js 和 Python 标准库。生成的 .toolpkg 位于源码目录的上一级。
