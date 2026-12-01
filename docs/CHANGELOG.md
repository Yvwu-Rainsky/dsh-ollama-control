# 变更日志

## 1.2.0 — 2026-12-01

### ⚠️ 破坏性变更：移除 `append` / `replace` 注入模式

**如果你的提示词文件第一行写过 `#mode: append` 或 `#mode: replace`，升级后它会失效**——那一行不再被解析，会被当作正文的一部分注入。

**处理办法**：删掉那一行。现在注入位置固定为 `prepend`（我们的提示词在前，DSH 原有 system 在后）。

为什么删：两种模式实测下来没有可观察的差异，却带来了额外成本——每个提示词文件要写 `#mode` 头、每条规则带 `mode` 字段、一个 `setmode` 接口、面板里一套切换控件。全部移除。

现在只有一条路径：

```js
out[sysIndex] = { content: `${prompt}\n\n${originalText}` }
```

`#model:` 通配头不受影响，仍然有效。

### 新增安全章节

README 加了「安全边界」，明确说明默认只监听 `127.0.0.1`，以及为什么把绑定改成 `0.0.0.0` 是个陷阱：Ollama 无鉴权，代理也无鉴权，对外可达等于把 GPU 和文件读取能力交给同网段任何人。给出反代 + token + HTTPS 的正确做法。

还点明了本项目特有的风险：代理会注入 system prompt，暴露端口会连带泄露提示词内容。

### 测试

- 删除 `test/test-mode.mjs`（它只测那两种已移除的模式）
- 重写 `test/test-real.mjs`，从「测 mode 切换往返」改为「测 prepend 注入的真实往返」，覆盖读手写文件、保存覆盖、通配 `#model` 头、多行正文保留、删除
- 其余文件里引用 `mode` 的断言一并修正

123 → 106 个用例，全部通过。

---

## 1.1.2 — 2026-12-01

### 目录整理

根目录从 21 个文件降到 9 个。测试移到 `test/`，长文档移到 `docs/`，`README.md` 和 `LICENSE` 留在根目录。

测试原先用 `path.resolve('index.js')` 依赖工作目录，移动后失效；改成从 `import.meta.dirname` 解析，任何目录下调用都能找到。

### `npm test`

`node --test` 不认识这些文件里的自定义 `test()` 实现，直接报 `test failed`。改为 `test/run-all.mjs` 逐个 spawn 并汇总，123 个用例。

### 文档补齐

- README 明确说明**仓库不附带提示词**：`prompts/` 在本机 `OllamaHome` 下，被 `.gitignore` 排除，不同主机不同模型内容完全不同
- `docs/TROUBLESHOOT.md` 重写：原来还在讲已废弃的 `prompts.json`，路径写死 `D:\Ollama`，日志格式也和当前实现对不上

### 修复插件无法激活

`webServer.register` 只按 `(kind, path)` 判重，忽略 `method`。为 `/ollama-console/prompts` 分别注册 GET 和 POST 会抛 `duplicate exact route`，整个插件 fail。合并成一个 handler 内部按 `request.method` 分发。

同时给 `status` / `start` / `stop` / `open` 补了 method 守卫——它们原先对任何 verb 都执行，包括 GET。

---
## 1.1.1 — 2026-12-01

### 修复：`-AdapterPort` / `-OllamaPort` 参数无效

**现象**

在 11435 端口已被占用的机器上安装，或者用 `-AdapterPort` 指定其他端口：

```
✗ 11436 未监听
EADDRINUSE: port 11435
```

**根因**

`install.ps1` 接受这两个参数，但只用于脚本自己的端口检测，从未传给代理进程。

代理读的是环境变量：

```js
const LISTEN_PORT = Number(process.env.ADAPTER_PORT || 11435)
```

而 `install.ps1` 用 `cmd.exe /c start` 拉起代理，**子进程只继承进程环境，继承不到脚本里设的 PowerShell 变量**。于是代理永远监听硬编码的 11435。

同样的问题也影响上游端口——代理里 `UPSTREAM.port` 是个常量 `11434`。

**为什么之前没暴露**

开发机上 11435 正好空闲，默认值恰好可用。只有端口被占、或用户想换端口时才会失败。

**修复**

`install.ps1` 在启动代理前写入进程环境，启动后清理：

```powershell
$env:ADAPTER_PORT = "$AdapterPort"
$env:OLLAMA_PORT  = "$OllamaPort"
# ... 启动代理 ...
Remove-Item Env:\ADAPTER_PORT -ErrorAction SilentlyContinue
Remove-Item Env:\OLLAMA_PORT  -ErrorAction SilentlyContinue
```

`ollama-adapter.v3.cjs` 的上游端口改为读环境变量：

```js
const OLLAMA_PORT = Number(process.env.OLLAMA_PORT || 11434)
const UPSTREAM = { host: '127.0.0.1', port: OLLAMA_PORT }
```

**验证方式**

模拟全新用户，克隆到临时目录，装到**非默认路径 + 非默认端口**：

```
✓ 克隆成功（20 个文件）
✓ install.ps1 -OllamaHome <temp> -AdapterPort 11437 -OllamaPort 11434
✓ 11437 已监听
✓ 创建提示词规则后，x-prompt-injected: qwen35-4b-64k
✓ 模型回复符合注入的规则
退出码: 0
```

---

## 1.1.0 — 2026-11-30

### 提示词注入

- 代理按模型名匹配注入 system prompt，支持 `prepend` / `append` / `replace`
- 规则存为纯文本 `.txt`，文件名即模型名，改完即生效
- 支持通配（`#model: qwen2.5-*`）和兜底（`#model: *`）
- 面板只读预览 + 外部编辑器写入，去掉「网页里写文件」这条路径

### 侧边栏面板

- 服务状态、显存占用、已加载模型
- 启动 / 停止 Ollama
- 规则列表与编辑入口

### 修复 Qwen3.5 空回复

- 代理强制注入 `reasoning_effort: "none"`
- 实测 7 种关闭思考的写法，只有这一个有效

### 测试

- 111 个用例，7 个文件，全过

---

## 1.0.0 — 2026-11-29

初始版本：Ollama 启停 + 状态显示。

---

## 已知但未修复

| 问题 | 说明 |
|---|---|
| 编辑工具会丢 `.ps1` 的 UTF-8 BOM | 某些编辑器保存后 BOM 消失，PowerShell 5.1 按 GBK 读中文会解析失败。改完 `.ps1` 后建议确认 BOM 仍在。 |
| 面板显示未在他人机器上验证 | 目前只在开发机验证过面板渲染。 |
| `install.ps1` 找不到 node 时的提示 | 会回退到 PATH 里的 `node`，若没有则启动失败，报错不够明确。 |
