# Magpie 模型网关

在 Operit 的侧边栏或工具箱打开 **Magpie 控制台**，连接本机或空间设备，搜索模型、选择路由组、查看额度。

## 安卓安装

1. 在 ARM64 手机上，将 Operit 默认终端设为 Linux（PRoot 或 chroot）或已连接的 Termux。
2. 打开 **Magpie 控制台 → 本机 → 安装或打开 Magpie**。首次安装从 GitHub 下载约 100 MB，校验后打开管理页。
3. 在 Magpie 中添加模型供应商或登录账号。
4. 返回控制台，点 **刷新设备和模型**，选择模型或路由组，点 **设为聊天模型**。

## 模型设置

在 Operit 模型设置中添加 **Magpie**，默认使用 **本机免密**。旧版供应商可在认证方式中切换到 **本机免密** 并保存。启用了密钥验证的网关请选择 **网关密钥**。

## 自动启动与更新

在 **本机** 打开 **随 Operit 启动网关**。启动 Operit 或回到前台时，插件会检查网关状态，按需启动本机服务。

点 **检查主程序版本** 查看版本，点 **更新 Magpie 主程序** 获取更新。再次打开时优先使用当前终端中已有的程序。

## 连接其他设备

通过 Operit Link 配对设备并加入同一空间。打开控制台，选择目标设备，点 **启动远端网关**，再选择聊天模型。

## 快捷命令

- /magpie devices 查看空间设备
- /magpie list 查看模型和路由组
- /magpie use group/work 切换路由组
- /magpie version 查看主程序版本
- /magpie autostart on 开启自启
- /magpie autostart off 关闭自启

## 开发

在源码目录执行 node --test test.cjs 和 python build.py。生成的 .toolpkg 文件在源码目录的上一级。
