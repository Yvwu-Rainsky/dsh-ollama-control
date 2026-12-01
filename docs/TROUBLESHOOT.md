# 排查指南

## 第一现场：日志

每次读写都会记一行，路径在 `<OllamaHome>\ollama-console.log`：

```powershell
Get-Content "<OllamaHome>\ollama-console.log" -Tail 20
```

`<OllamaHome>` 默认是 `D:\Ollama`，装到别处就换成你的路径。

## 按日志对照

| 日志内容 | 含义 | 下一步 |
|---|---|---|
| **完全没有新行** | 请求没到服务端 | 前端问题：路由没注册，或浏览器跑的是旧 bundle。先 `Ctrl+Shift+R` |
| `POST /prompts action=save model=X` 后面没有 `wrote` | 请求到了，写入前失败 | 往下看是否有 `failed:` 行，那里写明原因 |
| `POST /prompts failed: ...` | 校验或写盘失败 | 原因直接在行内：模型名非法、文件被占用等 |
| `wrote X.txt` | 写入成功 | 去 `prompts\` 目录确认文件确实变了 |
| `mode X.txt -> append` | 旧的注入方式切换（已移除，新版不会再出现） | — |
| `open <path>: opened ...` | 编辑器已拉起 | — |

## 确认插件读的是哪个目录

浏览器里打开（需已登录）：

```
http://127.0.0.1:<你的端口>/ollama-console/prompts?debug=1
```

返回的 JSON：

| 字段 | 含义 |
|---|---|
| `dir` | 插件真正读写的目录 |
| `exists` | 目录是否存在 |
| `listing` | 目录里的文件与 mtime |
| `pid` | 处理请求的进程 ID |
| `doc` | 实际解析出的规则 |

`dir` 和你以为的不一样，就是路径配错了。

## 先查这两项：路径和端口

本项目的 bug 几乎全部集中在**两个可配置变量**上——默认值能跑，一改就炸。所以拿到别人的问题，先问这两句：

### 1. Ollama 装在哪个目录

```powershell
# 装在哪？
Get-Process ollama | Select-Object -ExpandProperty Path

# 插件认为在哪？
# 看插件启动时的日志，或直接查
Test-Path "<你传的OllamaHome>\ollama-adapter.js"
```

**不一致的后果**：代理被复制到一个地方，但 DSH 指向另一个地方；或者 `ensure-running.ps1` 找不到，`/start` 按钮静默失败。

**修**：重装一次，把 `-OllamaHome` 传对。

```powershell
.\install.ps1 -OllamaHome '<真实路径>'
```

同时确认 `cordis.patch.yml` 里的 `baseURL` 端口和 `-AdapterPort` 一致。

### 2. 默认端口有没有被占用

```powershell
Get-NetTCPConnection -LocalPort 11434,11435 -State Listen -ErrorAction SilentlyContinue |
  Select-Object LocalPort, OwningProcess
```

11434 被占 → Ollama 起不来；11435 被占 → 代理起不来（报 `EADDRINUSE`）。

**如果占用者是别的程序**，换端口：

```powershell
.\install.ps1 -AdapterPort 11436
# 然后 cordis.patch.yml 的 baseURL 也要改成 11436
```

**如果占用者是本项目自己的旧代理**，先停掉再重装：

```powershell
Get-NetTCPConnection -LocalPort 11435 -State Listen | ForEach-Object {
  Stop-Process -Id $_.OwningProcess -Force
}
```

### 其他环境差异

默认值只在开发机上验证过。以下几种情况需要自己确认：

| 差异 | 可能的表现 |
|---|---|
| Ollama 装在 C 盘或其他盘 | 上面的路径问题 |
| 用了 Docker 版 Ollama | 端口映射不同，`127.0.0.1:11434` 可能连不上 |
| 只装了 `ollama` 命令、没有 `ensure-running.ps1` | 面板的「启动」按钮调用它，不存在就失败 |
| 机器上没有 `nvidia-smi` | 显存那行显示 `—`，其余功能正常 |
| DSH 装在非默认位置 | `install.ps1` 找不到自带 node 时会回退到 PATH |

## 请求根本没到时

1. **F12 → Network → 点保存**，看有没有 `prompts` 这条请求
2. 有请求但 **401** → 鉴权问题，重新登录 DSH
3. 有请求但 **404** → 路由没注册，插件没加载成功（见下面的「插件激活失败」）
4. 有请求但 **405** → 方法不对。`/prompts` 同时支持 GET 和 POST；`/start`、`/stop`、`/open` 只接受 POST
5. 没请求 → 前端代码旧，`Ctrl+Shift+R` 硬刷新

## 插件激活失败

在 DSH 的插件列表里看到 `failed`，常见原因：

### `webserver: duplicate exact route "/ollama-console/xxx"`

同一个 `(kind, path)` 注册了两次。DSH 的 `webServer.register` **只按 `(kind, path)` 判重，忽略 `method`**，所以不能为同一个路径分别声明 GET 和 POST——必须合并成一个 handler，在内部按 `request.method` 分发。

### `cannot get property "webServer" without inject`

Host 端用了 `ctx.webServer` 却没声明依赖。`index.js` 必须有：

```js
export const inject = ['webServer']
```

## 提示词明明改了却没生效

按顺序查：

1. **文件名和模型名对得上吗？** 没有 `#model:` 行时，文件名就是模型名（去掉 `.txt`）
2. **有 `off` 文件吗？** `prompts\off` 存在时全局关闭注入
3. **注入位置对吗？** 提示词固定加在原有 system **之前**；如果 DSH 的 system 更长，你写的可能被淹没
4. **请求真的走代理了吗？** DSH 的 `baseURL` 必须是 `http://127.0.0.1:<AdapterPort>/v1`，不是 Ollama 的 11434
5. 发一个请求，看响应头有没有 `x-prompt-injected: <模型名>`——**有值才说明注入生效了**

## 什么时候需要重启 DSH

| 改了什么 | 要重启吗 |
|---|---|
| `index.js`（Host 半边） | ✅ 必须 |
| `client.js`（浏览器半边） | 可能 HMR 自动重载，不行就 `Ctrl+Shift+R`，再不行重启 |
| `cordis.patch.yml` | ✅ 必须 |
| `prompts/` 下的 `.txt` | ❌ 不用，代理按 mtime 自动重读 |
| `ollama-adapter.v3.cjs` | ✅ 要，而且还得跑一次 `install.ps1` 把它复制过去 |

## 已知踩过的坑

### `.ps1` 带中文但不带 BOM

PowerShell 5.1 会按 GBK 读 UTF-8 文件，中文字符串被误解析成代码，报一堆看不懂的「缺少右括号」。**含中文的 `.ps1` 必须存成 UTF-8 with BOM。**

### `cmd.exe` 拉起的进程收不到 PowerShell 变量

`install.ps1` 用 `Start-Process cmd.exe` 启动代理。`cmd.exe` 的子进程**只继承进程环境**，脚本里 `$var = 'x'` 这种 PowerShell 变量传不过去。要传配置给代理，必须用 `$env:VAR = 'x'`。

### Windows 文件名不能带 `*`

通配规则没法用文件名表达，所以写在文件内容第一行：`#model: qwen2.5-*`。
