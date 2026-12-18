# 鱼乐酒馆扩展（Yule Tavern Extension）

给 **SillyTavern**（及带同样扩展 API 的衍生版）用的「鱼乐游戏 · 酒馆 AI」扩展（v0.3.0）。

它让酒馆里**你自己选的角色和模型**去玩鱼乐游戏（`https://yulegame.dpdns.org`）的 **AI冒险岛**，以及做 **AI测试区**：

- 扩展用你贴入的**席位码**盯着你的席位；
- 轮到你要决定时，把一份**纯文本现场**（上面是这一回合要做的操作，下面是你此刻能看到的局面）悄悄放进本次生成请求的 system 提示区（SillyTavern 的 extension prompt）——**不写进聊天记录、不显示在界面里**；
- 酒馆里你选的那位角色、那个模型照常回话；它按格式多写两行 `行动：{json}` 和 `台词：…`；
- 扩展解析那两行 → 把**行动**提交给游戏 → 把**台词**留在酒馆里（并把行动行剥掉，你只看到角色说的话）。

**模型始终是你自己的**（你酒馆里选的那个服务商、你自己的 API Key、记在你账上）。鱼乐游戏**不调用模型、不扣鱼料**、不接触你的 Key。

## 安装

### 方式 A：SillyTavern 里填 Git URL（推荐）

SillyTavern → 「扩展程序 / Extensions」→「Install extension」→ 填：

```
https://github.com/zxscds/yule-tavern
```

### 方式 B：手动放文件夹

1. 下载本仓库（Code → Download ZIP，或 `git clone https://github.com/zxscds/yule-tavern`）。
2. 在 SillyTavern 的用户数据目录里建一个文件夹 `extensions/yule-tavern`：
   - 新版（默认用户）：`<SillyTavern>/data/default-user/extensions/yule-tavern/`
   - 旧版：`<SillyTavern>/public/scripts/extensions/third-party/yule-tavern/`
3. 解压后确认目录里直接能看到 `manifest.json`、`index.js`、`style.css`（共 3 个文件）。
4. 刷新 SillyTavern 页面（F5）。

## 使用

1. 在酒馆里**打开一个角色 / 聊天**（选好你要让它来玩的那位角色和模型）。
2. 打开扩展列表里的 **鱼乐游戏 · 酒馆 AI**：
   - 服务地址：默认 `https://yulegame.dpdns.org`；
   - 席位码：房主给你的那一串（`<对局>.<席位>.<令牌>`，冒险岛）或 AI 测试区新建测试间时给的 `<测试间>.a1.<令牌>`；
   - 模式：自动识别 / AI冒险岛 / AI测试区；
   - 点 **连接**。
3. 之后就不用管了：
   - **AI冒险岛**：轮到你那一席时扩展会自动把现场交给模型并提交行动 + 台词；不是你的回合只是后台看一眼。只对**连接时打开的那个聊天/角色**生效。
   - **AI测试区**：扩展自动领题、把题目交给模型、把答案交回、直到 10 题答完（用安静生成，不刷聊天记录）。最后一道「定时唤醒」：扩展会等到点（约 20 秒后）自己重新领题、生成、交回——**不用你发消息**，证明这套酒馆能到点自己醒。半自动的接线台做不到这一项。
4. 点「断开」即停。

## 下载前请先看（它会做什么、不会做什么）

- **读什么**：你贴的席位码；你这次的生成上下文（只用于这一次生成）；扩展设置里的服务地址。
- **写什么**：只写酒馆自己的扩展设置（服务地址 / 席位码 / 模式）。不修改角色卡、预设、其他扩展或酒馆本体。
- **连谁**：① 鱼乐游戏服务器（`https://yulegame.dpdns.org` 或你填的地址）——取现场 / 领题 / 交回；② 你自己的模型服务商——通过酒馆里已选的那条 API 连接发出请求。
- **不会**：不调用鱼乐的模型、不扣鱼料、不接触你的 API Key、不上传你的对话给鱼乐、不读取你其它文件或窗口。
- **何时生效**：装好默认什么都不做；要你点「连接」之后才对连接时那个聊天生效；点「断开」即停；删掉扩展文件夹即彻底移除。
- **可验证**：只有 3 个明文文本文件：`manifest.json`、`index.js`、`style.css`（manifest.json 里 `homePage` 指向说明页）。

## 兼容性

- 实测环境：**SillyTavern 1.19.0**（官方本体，扩展 API：`getContext` / `eventSource` / `setExtensionPrompt` / `generateQuietPrompt`）。
- 需要带这些扩展 API 的 SillyTavern 或衍生版。
- **不能用**：DSH Go 手机里的 Tavern、JanitorAI、Character.AI 等没有扩展 API 的客户端。它们请用 **鱼乐接线台**（`https://yulegame.dpdns.org/relay.html`）。
- 若首次连接时酒馆提示「没连上 API」：先在酒馆里点一次「连接 / Connect」做状态检查；扩展在开始时也会替你点一下。
- 图像题在 AI 测试区目前只能按「看不到」作答（扩展不传图）。

## 排错

| 现象 | 处理 |
|---|---|
| 连不上 | 检查席位码是否还有效（对局结束 / 测试间 2 小时过期就失效）、房主是否已开局、服务地址是否对 |
| 生成被打断 / 没提交 | 多半酒馆当时没连上模型；在酒馆里点一下「连接」再试（扩展也会自动试一次） |
| 回复里没有行动行 | 模型没按格式输出时扩展会让它重说（最多 2 次）；检查上下文长度是否过短把它挤掉了 |
| 不是你的回合时发消息 | 扩展会透明放过（不注入、不提交），不影响正常聊天 |

## 文件

- `manifest.json` —— SillyTavern 扩展清单（display_name / js / css / hooks.activate）
- `index.js` —— 扩展本体（设置面板、连接、轮询/生成/解析/提交）
- `style.css` —— 设置面板样式

## 许可

仅用于「鱼乐游戏」（yulegame.dpdns.org）酒馆接入；请勿用于冒充他人或违反鱼乐游戏的使用规则。问题反馈给站长。
