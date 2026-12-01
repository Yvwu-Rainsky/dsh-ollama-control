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
| `mode X.txt -> append` | 注入方式切换成功 | — |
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
3. **注入方式对吗？** `#mode: prepend` 是在原有 system 前面加；如果 DSH 的 system 更长，你写的可能被淹没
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
