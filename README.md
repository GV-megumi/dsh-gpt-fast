# GPT Fast 快捷开关

DeepSeek Harness（DSH）插件。在原生模型菜单里为当前会话开启优先处理，不替换推理等级、模型选择或团队协作。无需另行登录 Codex。

## 使用

1. 打开 **设置 → 模型**，在已经保存的 **OpenAI Responses** 渠道上点 **编辑**，打开 **Fast 模式**。这个开关即时保存，不随编辑器的「取消」回退。它不会自动开启独立会话的 Fast；已开启 Fast 的主会话派发的子智能体可在这个渠道上跟随。
2. 在会话中选用该渠道的 GPT 模型（例如 `gpt-6.3-astra`）。点击输入框下方的模型名，在推理等级下方打开 **Fast**。
3. 模型名旁的**实心闪电**表示已选择 Fast，下一次符合条件的请求会申请优先处理。**空心闪电**和菜单中的「正在同步」表示设置尚未确认，此时开关暂不可用。关掉会话的 **Fast**，跟随它的子智能体也会停用。关闭渠道的 **Fast 模式** 则清除该渠道所有会话的选择。

## 跨工作区记住上次选择

**同一份 DSH 配置下，每个渠道分别记住最后一次在主会话里手动切换的结果。** 不同工作区共用这个默认值，重启后仍然有效。新建、切回或重新打开一个没有单独设置过 Fast 的普通空白会话，都会跟随该渠道的最新选择。模型菜单和闪电显示的是当前选择，打开会话本身不会写设置。

例如，在工作区 A 开启 Fast，切到工作区 B，哪怕 B 复用了昨天留下的空白会话，也会显示闪电。B 发出第一条消息后，在 A 关闭 Fast 不会改变 B；如果 B 还没发消息、也没手动切换，B 会一起关闭。

- 首轮对话开始时，各渠道的选择固定下来。之后即使清空、压缩或恢复对话，也不会重新套用默认值。手动在空白会话里开启或关闭 Fast，则立即固定该渠道的选择。普通分叉、侧聊、回退和子智能体不套用空白会话默认值。
- 如果首轮在第一步前中止，界面会通过 DSH 已认证的只读通道等待该会话的设置保存结束，再刷新状态。此通道仅接受所有者请求，不返回会话内容，不修改设置，也不发送模型请求。
- 首次安装默认关闭。升级保留已有的默认值和选择。v0.1.4 及更早版本未区分自动开启与手动开启，因此已保存为开的会话仍开启；旧版未记录主会话的单独关闭，尚未发送且无记录的空白会话会跟随默认值。如需固定关闭，请在该会话中关闭一次。已发过消息的会话不受影响。
- 单独切换子智能体或恢复跟随不会更新默认值。关闭渠道许可会同时清除该渠道的默认值与会话选择。停用插件不主动清除设置。
- 读取设置失败时不显示旧闪电。渠道归属和设置版本仍可核对时，可在模型菜单重试或关闭 Fast；同名渠道已被覆盖、目录不可用或版本过期时，只提供重试，避免误改原渠道。

**实心闪电不是服务端确认。** 服务商或中转渠道可能忽略、拒绝或额外计费。如果渠道不支持，请关闭 Fast 后重试。插件不会自动降级重发。

## 子智能体

- DSH 派发的本地子智能体（包括继承上下文的派发和多级派发）默认**跟随主会话**。每次请求都按主会话当前模型所在渠道的选择判断，主会话切换 Fast 后，已有子智能体从下一次请求起跟随。不改模型、推理等级或子会话的缓存标识。
- 主会话和子智能体都必须使用已允许 Fast 的 GPT / OpenAI Responses 渠道才能继承。即使主会话开了 Fast，子智能体换到未授权渠道也不会申请优先处理。并行派发时，每个符合条件的请求都可能产生额外费用。
- 想单独控制某个子智能体，在其模型菜单切换 **Fast**。这个选择只影响它在该渠道的请求。选择 **恢复跟随主会话** 可清除单独设置。升级前已单独开启的选择仍有效，没有保存过选择的子智能体默认跟随。若界面读取主会话失败，可重试或直接为该子智能体关闭 Fast。
- 普通分叉、侧聊、独立新会话和外部进程不继承。插件通过 DSH 的运行中智能体树确定归属；无法确定时不添加继承参数，不会阻止原生请求。

## 安装

