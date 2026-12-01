# dsh-ollama-control

给 [DeepSeek Harness](https://github.com/deepseek-ai) 用的 Ollama 控制台。不使用ollama的agent，仅通过ollama代理拉起。
An Ollama console for [DeepSeek Harness](https://github.com/deepseek-ai).

在侧边栏管理本地模型服务（启动 / 停止 / 看显存），并给每个模型注入自定义 system prompt——全部通过编辑纯文本文件完成，改完即生效。

Start, stop, and monitor local models from the sidebar, and inject a custom system prompt per model — all driven by plain text files, effective on save.

同时修掉了一个具体的 bug：Qwen3.5 默认开思考模式，会让 API 返回空内容且不报错。实测 7 种关闭写法，只有 `reasoning_effort: "none"` 有效，而大多数客户端不会发这个字段，本项目用一层本地代理强制补上。

It also fixes a concrete bug: Qwen3.5 enables thinking by default, which makes the API return an empty response without reporting any error. Of 7 ways tested to turn it off, only `reasoning_effort: "none"` works — and most clients never send that field, so this project forces it in through a local proxy.

---

## 它解决什么问题 / Why this exists

本地小模型接进 agent 框架时有两个具体障碍：

1. **Qwen3.5 默认开思考模式**，token 全花在思考上，API 返回空内容且不报错。实测 7 种关闭写法，只有 `reasoning_effort: "none"` 有效——而客户端不会自动发这个字段。
2. **本地模型没有统一的人格 / 约束配置**，每个客户端都要单独塞 system prompt。

这个插件用一个本地代理同时解决两件事：强制注入 `reasoning_effort: "none"`，并按模型名匹配注入 system prompt。

Two concrete obstacles when plugging a small local model into an agent framework:

1. **Qwen3.5 turns thinking on by default.** It burns the whole token budget on reasoning and returns an empty `content` with no error. Measured against 7 ways to disable it, only `reasoning_effort: "none"` works — and clients never send that field on their own.
2. **No central place to give a local model a persona or constraints.** Every client needs its own system prompt plumbing.

One local proxy solves both: it always injects `reasoning_effort: "none"`, and matches a system prompt to the requested model name.

---

## 架构 / Architecture

```
DSH ──► 11435 适配代理 / adapter ──► 11434 Ollama
          ├── 强制 reasoning_effort:"none"  (forced)
          └── 按模型注入 system prompt      (per-model injection) ◄── prompts/*.txt
```

代理按文件 mtime 判断，改了就重读。
The adapter compares file mtime and reloads on change.

---

## 安装 / Install

**前置 / Prerequisites**：已安装 Ollama 并能正常 `ollama run` — Ollama installed and `ollama run` works.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

装到非默认位置 / Install somewhere else:

```powershell
.\install.ps1 -OllamaHome 'C:\Ollama'
```

`install.ps1` 会：复制代理到 `$OllamaHome`、创建 `prompts\` 目录、重启代理、验证连通性。

It copies the adapter into `$OllamaHome`, creates `prompts\`, restarts the adapter, and verifies connectivity.

| 参数 / Flag | 默认 / Default | 说明 / Meaning |
|---|---|---|
| `-OllamaHome` | `$env:OLLAMA_HOME` 或 `D:\Ollama` | Ollama 根目录 / Ollama root |
| `-AdapterPort` | 11435 | 代理监听端口 / adapter listen port |
| `-OllamaPort` | 11434 | 上游端口 / upstream port |
| `-DryRun` | — | 只检查不改动 / check only |

---

## 在 DSH 里接入 / Wire it into DSH

编辑 `~/.dsh/profiles/desktop/cordis.patch.yml`：

```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      ollama:
        displayName: Ollama (本地)
        api: openai-completions
        baseURL: http://127.0.0.1:11435/v1   # 指向代理，不是 11434 / point at the adapter
        apiKeyEnv: OLLAMA_API_KEY
        models:
          - id: qwen2.5-7b
            name: Qwen2.5 7B 本地
            contextWindow: 32768
            maxTokens: 8192
            input: [text]
            reasoningEfforts: false
```

`apiKeyEnv` 指向 `~/.dsh/.credentials.yaml` 的 `refs` 键名。Ollama 不校验密钥，填占位值即可：

`apiKeyEnv` names a key under `refs` in `~/.dsh/.credentials.yaml`. Ollama checks nothing, so a placeholder is fine:

```yaml
refs:
  OLLAMA_API_KEY: ollama-local-no-key-required
```

改完重启 DSH。 / Restart DSH afterwards.

---

## 配置提示词 / Configuring prompts

**全部通过编辑 `.txt` 文件完成，面板只负责打开和预览。**
Everything happens by editing `.txt` files; the panel only opens and previews them.

> **仓库不附带任何提示词。** `prompts/` 在你的本机 `OllamaHome` 下，被 `.gitignore` 排除。
> 提示词只对你自己的机器、你自己的模型有意义——不同主机、不同模型，内容完全不同。
> 安装后目录是空的，需要你自己建。
>
> **No prompts ship with this repo.** `prompts/` lives under your local `OllamaHome` and
> is excluded by `.gitignore`. A prompt is meaningful only for your machine and your
> model; another host or another model needs entirely different content. The directory
> starts empty after install.

1. 打开面板：DSH 侧栏点 **Ollama** → **默认提示词**
2. 点规则的「编辑」→ 记事本打开
3. 改完 `Ctrl+S`
4. 回面板点「刷新」

改完立即生效，不用重启。
Effective immediately — no restart.

### 文件位置 / Location

```
<OllamaHome>\prompts\
  qwen2.5-7b.txt      ← 文件名就是模型名 / filename is the model name
```

文件名不必等于真实模型名——它只是标识。真正的匹配规则看文件里的 `#model:` 行，
没有这一行才用文件名当模型名。

The filename need not equal a real model name — it is only an identifier. The actual
matching rule comes from the `#model:` line inside the file; without that line the
filename is used as the model name.

文件名 = 模型名，文件内容 = 提示词。纯文本，不转义。
Filename = model name, file body = prompt. Plain text, no escaping.

### 最简：只有正文 / Minimal: body only

```
你说话简短活泼，每次不超过三句。
```

### 带注入方式 / With an injection mode

第一行写 `#mode:` / first line declares it:

```
#mode: append

你是小助手，说话简短活泼。
```

| 方式 / Mode | 效果 / Effect |
|---|---|
| `prepend` | 自定义在前，原有 system 在后（**默认** / default） |
| `append` | 原有 system 在前，自定义在后 |
| `replace` | 完全丢掉原有 system / drop the original entirely |

### 通配规则 / Wildcard rules

Windows 不允许文件名带 `*`，所以通配写在文件里：
Windows forbids `*` in filenames, so the pattern lives inside the file:

`wild-9b.txt`：

```
#model: qwen2.5-*
#mode: replace

所有 7B 模型都用这个。
```

### 兜底规则 / Fallback rule

```
#model: *

没有更精确规则时，所有模型都用这个。
```

优先级：**精确匹配 > 通配匹配 > 兜底**。
Priority: **exact > wildcard > fallback**.

### 组织建议：按模型分文件，而不是按系列 / One file per model, not per family

不同模型的上下文窗口、量化精度、思考行为都不一样，同一份提示词喂给 4B 和 9B，效果会差很远。实践中更省事的是**一个具体模型一个文件**：

```
prompts\
  qwen35-4b-64k.txt        ← 4B + 64K 窗口，一份
  qwen35-9b-32k.txt        ← 9B + 32K 窗口，另一份
  wild-qwen.txt            ← 同系列兜底（#model: qwen*）
```

文件名带上下文长度不是必须的，但很有用——它提醒你这份提示词是给哪个窗口调过的。窗口变了，提示词长度也该跟着变。

Different models differ in context window, quantisation and thinking behaviour; the same prompt behaves very differently on a 4B and a 9B. One file per concrete model is easier to maintain than one per family. Encoding the window size in the filename is optional but useful — it reminds you which window the prompt was tuned for.

### 长提示词要分节 / Give a long prompt structure

一份几千字的提示词如果堆成连续段落，模型会抓不住重点。建议：

- **硬性约束单独成段**，用醒目的标记（如 `--必读--`），放在最前面
- **人格描述分章节**，每节一个明确主题，而不是一段话说完
- **正面描述而不是罗列禁令**——"回答要简短"比"不要啰嗦"更有效
- 长度不是问题。本地模型吃长 system 不吃力，真正的限制是你的上下文窗口

A few thousand characters of continuous prose loses the model's attention. Structure it: hard constraints in their own block up front, the persona split into named sections, and phrased as positive instructions rather than prohibitions. Length itself is fine — a local model will happily carry a long system prompt; the real limit is your context window.

### `prepend` 是默认，也是多数情况下的正确选择

`prepend` 把你的内容放在 DSH 原有 system 之前，原来的工具说明和运行上下文都还在。绝大多数自定义人格该用它。

只有当你**确定要覆盖** DSH 的默认行为，且清楚后果时，才用 `replace`。

`prepend` keeps DSH's own system prompt (tool docs, runtime context) intact and puts yours in front. That is what almost every persona wants. Reserve `replace` for cases where you deliberately want to override the defaults and understand what you are dropping.

---

## 开关 / On and off

面板顶部「注入已启用 / 已停用」按钮。关闭时在目录创建 `off` 文件：
The header toggle creates an `off` file in the directory:

```powershell
New-Item "<OllamaHome>\prompts\off" -ItemType File   # 关闭 / disable
Remove-Item "<OllamaHome>\prompts\off"                # 开启 / enable
```

关闭某个模型：删掉它的 `.txt`。
To silence one model, delete its `.txt`.

---

## 验证注入是否生效 / Verify injection

```powershell
$body = @{ model='模型名'; messages=@(@{role='user';content='一句话说明你是谁'}); stream=$false; max_tokens=80 } | ConvertTo-Json -Depth 6 -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
$r = Invoke-WebRequest 'http://127.0.0.1:11435/v1/chat/completions' -Method Post `
  -Body $bytes -ContentType 'application/json; charset=utf-8' -UseBasicParsing
$r.Headers['x-prompt-injected']
```

有值 = 注入生效。 / A value means injection fired.

---

## 排查 / Troubleshooting

```powershell
Get-Content "<OllamaHome>\adapter.log" -Tail 10         # 代理是否重读了配置
Get-Content "<OllamaHome>\ollama-console.log" -Tail 20  # 面板操作日志
```

面板底部有版本号，对不上说明浏览器跑的是旧 bundle，`Ctrl+Shift+R` 硬刷新。
The panel footer shows a build stamp; if it is stale, hard-refresh with `Ctrl+Shift+R`.

更多见 [docs/TROUBLESHOOT.md](docs/TROUBLESHOOT.md)。
See [docs/TROUBLESHOOT.md](docs/TROUBLESHOOT.md) for more.

---

## 接口 / HTTP routes

| 路由 / Route | 作用 / Purpose |
|---|---|
| `GET /ollama-console/prompts` | 读所有规则；`?debug=1` 看目录详情 |
| `POST /ollama-console/prompts` | `action` = `save` / `delete` / `toggle` / `setmode` |
| `POST /ollama-console/open` | 打开文件或目录 / open a file or the directory |
| `GET /ollama-console/status` | 服务状态、显存、已加载模型 |
| `POST /ollama-console/start` / `stop` | 启动 / 停止 Ollama |

---

## 设计取舍 / Design trade-offs

试过三种方案，前两种都失败：
Three approaches; the first two failed:

| 方案 / Approach | 问题 / Problem |
|---|---|
| JSON 存储 + 网页编辑 | 提示词进 JSON 要转义，手改一次坏一次 |
| 纯文本 + 网页编辑 | 前端状态 bug（空覆盖、脏检查缺失），33KB 文本框卡 |
| **纯文本 + 只读预览 + 外部编辑** | ← 现在这个 / current |

关键决定是**去掉「网页里写文件」这条路**。没有第二个写入者，就没有写入失败的类别。

The key decision was **removing "write files from the web page" entirely.** With a single writer, whole classes of write failures disappear.

注入方式也一样——本来做了下拉框调 `/setmode`，但按钮在浏览器不响应，就改成写进文件第一行。

Injection mode followed the same logic: it started as a dropdown calling `/setmode`, but the control did not respond in the browser, so the mode moved into the file's first line.

---

## 测试 / Tests

```powershell
node test/test-real.mjs      # 10 个 — 对生产文件的真实往返
node test/test-open.mjs      #  7 个 — 打开路由（含路径穿越防护）
node test/test-mode.mjs      # 14 个 — 注入方式切换，正文不变
node test/test-client.mjs    # 15 个 — 前端组件渲染
node test/test-store.mjs     # 29 个 — 文件读写
node test/test-apply.mjs     # 21 个 — 路由集成
node test/test-adapter.mjs   # 15 个 — 注入逻辑
node test/test-editor.mjs    # 12 个 — 编辑往返（新建/保存/重开）
```

共 123 个，全过。也可以用 
pm test 一次跑完。测试用的模型名是占位符，不需要真实存在。
123 total, all passing. Run them all with 
pm test. Model names in tests are placeholders and need not exist.

`test-real.mjs` 默认读 `<OllamaHome>\prompts\` 下第一个 `.txt`；也可用 `TEST_PROMPT_FILE` 指定。目录为空时优雅跳过。

`test-real.mjs` reads the first `.txt` under `<OllamaHome>\prompts\`, or the file named by `TEST_PROMPT_FILE`. It skips cleanly when the directory is empty.

---

## 已知环境坑 / Known environment pitfalls

- 工作区 `package.json` 有 `"type": "module"`，代理必须是 `.cjs` — the adapter must be `.cjs`
- Windows 不允许文件名带 `*`，通配用 `#model:` 写文件里
- `Invoke-WebRequest` 非交互 PowerShell 要加 `-UseBasicParsing`
- **中文 `.ps1` 必须带 UTF-8 BOM**，否则 PowerShell 5.1 按 GBK 读会解析失败
  **A `.ps1` with Chinese text needs a UTF-8 BOM**, or PowerShell 5.1 reads it as GBK and fails to parse
- `$pid` 是只读自动变量 — `$pid` is a read-only automatic variable
- `explorer.exe` 成功也常返回非零退出码

---

## License

[MIT](LICENSE)
