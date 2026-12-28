# GPT Fast 快捷开关

DeepSeek Harness（DSH）插件。在原生模型菜单里为当前会话开启优先处理，不替换推理等级、模型选择或团队协作。无需另行登录 Codex。

## 使用

1. 打开 **设置 → 模型**，在已经保存的 **OpenAI Responses** 渠道上点 **编辑**，打开 **Fast 模式**。这个开关即时保存，不随编辑器的「取消」回退。它只开放会话入口，不会自动启用优先处理。
2. 在会话中选用该渠道的 GPT 模型（例如 `gpt-6.3-astra`）。点击输入框下方的模型名，在推理等级下方打开 **Fast**。
3. 模型名旁出现闪电后，下一次符合条件的请求会申请优先处理。关掉 **Fast** 只影响这个会话；关闭渠道的 **Fast 模式** 则清除该渠道所有会话的选择。

默认全部关闭。选择按「渠道 + 会话」保存：同一渠道切换不同 GPT 模型会沿用开关，新会话和其他渠道不会继承。停用插件会停止修改请求，但不主动删除已保存的选择。

**闪电表示已选择 Fast，不是服务端确认。** 服务商或中转渠道可能忽略、拒绝或额外计费。如果渠道不支持，请关闭 Fast 后重试。插件不会自动降级重发。

## 安装

适用于 DSH `^0.4.0-rc.1`，已在 `0.4.0-rc.1` 上做离线适配器测试。打开 **插件 → 添加插件**，填入 [GitHub Release](https://github.com/GV-megumi/dsh-gpt-fast/releases) 的 `.tgz` 安装包地址：

```text
https://github.com/GV-megumi/dsh-gpt-fast/releases/download/v0.1.1/dsh-gpt-fast-0.1.1.tgz
```

会话指纹需要浏览器的 Web Crypto，请使用桌面客户端、localhost 或 HTTPS 页面。新建渠道请先保存；非 Responses 渠道或非 `gpt-` 模型不会提供会话入口。请勿与接管同一路由的其他 Fast 插件叠加使用。

## 请求与数据

- 适配 DSH 原生 pi-ai 的 OpenAI Responses 流式对话。对匹配的请求只在最外层补充优先处理参数 `"service_tier":"priority"`。已有服务等级时不覆盖，不更改模型名、推理等级、工具调用、历史消息或响应流。
- DSH 当前没有开放请求体编辑事件。插件通过 `llm/stream` 的异步上下文和 `llm-pi-ai/request-headers` 的请求元数据限定范围，在主进程包装 `fetch`，仅检查匹配地址的 POST。无额外代理端口、认证流程、标记请求头或额外模型请求。停用后包装失效。
- 支持直连和 `billion-context` 的本机回环转发。仅在转发路径内的协议、主机及路径与当前渠道的 Responses 地址完全一致时添加参数，不改写地址或绕过转发。`/v1/messages` 不在范围内。
- 默认跳过无会话、辅助用途、非对话、非标准请求体和不匹配的请求。若未来 DSH 或 SDK 改变请求格式，插件可能不再添加参数。登录、原生重试、工具 ID 回放和流式解析仍归 DSH 处理。
- 插件使用 DSH 自带设置同步渠道标识、配置命名空间和已开启会话的 SHA-256 指纹，不保存会话原文、原始会话 ID、请求体或密钥。关闭不再使用的渠道许可可清空相应指纹。

## 开发与验证

使用 Node.js 24，在仓库目录执行：

```sh
npm ci --ignore-scripts
npm test
npm pack --dry-run
```

可选集成检查：在设置了 `DSH_INSTALL_DIR` 的独立 DSH Node 进程执行 `test/dsh-smoke.mjs`。桌面版要用能读取 ASAR 的应用运行时（`ELECTRON_RUN_AS_NODE=1`）。若 `DSH_PROFILE_DIR` 对应的配置中已安装 `billion-context`，可另起进程执行 `test/dsh-smoke.mjs --bili`，用其真实拦截器将请求交给临时回环接收器。两种测试都使用合成会话、离线响应和本机 DSH 适配器，对比原生与 Fast 请求，并检查历史工具调用的配对。不使用真实渠道或 API 密钥。

## English

In **Settings → Models**, click **Edit** on a saved OpenAI Responses provider and turn on **Fast mode**. This switch saves immediately, independently of Apply and Cancel. Then click a GPT model name in the composer and toggle **Fast** for this chat. The bolt indicates an opt-in, not a promise of speed. The provider may charge extra, ignore the request or reject it. Turning off provider permission clears that provider's chat selections.

The plugin adds `service_tier: priority` to eligible native requests without taking over authentication, tools, streaming or retries. It uses a scoped fetch wrapper and stores provider identifiers and chat fingerprints in DSH settings. No added telemetry or model calls. Install the `.tgz` asset from GitHub Releases.
