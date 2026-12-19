# Magpie 模型网关

在 [Operit2](https://github.com/AAswordman/Operit2) 的模型设置里选择 [Magpie](https://github.com/yetone/magpie) 提供的模型或路由组。这个非官方插件只连接网关，不包含网关程序。

## 快速开始

1. 在网关设备上安装 Magpie，添加至少一个可用供应商。如需自动切换，在 Magpie 中建立路由组并配置策略。保持应用运行，或在终端运行 `magpie serve`。
2. 在 Operit2 的插件市场安装并启用「Magpie 模型网关」。也可以从 [GitHub 发布页](https://github.com/xinchenok/OperitForge/releases/tag/package-io-github-xinchenok-magpie-v1.0.0) 下载 .toolpkg 并本地导入。
3. 在模型设置中新建供应商，选择 Magpie。同机默认地址为 `http://127.0.0.1:3425/v1`，本机默认密钥填 `magpie`。如果已启用访问控制，填网关签发的密钥。
4. 测试连接，刷新模型列表，选择模型或 `group/组名`，保存后发起对话。测试连接只查询模型列表，不验证上游额度。

手机与网关分开时，127.0.0.1 指向运行 Operit Core 的设备。请使用 Core 能访问的受保护网关地址，跨网络优先使用 HTTPS 和专用密钥。不要把上游供应商密钥填入本插件。

## 能力与边界

- 支持多轮文本、系统提示、模型列表、连接测试、输入量估算，以及上游返回的输入、输出和缓存用量。路由与故障切换由 Magpie 执行。
- 一次性返回完整文本。暂不支持流式输出、多模态、原生工具调用和账户管理。输入估算值仅供参考。
- 对话历史和网关密钥会发送给配置的网关。网关按自身设置转发请求。插件不读取本地订阅、不保存密钥、不上报统计。
- 列表为空时检查 Magpie 供应商和密钥权限。出现 HTTP 401 时检查网关密钥，出现 429 时检查限流和路由组额度。

## 开发

包 ID 为 `io.github.xinchenok.magpie`，ToolPkg API 为 `2.0.1`。在源码目录执行 `node --test test.cjs` 和 `python build.py`。仅依赖 Node.js 和 Python 标准库。生成的 .toolpkg 位于源码目录的上一级。
