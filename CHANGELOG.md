# 变更日志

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
