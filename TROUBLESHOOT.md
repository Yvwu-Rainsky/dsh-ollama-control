# 保存失败排查指南

## 现在的埋点

每次保存都会写日志到 **`D:\Ollama\ollama-console.log`**。这是判断问题的第一现场。

## 排查步骤

### 第一步：点一次保存，然后看日志

```powershell
Get-Content "D:\Ollama\ollama-console.log" -Tail 20
```

### 第二步：按结果对照

| 日志内容 | 含义 | 下一步 |
|---|---|---|
| **完全没有新行** | 请求根本没到服务端 | 前端问题：路由未注册，或浏览器缓存旧 bundle |
| `POST /prompts received: {...}` 但后面没有 `wrote` | 请求到了，但校验失败 | 看代码里的 `rejected` 行，会写明原因 |
| `POST /prompts rejected: ...` | 校验不通过 | 日志里有明确原因（模型名空、重复等） |
| `POST /prompts wrote N rule(s) ... readback reports M` | 写入成功 | 比较 N 和 M：**不等**说明读回有问题 |
| `POST /prompts write failed: ...` | 写盘失败 | 权限或文件被占用 |
| 有 `wrote` 但 mtime 没变 | 写到了别的文件 | 跑下面的自检 |

### 第三步：验证插件读的是哪个文件

在浏览器里打开（需要已登录）：

```
http://127.0.0.1:56948/ollama-console/prompts?debug=1
```

返回的 JSON 里：
- `file` —— 插件真正读写的路径
- `exists` —— 文件是否存在
- `stat.mtime` —— 文件最后修改时间（毫秒时间戳）
- `pid` —— 处理请求的进程 ID
- `doc` —— 实际读到的内容

### 第四步：确认磁盘真的没变

```powershell
# 连续跑两次，对比 mtime
Get-Item "D:\Ollama\prompts.json" | Select-Object Length,LastWriteTime
```

---

## 已知修复过的 bug

### 1. 空 model 静默丢规则（已修）

旧代码 `if (!model) return null` 会**静默丢弃**规则，接口还返回 `ok: true`。前端看到成功就刷新，规则消失。

现在返回 400：

```
每条规则都必须填模型名（不能为空或纯空格）
```

### 2. 错误信息是 undefined（已修）

旧代码 `response.json()` 在 401/404 时抛 `SyntaxError`，或返回 `{ok:false}` 但没有 `error` 字段，界面显示「保存失败」却不说为什么。

现在 `readJson` 会给出：

```
保存提示词失败 (HTTP 401): unauthorized
```

### 3. 保存后不校验回显（已修）

现在会检查服务器返回的规则列表里是否有刚存的那条：

```js
const saved = (result.rules || []).some(r => r.model === model)
if (!saved) {
  setError('保存后该规则不见了 — 服务器拒绝了这条规则，内容未生效')
}
```

### 4. 重开后总是选中第一条（已修）

旧代码 `load()` 固定 `setSelected(data.rules[0].model)`。如果你编辑的是第二条规则，重开面板永远显示第一条 —— **看起来像"没保存"，其实保存了**。

现在会保留当前选中的 model。

---

## 如果日志显示请求根本没到

说明浏览器没发出去，或发了被拦。检查：

1. **F12 → Network → 点保存**，看有没有 `prompts` 这条请求
2. 有请求但 401 → 鉴权问题，重新登录
3. 有请求但 404 → 路由没注册，插件没加载成功
4. 没请求 → 前端代码旧，需要重启 DSH

## 强制刷新前端

浏览器里 **Ctrl+Shift+R** 硬刷新，清掉 client bundle 缓存。

## 什么时候需要重启

- 改了 `index.js`（host 半边）→ 必须重启 DSH
- 改了 `client.js`（浏览器半边）→ 有可能 HMR 自动重载，不行就重启
- 只是改 `D:\Ollama\prompts.json` → 不用重启，代理按 mtime 自动重读