适用于 DSH `^0.4.0-rc.1`，已在 `0.4.0-rc.1` 上做离线适配器测试。打开 **插件 → 添加插件**，填入 [GitHub Release](https://github.com/GV-megumi/dsh-gpt-fast/releases) 的 `.tgz` 安装包地址：

```text
https://github.com/GV-megumi/dsh-gpt-fast/releases/download/v0.1.6/dsh-gpt-fast-0.1.6.tgz
```

会话指纹需要浏览器的 Web Crypto，请使用桌面客户端、localhost 或 HTTPS 页面。新建渠道请先保存；非 Responses 渠道或非 `gpt-` 模型不会提供会话入口。请勿与接管同一路由的其他 Fast 插件叠加使用。

## 请求与数据

- 适配 DSH 原生 pi-ai 的 OpenAI Responses 流式对话。对匹配的请求只在最外层补充优先处理参数 `"service_tier":"priority"`。已有服务等级时不覆盖，不更改模型名、推理等级、工具调用、历史消息或响应流。
- 每次请求准备时先确认会话已经开启 Fast，再在开始流式处理及发送前核对渠道配置。准备后才开启 Fast 不会加速这次请求。即使名称和地址相同，原地更换凭据引用、切换生效渠道或收到 DSH 凭据更新通知，尚未发送的旧请求也按普通方式继续。新请求重新判断；已经发送的请求不受影响。
- 首轮保存会话选择时，会再次核对当前渠道及授权。其他渠道的凭据更新不会让本会话丢失选择；实际换了渠道配置、撤销许可或手动关闭时，不会用旧默认值覆盖新设置。
- DSH 当前没有开放请求体编辑事件。插件在 `agent/request` 获取本次临时许可，在 `llm/stream` 验证 DSH 原生对话标记，并在发送前核对 `llm-pi-ai/request-headers` 的实际地址。主进程只对匹配范围内的 `fetch` POST 补参数，无额外代理端口、认证流程、标记请求头或额外模型请求。停用后包装失效。
- 支持直连和 `billion-context` 的本机回环转发。仅在转发路径内的协议、主机及路径与当前渠道的 Responses 地址完全一致时添加参数，不改写地址或绕过转发。`/v1/messages` 不在范围内。
- 默认跳过无会话、辅助用途、非对话、非标准请求体和不匹配的请求。第三方插件直接动态注册的独立渠道无法可靠核对凭据变更，不添加 Fast；这不影响在 DSH 模型设置里配置的兼容中转地址。若未来 DSH 或 SDK 改变请求格式，插件可能不再添加参数。登录、原生重试、工具 ID 回放和流式解析仍归 DSH 处理。
- 插件使用 DSH 自带设置同步渠道标识、配置命名空间、默认值和会话指纹（SHA-256，记录已开启或手动关闭的会话）。宿主通过只读投影告诉界面当前会话能否跟随默认值。默认跟随不写入子会话指纹，不保存会话原文、原始会话 ID、请求体或密钥。关闭渠道许可可清空相应指纹。

## 开发与验证

使用 Node.js 24，在仓库目录执行：

```sh
npm ci --ignore-scripts
npm test
npm pack --dry-run
```

从源码使用须先运行 `npm run build`，将共享判断和客户端入口合成 `dist/client.js`。测试和打包会自动构建；GitHub 安装包已包含产物，无需用户构建。

可选集成检查：在设置了 `DSH_INSTALL_DIR` 的独立 Node 进程执行 `node test/dsh-smoke.mjs`。若安装目录在 ASAR 中，请使用应用运行时（`ELECTRON_RUN_AS_NODE=1`）。若 `DSH_PROFILE_DIR` 对应的配置中已安装 `billion-context`，可另起进程执行 `node test/dsh-smoke.mjs --bili`，用其真实拦截器将请求交给临时回环接收器。两种测试使用真实 Cordis 加载器、DSH 会话和投影模块、合成的智能体树、内存设置、离线响应和本机 DSH 适配器，核对跨工作区复用空白会话、主子会话、同名渠道热切换、历史工具调用配对和单独停用插件后的请求体。不使用真实渠道或 API 密钥。

## English

In **Settings → Models**, click **Edit** on a saved OpenAI Responses provider and turn on **Fast mode**. This switch saves immediately, independently of Apply and Cancel. Then click a GPT model name in the composer and toggle **Fast** for this chat. An outlined bolt means the setting is syncing and the switch is temporarily unavailable. A solid bolt indicates an opt-in, not a promise of speed. The provider may charge extra, ignore the request or reject it. Turning off provider permission clears that provider's chat selections.

Within a DSH profile, each provider remembers the last manual main-chat choice across workspaces and restarts. Untouched independent blank chats, including reused or restored ones, follow it until their first turn. A manual choice in a blank chat takes precedence. Opening a chat never changes the default. Revoking provider permission clears it.

Upgrades preserve saved defaults and opt-ins, including automatic opt-ins from older versions. Before v0.1.5, a manual main-chat opt-out left no record. Such a blank chat follows the current default until you make a choice or start the chat. Existing conversations with previous turns are unaffected.

Local subagents follow the main chat's current Fast choice on each request, including nested delegations. Both active routes must qualify. An explicit child choice overrides inheritance on that provider until you select **Follow main chat again**, without changing the new-chat default. Ordinary forks, side chats and external agents do not inherit. Priority charges can apply to each child request.

Fast must be on when the request is prepared and still apply to the same provider configuration when sent. A credential update invalidates priority for pending requests, not the underlying requests. Unrelated credential updates no longer discard the first-turn choice for an unchanged provider. If a settings refresh fails and the active provider cannot be verified, the menu offers only a retry.

The plugin adds `service_tier: priority` to eligible native requests without taking over authentication, tools, streaming or retries. It uses a scoped fetch wrapper and stores provider identifiers, defaults and chat fingerprints in DSH settings. No added telemetry or model calls. Install the `.tgz` asset from GitHub Releases.
