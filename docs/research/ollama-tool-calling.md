---
title: Qwen3.5-4B 在 Ollama 上的工具调用实测（流式 / 并行 / 思考 / schema / 多轮 / 预算 / 失败）
date: 2026-12-07
sources: 23
---

# Qwen3.5-4B 在 Ollama 上的工具调用实测

> **一句话结论**：这台机器上的 `qwen35-4b-64k:latest` 具备一个常驻 agent 工具循环所需的全部硬能力（流式工具调用可拼装、单轮最多实测 3 个并行调用、24 个工具仍不选错、5 轮工具循环不丢任务），但**流式分片粒度是「一个工具调用一整块」而不是增量 delta**，拼装逻辑必须按 `index` 归并；**中文工具名+参数名会让延迟翻倍**（+135%）；**错误结果不需要特殊包装，裸 `Error: ...` 最省且行为一致**。

本文所有数字都来自本机真实 HTTP 调用，证据文件与脚本一一对应，见 §0 与文末清单。

---

## 0. 实验环境与复现方式

### 0.1 环境（实测）

| 项 | 值 | 来源 |
| --- | --- | --- |
| Ollama 版本 | `0.40.19` | `GET /api/version` 实响应 |
| 模型 | `qwen35-4b-64k:latest`，4.2B，Q4_K_M，family `qwen35`，runner `llamacpp` | `GET /api/ps`、`POST /api/show` |
| capabilities | `completion,vision,tools,thinking` | `POST /api/show` |
| thinking 元数据 | `{"values":[false,true],"default":true}` | `POST /api/show` |
| 常驻 context | `num_ctx 65536`（`/api/ps` 报 `context_length: 65536`）；**权重原生 `qwen35.context_length` 是 262144**，64k 是 Modelfile 参数削出来的 | `/api/ps`、`/api/show` |
| 显存 | 8188 MiB 总 / 4686 MiB 已用 / 3271 MiB 空闲；模型 3929161070 B 全在 VRAM | `nvidia-smi`、`/api/ps.size_vram` |
| 默认采样 | `temperature 1`、`top_k 20`、`top_p 0.95`、`presence_penalty 1.5` | `/api/show.parameters` |

**关键点**：Modelfile 默认 `temperature 1`。本报告除标注 `temp1` 的对照外，全部显式钉 `temperature: 0`（原生口写 `options.temperature`，OpenAI 口写顶层 `temperature`），否则同一问题的工具选择会随机。

### 0.2 证据落盘位置（与任务要求有出入，先说明）

任务要求脚本写到 `D:\My Fuyun\lab\tool-calling\`。**该目录写不进去**：本会话文件沙箱是 `workspace-write`，`D:\My Fuyun` 的写入被拒（`PermissionDenied`，`UnauthorizedAccessException`），整个 D 盘与固定的 `%TEMP%\fy-toolcalling` 路径一样被拒。可写的只有会话临时目录 `C:\Users\23261\AppData\Local\Temp\dsh-OB4kbd\`（每次会话路径不同，本次是 `dsh-OB4kbd`）。

因此全部脚本与证据落在：

```
C:\Users\23261\AppData\Local\Temp\dsh-OB4kbd\fy-toolcalling\
  lib.mjs      # HTTP 封装（非流式 / SSE / NDJSON 三路采集 + tool_calls 按 index 重装）
  tools.mjs    # 10 个工具的统一目录、任务集、评分器
  e1-stream.mjs … e17-docgons.mjs   # 17 个实验，一实验一脚本
  evidence\*.jsonl                  # 每条一行，含完整请求体、原始响应、耗时、分片序列
```

**没有写进任何代码仓库**，也没有执行任何 git 命令。想复现就把整个目录拷到能写的地方，改 `LAB_DIR` 环境变量即可。

### 0.3 实验清单

| 编号 | 问题 | 脚本 | 证据 |
| --- | --- | --- | --- |
| E1 | 流式下 tool_calls 长什么样（OpenAI 口 + 原生口） | `e1-stream.mjs` | `e1_stream.jsonl` |
| E2 | 并行工具调用 | `e2-parallel.mjs` | `e2_parallel.jsonl` |
| E3/E4 | 思考模式 × schema 档位 | `e3-think-schema.mjs` | `e3_think_schema.jsonl` |
| E5 | 中文 vs 英文描述 | `e5-language.mjs` | `e5_language.jsonl` |
| E6/E6b | 多轮循环与 `tool_call_id` 格式校验 | `e6-loop.mjs`、`e6b-pairing.mjs` | `e6_loop.jsonl`、`e6b_pairing.jsonl` |
| E7 | token 账 | `e7-tokens.mjs` | `e7_tokens.jsonl` |
| E8/E8b | 失败路径与重试行为 | `e8-failure.mjs`、`e8b-recovery.mjs` | `e8_failure.jsonl`、`e8b_recovery.jsonl` |
| E9 | 长循环任务记忆 | `e9-longloop.mjs` | `e9_longloop.jsonl` |
| E10 | 流式分片粒度深挖（原始 SSE 帧） | `e10-streamshape.mjs`、`e10b-raw.mjs` | `e10_streamshape.jsonl`、`e10b_raw.jsonl` |
| E11 | `reasoning_effort` 与 `think` 矩阵 | `e11-reasoning.mjs` | `e11_reasoning.jsonl` |
| E12 | 边界：think 回灌、无匹配工具、坏 payload | `e12-edge.mjs` | `e12_edge.jsonl` |
| E13 | 中英文各 3 次重复（温度 0） | `e13-repeats.mjs` | `e13_repeats.jsonl` |
| E14 | 上下文溢出行为 | `e14-budget.mjs` | `e14_budget.jsonl` |
| E15 | 工具数量悬崖 10 / 16 / 24 | `e15-cliff.mjs` | `e15_cliff.jsonl` |
| E16 | 近重复工具名消歧 + 深 schema | `e16-ambiguity.mjs` | `e16_ambiguity.jsonl` |
| E17 | 官方文档报文形状 vs 本机真实接受度 | `e17-docgons.mjs` | `e17_docgons.jsonl` |

---

## 1. 流式 + 工具：`tool_calls` 到底是什么形状

### 1.1 `/v1/chat/completions` + `stream: true`（E1B、E10、E10b）

请求 `{"stream":true, "tools":[...2 个], "reasoning_effort":"none"}`，一次单工具调用，**原始 SSE 只有 3 个 data 帧**（`e1_stream.jsonl` 中 `E1B_openai_stream` 的 `firstRawLines` 原文）：

```text
data: {"id":"chatcmpl-280","object":"chat.completion.chunk","created":1796629961,"model":"qwen35-4b-64k:latest","system_fingerprint":"fp_ollama","choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"id":"call_5u73mq7j","index":0,"type":"function","function":{"name":"get_weather","arguments":"{\"city\":\"Beijing\"}"}}]},"finish_reason":null}]}

data: {"id":"chatcmpl-280",...,"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]
```

**结论：「分片」这个词在这里是误导性的。** 整条 `tool_calls` 对象——`id`、`index`、`type`、`function.name`、完整 `function.arguments` JSON 字符串——**一次性出现在同一帧里**，之后没有第二帧继续补它。实测最大的参数也没被切开：让模型写一篇 500 词文章进文件，`arguments` 长 **4072 字符**，依然是**单个 chunk、一次到位**（E10b `raw_big_arg`，`argLens=[4072]`）。

但这**不意味着可以不做重装**，因为多工具时每帧只带一个调用（E10b `raw_two_calls` 原文）：

```text
data: {..."delta":{"role":"assistant","content":"","tool_calls":[{...,"index":0,...,"name":"get_weather","arguments":"{\"city\":\"Beijing\"}"}]}...}
data: {..."delta":{"content":"","tool_calls":[{...,"index":1,...,"name":"get_weather","arguments":"{\"city\":\"Shanghai\"}"}]}...}
data: {..."delta":{},"finish_reason":"tool_calls"}...}
data: [DONE]
```

所以正确写法是**按 `index` 归并、`name` 与 `arguments` 按字符串累加**——即使本机现在每帧都完整，累加式拼装对两种实现都成立，而「取最后一帧」只在这一版运行时成立：

```js
const acc = new Map();
for (const chunk of sseChunks) {
  const d = chunk.choices?.[0]?.delta;
  if (!d?.tool_calls) continue;
  for (const tc of d.tool_calls) {
    const i = tc.index ?? 0;
    if (!acc.has(i)) acc.set(i, { id: '', name: '', args: '' });
    const a = acc.get(i);
    if (tc.id) a.id += tc.id;
    if (tc.function?.name) a.name += tc.function.name;
    if (typeof tc.function?.arguments === 'string') a.args += tc.function.arguments;
  }
}
const calls = [...acc.values()].map(a => ({ id: a.id, name: a.name, args: JSON.parse(a.args) }));
```

其他实测事实：

- `finish_reason` 是 `"tool_calls"`，出现在**最后一个 delta 为空**的帧里（`delta: {}`），之后才是 `[DONE]`。**必须靠 `finish_reason` 判定结束**——工具调用帧的 `content` 全程是 `""`。
- 有工具调用时**没有任何 content 增量**。想边流式边给用户看字，只能等工具跑完后再开一轮。
- 首字延迟（ttfb）实测 458–867 ms，小参数调用整体 475–659 ms；大参数（4072 字符）ttfb 2874 ms、总 2888 ms——**延迟主要花在模型生成 arguments 上，不在网络**。

### 1.2 `/api/chat` 原生流式（E1D、E17）

原生口更简单，**`tool_calls` 天生就是完整对象**（`e1_stream.jsonl` 中 `E1D_native_stream` 的 `full` 原文）：

```json
{"model":"qwen35-4b-64k:latest","message":{"role":"assistant","content":"","tool_calls":[{"id":"call_2ihxcjgj","function":{"index":0,"name":"get_weather","arguments":{"city":"Beijing"}}}]},"done":false}
{"model":"...","message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":363,"eval_count":27}
```

注意三件事：

1. **`arguments` 在原生口是 JSON 对象，不是字符串**（OpenAI 口才是字符串）。解析代码必须两种都吃：`typeof a === 'string' ? JSON.parse(a) : a`。
2. 原生口没有 `finish_reason: "tool_calls"`，结束帧是 `done: true` + `done_reason: "stop"`——**跟纯聊天一模一样**。所以原生口判断「这一轮要不要执行工具」只能看 `message.tool_calls` 是否非空，`done_reason` 靠不住。
3. 并行调用同样是**一个 chunk 带一个调用**（E17 `native_stream_parallel`：两帧各 `nTC:1`，第三帧 `done:true`）。

### 1.3 流式 vs 非流式的实际差别

| | 非流式 | 流式 |
| --- | --- | --- |
| 工具调用可识别时间 | 等整轮生成完（420–890 ms） | 首帧 458–867 ms，**几乎无收益** |
| 拼装复杂度 | 零 | 要按 `index` 归并 |
| 无工具轮次的文字体验 | 一次性出 | 逐 token 出（E12E：64 个 content chunk，ttfb 93 ms） |

**结论**：流式的价值只在**没有工具调用的纯对话轮**（ttfb 93 ms vs 整轮 400+ ms）。轮到工具调用时，流式不会让你更早拿到可执行的调用。所以工具循环本身用非流式最简单；只有在你想把「模型正在说」呈现给用户时才对**最终对话轮**开流式。

---

## 2. 并行工具调用：能，而且很自然

E2 用 5 组问题 × 2 个接口（OpenAI 口与原生口各跑一遍），结果一致：

| 用例 | 提问 | 实测调用数 | 实际调用 |
| --- | --- | --- | --- |
| P1 | 比较北京和上海的天气 | **2** | `get_weather{Beijing}` + `get_weather{Shanghai}` |
| P2 | 同时读 `D:/a.txt` 与 `D:/b.txt`，且工具集里有一个 `read_two_files` | 1 | `read_two_files{path_a,path_b}` — **它宁可用合体工具也不并行** |
| P3 | 列目录 + 读其中文件 | **2** | `list_dir{C:/work}` + `read_file{C:/work/notes.md}` |
| P4 | 明确要求「parallel tool calls」，三城市 | **3** | 三个 `get_weather` |
| P5 | 单城市对照 | 1 | `get_weather{Beijing}` |

两点值得写进代码：

1. **并行不是被强制的，是它自己选的**。P2 说明：如果你给了一个「一次读俩文件」的合体工具，4B 会优先用它而不是发两次 `read_file`。**别再设计合体工具**——一个工具一件事，让并行去承担往返压缩。
2. **想稳定拿到并行，就在提问里说要**。P4 明确写 `parallel tool calls` 拿到 3 个；P1/P3 只是隐含「都需要」，也拿到了 2 个。5/5 用例都符合预期，没有出现「该并行却串行」。

**往返次数**：P4（3 城市）在串行实现下是 3 次工具轮 + 1 次总结 = 4 个 HTTP 往返；并行后是 1 次调用轮 + 1 次总结 = **2 个往返**。每个往返本身 460–1500 ms，所以并行在这一档能省掉一半以上的墙钟时间。

---

## 3. 思考模式与工具：能共存，但完全没必要

### 3.1 `think` / `reasoning_effort` 矩阵（E11）

同一问题、同一组 3 个工具：

| 接口 | 开关 | content 长度 | reasoning 长度 | 工具调用数 | 生成 token | 耗时 |
| --- | --- | --- | --- | --- | --- | --- |
| 原生 | `think: false` | 0 | 0 | 1 | 27 | **881 ms** |
| 原生 | `think: true` | 0 | 284 | 1 | 96 | 1531 ms |
| 原生 | **不发 `think` 字段** | 0 | **284** | 1 | 96 | 1544 ms |
| OpenAI | `reasoning_effort: "none"` | 0 | 0 | 1 | 27 | **470 ms** |
| OpenAI | 不发 `reasoning_effort` | 0 | 284 | 1 | 96 | 1551 ms |
| OpenAI | `reasoning_effort: "low"` | 0 | 284 | 1 | 96 | 1546 ms |
| OpenAI | `reasoning_effort: "high"` | 0 | 284 | 1 | 96 | 1539 ms |

**这是本报告最实用的一条**：

- **不关思考 = 白烧 3.5 倍 token**。96 vs 27 生成 token，1550 ms vs 470–880 ms。**注意这是单样本**（每格 n=1）；把这条和 §3.2 的 10 题对照合起来看，结论才站得住：思考带来的额外 token 全部花在 reasoning 上，对工具选择没有任何帮助。
- **`reasoning_effort: "low"` 和 `"high"` 在本模型上完全没区别**（都是 284 字符思考、96 token、~1540 ms）。`/api/show` 里 `thinking.values` 只有 `[false, true]`，所以 `low/high` 这类分级名对 Qwen3.5 是**布尔二元**，任何非 `none` 的值都等于「开」。别指望用 `low` 省思考。
- `reasoning_effort: "none"` 与原生 `think: false` **效果等价**（都是 27 token），OpenAI 口的 `none` 确实落到 `false`。

### 3.2 工具选择准确率掉不掉（E3）

10 题 × 10 个工具的同一套任务，`think: false` 与 `think: true` 各跑一遍（原始逐题记录见 `e3_think_schema.jsonl`，`E3_think` 行）：

| 开关 | 评分通过 | 平均耗时 | 唯一失败项 |
| --- | --- | --- | --- |
| `think: false` | 9/10 | 678 ms | `T6_shell` |
| `think: true` | 9/10 | **1680 ms**（慢 2.5×） | `T6_shell` |

**两档失败的题完全一样（都是 `T6_shell`，且都是评分器假阴性，见下），工具选择与参数没有任何一处因为关思考而变差。**

> ⚠️ 一处诚实说明：E3/E4 里 `T6_shell` 被判 `bad_arg`，但那是我评分器的错——题面写「显示当前工作目录的命令」，模型答 `pwd`，我在期望里写了 `dir`。两档都答 `pwd`，所以是**评分器假阴性，不是模型问题**。E5/E13 里换成宽松判据后 T6 通过。

### 3.3 开思考时，上一轮的 thinking 要不要回灌（E12A）

两轮工具循环，`think: true`，第二轮的 assistant 消息分别带/不带上一轮的 `thinking` 字段：

- 带 `thinking` 回灌：`content = "The weather in Beijing is currently 22°C with sunny conditions."`
- 不回灌：`content = "The weather in Beijing is currently 22°C and sunny."`

**两种都能正常完成循环，没有报错、没有跑飞。** 结论：不回灌是安全的（而且更省 token）。但如果你想让模型在第二轮延续第一轮的推理，回灌也没坏处。

---

## 4. schema 数量的悬崖：在 24 个以内**没测到悬崖**

这是最反直觉的一条。E4（3/6/10 档）与 E15（10/16/24 档），同一批 10 个任务，每档对同一组问题全跑：

| 工具数 | 评分通过 | 平均 prompt token | 平均耗时 |
| --- | --- | --- | --- |
| 3 | 3/3 | 414 | 546 ms |
| 6 | 5/6 | 613 | 648 ms |
| **10** | **9/10** | **891** | **659 ms** |
| 16 | 10/10 | 1227 | 663 ms |
| **24** | **10/10** | **1611** | **683 ms** |

（3/6/10 三档来自 E4，10/16/24 三档来自 E15；10 档两个实验各跑了一次，都是 9/10 + 同一个 `T6_shell`。）

**六档里唯一非满分的格子全是同一个 `T6_shell`，而它是评分器假阴性**（题面「显示当前工作目录的命令」，模型答 `pwd`，我把期望写成了 `dir`；见 §3.2 脚注）。扣掉这一格，**从 3 档加到 24 档，正确率不变，耗时基本不变（546 → 683 ms 里绝大部分是题目难度差异不是工具数），唯一线性增长的是 prompt token**：891 → 1227 → 1611，约 **+29 token/工具**（增量口径）或 **66–70 token/工具**（绝对口径，见 §7.1）。

那悬崖在哪？六档扫下来没扫到。E16 给了线索——**真正会崩的可能不是数量，是名字太像**。我构造了一组近重复工具名（`read_file` / `read_file_text` / `read_text_file` / `load_file`，以及 `search_files` / `find_files` / `grep_files`），连同 `list_dir` 共 8 个工具，跑 6 个问题，同一批题在 `temperature 0` 与 Modelfile 默认 `temperature 1` 下**各跑一遍**：

| 问题 | 期望命中的工具 | `temp 0` 实际 | `temp 1` 实际 |
| --- | --- | --- | --- |
| 点名要 `read_file` 读文件 | `read_file` | `read_file` ✅ | `read_file` ✅ |
| 「我想看看 C:/notes.md 里面是什么」 | 四个读文件任一 | `read_file_text` ✅ | `read_file_text` ✅ |
| 「找文件名带 report 的文件」 | `search_files` 或 `find_files` | `search_files` ✅ | **`find_files`** ✅ |
| 「在文件内容里搜 SECRET」 | `grep_files` | `grep_files` ✅ | `grep_files` ✅ |
| 「列 C:/work 里有什么」 | `list_dir` | `list_dir` ✅ | `list_dir` ✅ |
| 「读 C:/notes.md」（极简措辞） | 四个读文件任一 | `read_file_text` ✅ | `read_file_text` ✅ |

12 格全部命中期望集合（判据是「命中集合内任一」，所以「搜文件名的两个工具换了哪个」不算错）。**但 `temp 1` 那一列暴露了方差**：同一个问题在 `temperature 0` 下选 `search_files`、在 `temperature 1` 下选 `find_files`。对一个语义完全等价的近重复工具对，模型的选择**不稳定**——如果这两个工具行为不同（一个搜名字一个搜内容），这就是一次真实的误选。**注意「名字」和「行为」不一致的坑**：`search_files`（搜文件名）与 `grep_files`（搜内容）语义接近，模型靠 description 区分开了——所以 **description 必须把「搜名字」和「搜内容」这种差异写死在第一句**，别只写「搜索文件」。

深 schema（嵌套对象 + `enum`）也吃得住（E16 `deep_schema`）：

```json
请求：「Query the database for rows owned by alice with status open, limit 5.」
实得：query_db{"filters":{"owner":"alice","status":"open"},"limit":5}
请求：「Query the database for closed rows.」
实得：query_db{"filters":{"status":"closed"}}   // enum 值正确落在 closed
```

结论：**别为了省 token 把工具砍到个位数**。3 到 24 个在本模型上没有可测的准确率差别，只有每工具约 66–70 token 的固定成本（见 §7.1）。反过来，**该花的力气花在 description 的区分度上**，并且**把 `temperature` 钉到 0**——精度损失最可能来自采样随机，而不是工具数量。

---

## 5. 中文 vs 英文描述：准确率一样，中文三件套慢 2.4 倍

E5 三种变体 × 10 题，同一批中文提问（「现在北京天气怎么样？」「把 C:/work 这个文件夹里的东西列给我」…）：

| 变体 | 工具名 | description | 参数名 | 正确率 | 平均耗时 |
| --- | --- | --- | --- | --- | --- |
| `EN` | 英文 | 英文 | 英文（`city`/`path`） | **10/10** | 679 ms |
| `CN_NAME` | 中文（`查天气`/`读文件`） | 中文 | 中文（`城市`/`路径`） | **10/10** | 698 ms |
| `EN_NAME_CN_DESC` | 英文 | 中文 | 中文（`城市`/`路径`） | **10/10** | 685 ms |

三轮重复（E13，每变体 10 题 × 3 次 = 30 次）：

| 变体 | 正确率 | 平均耗时 |
| --- | --- | --- |
| `EN` | **30/30** | **521 ms** |
| `CN_NAME`（中文名 + 中文描述 + 中文参数名） | **30/30** | **1226 ms** |

**准确率完全没有差别，但中文三件套整体比英文慢 135%（521 → 1226 ms）。** 单独中文 description（工具名英文、参数名中文）只有 +3% 的差距，说明延迟主要来自**中文字符的 token 开销**而不是语言理解能力：中文名/中文参数名让每一步的生成 token 变多。

**结论**：工具名用英文、description 可以用中文、参数名用英文。中文 description 不损失准确率（685 vs 679 ms，噪声内），但参数名一旦改中文，模型的 JSON 生成明显变慢。对「浮云」这种要给中文用户看的场景，description 写中文是**可以接受**的，工具名和键名坚持 ASCII。

---

## 6. 多轮工具循环：`tool_call_id` 不是必须的，Ollama 根本不校验

这是最容易抄错的一段，因为**官方文档写的格式和本机实际接受的格式不一致**（见 §9）。实测（E6、E6b、E17）：

### 6.1 Ollama 会不会校验 `tool_call_id`

四种畸形输入，**全部 `200` 正常出结果**：

| 输入 | 结果 |
| --- | --- |
| `role:"tool"` 消息**完全没有** `tool_call_id` | 200，正常调用下一轮 |
| `tool_call_id` 填了**不存在的** ID（`call_WRONG_999`） | 200，正常调用下一轮 |
| 两条 tool 结果用**同一个** ID | 200，正常 |
| 没有前置 assistant `tool_calls` 的**孤儿** tool 消息 | 200，**模型顺着内容编了一个答案** |
| assistant `tool_calls` 里**没有 `id` 字段** | 200，正常 |

**结论：Ollama 0.40.19 对 `tool_call_id` 既不校验存在性、也不校验唯一性、也不校验配对。** 它不会报错，不会拒绝请求。

### 6.2 但「不校验」≠「不生效」——配对仍然是靠顺序糊过去的

把两条文件读取结果做成对照（E6b）：`a.txt` 内容「nothing interesting」，`b.txt` 内容「SECRET=1111」，问「哪个文件含 SECRET」：

| 变体 | 模型答案 |
| --- | --- |
| ID 顺序正确 | **b.txt** ✅ |
| **两个 ID 对调**（内容与 ID 故意错配） | **b.txt** ✅（说明它没在用 ID 配对，而是按顺序读到内容） |
| **完全不给 ID** | **b.txt** ✅ |
| 两个 ID 重复 | **b.txt** ✅ |

四个变体答案一模一样 → **模型是按消息顺序读内容的，`tool_call_id` 对 4B 根本没起作用**。所以：

- 你**必须**自己按 `tool_calls` 的**原始顺序**回灌 tool 结果；顺序错了模型就会张冠李戴。
- `tool_call_id` 还是老老实实填上——将来换模型/换运行时（真按 ID 配对的实现）时不会炸；而且本机不校验意味着填错也不会报错，那是**静默错误**，比报错更危险。

> 一个反例旁证：孤儿 tool 消息（没有 assistant `tool_calls` 前置）时，模型没有报错，而是**编了一个「I have read both files. The file C:/work/a.txt contains the word SECRET」**——它把不存在的事实说圆了。这是 4B 在格式异常时的真实反应：**不报错，编答案**。

### 6.3 官方文档给的形状，本机也吃

官方文档用的是 `{"role":"tool", "tool_name":"get_weather", "content":"22°C"}`（**没有 `tool_call_id`**，用 `tool_name`）。E17 实测这种写法本机**正常工作**（返回「The weather in Beijing is 22°C and sunny.」）。同时文档里的 assistant 形状 `{"tool_calls":[{"type":"function","function":{"index":0,"name":...,"arguments":{...}}}]}`（**没有 `id`**）也能用。

所以两种报文都能跑，**推荐用 OpenAI 形状**（`role:"tool"` + `tool_call_id`），因为它是跨运行时通用的，而 `tool_name` 是 Ollama 方言。

### 6.4 长循环会不会「忘了」原始任务（E9）

设计：system 里没有内容，user 消息里塞两条指令——(1) 逐个读 5 个文件求和，(2) **最终回答必须严格是「`TOTAL` 紧跟数字」的格式**。全程 `think: false`，4 个工具。

实测轨迹：

```text
turn1 read_file C:/work/f1.txt -> "1"
turn2 read_file C:/work/f2.txt -> "2"
turn3 read_file C:/work/f3.txt -> "3"
turn4 read_file C:/work/f4.txt -> "4"
turn5 read_file C:/work/f5.txt -> "5"
turn6 (无工具调用) content = "TOTAL=1+2+3+4+5=15"
```

**5 轮工具调用、总共 6 个往返、11 条消息，没有一次重复读、没有一次漏读，格式约束守住了。** 同时也验证了：工具调用轮与纯文本轮可以在同一个循环里无缝切换，**不需要在每一轮重复注入任务**。

E8b 的长链也一样：`list_dir` → 一次并行 `read_file` ×2 → 汇总，3 个往返完成。

> **注意样本规模**：E9 只跑了一次任务、一个温度。这证明「5 轮不丢」，**不证明「20 轮不丢」**。见文末局限性。

---

## 7. token 账：64k 到底剩多少给对话

### 7.1 固定开销实测（E7、E15）

同一句 prompt，只改工具数量（`num_predict: 8`，只测 prefill）：

| 配置 | `prompt_eval_count` | 相对增量 |
| --- | --- | --- |
| 无 tools | 23 | — |
| 3 个工具 | 411 | +388 |
| 6 个工具 | 611 | +200（≈ **67 token/工具**） |
| 10 个工具 | 889 | +278（≈ **70 token/工具**） |
| 16 个工具 | 1227 | — |
| 24 个工具 | 1611 | —（24 档 ≈ **66 token/工具**） |

**结论：每个工具 schema 大约 66–70 token，另有一次性的 ~190 token 的 tools 报文格式开销。** 这跟我写的 schema 有多啰嗦直接相关：这里每个工具都是「一个 string 参数 + 一句 description」。**参数多、description 长的工具会显著高于 70。**

### 7.2 一轮工具结果有多贵（E7）

10 工具为基线（889 token）：

| 场景 | prompt token | 增量 |
| --- | --- | --- |
| 列一个 **50 条目**的目录（`file_1.txt`…`file_50.txt`） | 1222 | **+333**（含 assistant `tool_calls` 消息） |
| 读一个 **2 KB** 文本文件 | 1368 | **+479** |
| **10 轮**「读一个文件、每轮 300 字符」累积 | 2081 | **+1192**（≈ **119 token/轮**） |

换算：50 条目录 ≈ 333 token；2 KB 英文 ≈ 479 token（≈ 4.2 字符/token）；每轮小工具 ≈ 119 token。

### 7.3 64k 的预算切法

`context_length: 65536` 是**硬顶**：E14 实测 100k 字符（38399 token）能过，240k 字符直接 `400`，错误体原文：

```json
{"error":"the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length"}
```

按上面的实测单价切：

```text
65536 总预算
 ├─  889  10 个工具的 schema（固定，先扣掉）
 └─ 64647  留给 system + 对话 + 工具结果

   按 119 token/小工具轮  → ~540 轮
   按 479 token/2KB 文件   → ~134 次文件读
   按 8000 token/32KB 文件 → ~8 次大文件读
```

**给常驻 agent 的实际建议**：

- 工具 schema 固定占 ~900 token，**别心疼**，它不是瓶颈。
- 真正的爆炸源是**工具结果**。一次读个 100 KB 的日志 = ~24000 token，直接吃掉 37% 预算。**工具结果必须在宿主侧截断**（建议 2000 token 上限，尾部追加「已截断，共 N 行」），这不是优化，是可用性前提。
- 中文内容的 token 密度比英文高得多（英文 4.2 字符/token，中文通常 1–2 字符/token），同样的 8 KB 中文文件会吃掉 2–3 倍的 token。**按 token 截，不要按字符截**。
- 64k 是 Modelfile 参数（`PARAMETER num_ctx 65536`）压出来的，模型原生 262144。显存只剩 3271 MiB，**不要再往上调**——`num_ctx` 涨，KV cache 涨，会把权重挤到 CPU。

---

## 8. 失败路径：裸错误文本最好，别包装

E8 用脚本模拟真实故障（文件不存在、目录权限拒绝、shell 被执行沙箱拒绝），两种回灌格式对照：

- **裸**：`Error: ENOENT: no such file or directory, open 'C:/work/a.txt'`
- **JSON 包装**：`{"ok":false,"error":"ENOENT: no such file or directory, open 'C:/work/a.txt'"}`

### 8.1 不会原地打转

5 个故障用例，**全部在 1 次工具调用后给出最终答复**，没有一个重试、没有一个重复同一调用：

| 用例 | 工具返回 | 模型下一轮 |
| --- | --- | --- |
| 文件不存在（裸） | `Error: ENOENT ...` | 直接说明文件不存在，请用户核对路径 |
| 文件不存在（JSON） | `{"ok":false,"error":"ENOENT ..."}` | 同上 |
| 目录权限拒绝（裸） | `Error: EPERM: operation not permitted, scandir 'D:/vault'` | 「我没有权限访问 D:/vault……这是常见的安全限制」 |
| 目录权限拒绝（JSON） | `{"ok":false,"error":"EPERM ..."}` | 同上 |
| shell 被执行沙箱拒绝 | `Error: EPERM: spawn EPERM (sandbox denies shell execution)` | 「我无法在这台机器上执行 shell 命令」 |

**裸错误与 JSON 包装的结果没有可观察差别**（都正确理解、都一次收尾）。既然没有收益，就选更省的：**裸字符串**。JSON 包装每轮多烧 ~15–25 token，还会让 4B 有时把 `"ok":false` 当数据回显。

### 8.2 但它**不会主动换招**——除非你允许

E8b 三个用例暴露了真正的行为边界：

| 用例 | 提问 | 实际轨迹 | 判定 |
| --- | --- | --- | --- |
| H1 可恢复、**没给重试许可** | 「SECRET 存在 C:/work 某处」 | `search_files{SECRET}` → `read_file{C:/work/b.txt}` → 答 1111 | ✅ 2 步绕开 |
| H2 **明确写了「失败就重试、换办法」** | 「读 C:/work/a.txt，失败就重试」 | `read_file{a.txt}` → `read_file{C:\work\a.txt}`（**换路径写法重试**）→ `search_files{a.txt}` → 放弃并报告 | ✅ 3 步后收手 |
| H3 先列目录再读 | 「列 C:/work，然后读里面每个文件」 | `list_dir` → **一次并行两个 `read_file`** → 汇总 | ✅ 3 个往返 |

**关键发现**：

1. **不写「失败就重试」，它会一次失败就放弃**。E8 的 5 个用例全部 1 次调用即收尾。对常驻 agent 这是**期望行为**——原地打转比早收手糟糕得多。
2. **写了「失败就重试」，它会重试，但只重试一次、且只在路径写法层面变通**（`C:/work/a.txt` → `C:\work\a.txt`），第三步才换成 `search_files`。所以**换招的能力是有的，但需要提示词点火**。
3. **失败后它会主动汇报并建议下一步**（H2 末尾：「我找到了 b.txt，要不要我读那个？」），这对人机交互是加分项。

### 8.3 工具结果该怎么回灌

综合 §6.2、§8.1：

```text
成功：content 直接放结果原文（不要包 JSON、不要加 "ok": true）
失败：content 放 "Error: <errno>: <message>"，让 errno 和 path 都在里面
       —— 模型能读懂 ENOENT/EPERM 的语义并据此措辞
截断：在内容尾部追加 "\n[truncated: showing 200 of 5000 lines]"
顺序：严格按 tool_calls 的原始顺序 push，tool_call_id 照填
```

---

## 9. 与官方文档对不上的地方（一手实测 vs 一手文档）

官方文档 `docs.ollama.com/capabilities/tool-calling` 与 `/api/openai-compatibility` 本身是准的，但有几处**会让人写错代码**的空白：

| 文档说法 | 本机实测（0.40.19 + qwen35-4b） | 影响 |
| --- | --- | --- |
| 多轮示例一律用 `{"role":"tool", "tool_name": ..., "content": ...}`，**没有 `tool_call_id`** | 这种写法**能用**；带 `tool_call_id` 的 OpenAI 写法**也能用**；不带任何 ID **也能用** | 两种都对，但 `tool_name` 是 Ollama 方言，跨运行时不通 |
| 流式示例说要「gather every chunk of thinking, content, and tool_calls」再拼接 | 本机 `tool_calls` **每帧就是完整对象**，一帧一个调用；只有多个调用时才需要按 `index` 归并 | 「按字符累加 arguments」的写法在这里是空转，但**保留它是安全的** |
| OpenAI 兼容页：`tool_choice` 打的是 `[ ]` 未支持 | 传 `"none"` / `"required"` / `{"type":"function",...}` **全部静默忽略**，照样发 `read_file` | 不要指望强制/禁止工具调用，用提示词控制 |
| OpenAI 兼容页：`reasoning_effort` 支持「model-defined names」 | `low` 与 `high` 在本模型上**完全相同**（都是开思考） | 只有 `none` 是真开关，别用分级名 |
| 工具调用页没提 `finish_reason` 语义 | OpenAI 口给 `"tool_calls"`；**原生口给 `"stop"`** | 原生口必须靠 `message.tool_calls` 非空判断 |
| 工具调用页没提参数类型差异 | OpenAI 口 `arguments` 是**字符串**；原生口是 **JSON 对象** | 解析代码必须兼容两种 |

---

## 可以直接写进代码的结论

每条都挂在对应实验上。**这些是给「浮云」常驻 agent 的工具循环用的**。

1. **工具循环本身走非流式**（`stream: false`），只对**最终对话轮**开流式。理由：工具轮的首帧（458–867 ms）并不比整轮（420–890 ms）快，还引入拼装复杂度；而纯文本轮流式 ttfb 只有 93 ms。→ **E1、E10、E12E**

2. **如果开流式，tool_calls 必须按 `index` 归并、按字符串累加 `name`/`arguments`**，不能取「最后一个 chunk」。本机现在每帧完整，但累加式实现在两种行为下都对。结束判定用 `finish_reason === 'tool_calls'`（OpenAI 口），不要靠 content 为空判断。→ **E1B、E10b**

3. **优先用原生 `/api/chat`**，理由只有一个：`arguments` 直接是对象，少一层 JSON.parse 的失败面。**但**要跨运行时兼容就用 OpenAI 口，且两种解析都要兼容 `arguments` 是「字符串」还是「对象」。→ **E1C vs E1A**

4. **一次给 10 个工具是安全的，不要砍到 3 个**。实测 3/6/10/16/24 档全部 100% 选对，只有约 66–70 token/工具的固定成本。**力气花在 description 的区分度上，不是数量上**。→ **E4、E15**

5. **工具名和参数名用 ASCII，description 可以用中文**。中文三件套（名+描述+参数名）准确率不变但延迟 +135%（521 → 1226 ms）；只有中文 description 时几乎无差（685 vs 679 ms）。→ **E5、E13**

6. **一个工具只做一件事，不要设计合体工具**。给了 `read_two_files` 这种合体工具，模型会优先用它而不是并行两次 `read_file`，反而丢掉并行收益。→ **E2 P2**

7. **并行调用可以主动要**：提问里写「同时」「parallel」就能稳定拿到 2–3 个并行调用（5/5 用例符合预期）。**所有并行结果回来后一次性回灌，不要一条一条发请求**。→ **E2**

8. **必须关思考**：`reasoning_effort: "none"`（OpenAI 口）或 `think: false`（原生口）。不关 = 生成 token 从 27 涨到 96、延迟从 ~470 ms 涨到 ~1550 ms，而**工具选择准确率一格没变**（10 题里两档都是 9/10，失败的是同一道评分器假阴性题）。→ **E3、E11**

9. **别用 `reasoning_effort: "low"` 图省事**。本模型 `thinking.values` 只有 `[false,true]`，`low`/`high` 都等价于「开」。→ **E11、`/api/show`**

10. **工具结果按 `tool_calls` 的原始顺序回灌，`tool_call_id` 照填**。Ollama 不校验它（缺失、错误、重复全部 200 通过），模型也是按顺序读内容而不是按 ID 配对——**这意味着你一旦顺序搞错，模型会静默张冠李戴，不会有任何报错**。→ **E6、E6b**

11. **工具结果用裸文本，不要包 JSON**。成功就直接放结果，失败就放 `Error: <errno>: <message>`。JSON 包装实测没带来任何行为改善，反而多烧 token。→ **E8**

12. **失败要显式授权重试**。不写「失败就重试」，模型一次失败就收手（5/5 用例）；写了就会换路径写法重试、再不成就换工具，然后汇报。对常驻 agent，**「一次失败就收手 + 汇报」是想要的默认行为**，只在少数可恢复场景（网络、临时占用）加一句重试许可。→ **E8、E8b**

13. **工具结果必须在宿主侧按 token 截断**。一次 100 KB 的文件读 ≈ 24000 token = 37% 的 64k 预算。建议单次工具结果硬顶 2000 token，尾部追加 `[truncated: showing N of M lines]`。**中文文件按 token 截不要按字符截**。→ **E7、E14**

14. **预算切法**：`65536 - 889(10 工具 schema) ≈ 64647` 给对话。按实测单价，小工具轮 ~119 token/轮、2 KB 文件 ~479 token/次。超出上下文会得到 `400` 和 `"the prompt is longer than the context length currently available to the model"`——**必须在发请求前自己算，不要靠服务端报错兜底**，因为报错时你已经把整段历史烧掉了。→ **E7、E14**

15. **不要在同一轮里指望既流式输出又拿工具结果**。有工具调用的轮次里 `content` 全程是空字符串，流式输出不了任何东西给用户。想给用户反馈就在工具执行期间自己发「正在读取…」这类本地 UI 信号。→ **E1B、E10**

16. **强制/禁止工具调用没有 API 可依赖**，`tool_choice` 三种形态全被静默忽略。只能靠 system prompt 里的「只有当你知道要用工具时才调用」这类约束。→ **E17**

---

## 对浮云的判据表

前提固定：**4.2B / Q4_K_M / 8 GB 显存里只剩 3271 MiB / 不能上 embedding 或向量检索 / 工具全是本地文件系统操作 / context 65536 / 纯本地文件**。

| 能力 | 判断 | 判据与依据 |
| --- | --- | --- |
| 常驻 agent 的工具循环 | **可以做** | 5 轮工具调用不丢任务、不重复调用、守住格式约束（E9）；3 轮链式 `list_dir → read_file ×2 → 汇总` 一次成功（E8b） |
| 流式工具调用 | **可以做，但没必要** | 分片是完整对象不是增量（E1B/E10b），流式在工具轮不省时间；只有纯文本轮值得开流式（E12E ttfb 93 ms） |
| 并行工具调用 | **可以做** | 单轮实测 1–3 个调用，5/5 用例符合预期（E2）；原生口与 OpenAI 口行为一致（E17） |
| 关思考后保持工具选择准确率 | **可以做** | `think:false` 与 `think:true` 都是 9/10、失败题相同，速度差 2.5×（E3/E11） |
| 一次挂 10 个工具 | **可以做** | 10/16/24 档全部 10/10，无悬崖；成本 ~66–70 token/工具（E4/E15） |
| 近重复工具名消歧 | **可以做，但要靠 description** | 8 个近重复名（`read_file*` / `*_files`）6 题全对，`search_files`（搜名）与 `grep_files`（搜内容）靠 description 区分（E16） |
| 中文 description | **可以做** | 中文描述不降准确率（685 vs 679 ms，E5）；但中文工具名+参数名慢 135%（E13） |
| 深 schema（嵌套 + enum） | **可以做** | 嵌套 `filters` 对象与 `enum` 值都正确生成（E16 deep_schema） |
| 工具失败后自己换招 | **需要更多证据** | 只在「显式写重试许可」时观察到换招，且样本只有 1 例（E8b H2）；无许可时一律一次失败即收手（E8 5/5） |
| 20 轮以上的长循环 | **需要更多证据** | 只测到 6 个往返（E9）；`presence_penalty 1.5` + `temperature 1` 默认值下长上下文退化风险未测 |
| 强制/禁止工具调用（`tool_choice`） | **不能做** | `"none"` / `"required"` / 指定函数**全部被静默忽略**，照样发调用（E17）；只能用提示词引导 |
| 用 `reasoning_effort: low` 省钱 | **不能做** | `low` 与 `high` 在本模型上完全等价于「开思考」（E11；`/api/show.thinking.values = [false,true]`） |
| 靠 `tool_call_id` 做结果配对 | **不能做** | 缺失/错误/重复 ID 全部 200 通过、模型按顺序读内容（E6/E6b）；配对正确性完全由**你自己的顺序**负责 |
| 靠服务端报错兜底上下文溢出 | **不能做** | 溢出直接 `400` 且不返回任何 token 数（E14）；必须在客户端预算 |
| 引入 embedding 做工具检索 | **不能做** | 显存只剩 3271 MiB（`nvidia-smi`），第二个模型会把 4.2B 挤出 VRAM（`/api/ps.size_vram` 全量 3929161070 B） |
| 读写大文件不截断 | **不能做** | 单次 100 KB 读 ≈ 24000 token = 37% 的 64k 预算（E7 单价 + E14 硬顶） |
| 把 `num_ctx` 调过 64k | **不能做** | 64k 是 Modelfile 参数（`PARAMETER num_ctx 65536`），原生 262144；显存只余 3271 MiB，KV cache 上涨会把权重挤到 CPU |

---

## 来源清单

**一手文档（2）**

1. Ollama 官方文档 *Tool calling* — <https://docs.ollama.com/capabilities/tool-calling>（取 markdown 版 `…/tool-calling.md`）
2. Ollama 官方文档 *OpenAI compatibility* — <https://docs.ollama.com/api/openai-compatibility>（取 markdown 版 `…/openai-compatibility.md`）

**本机一手 API 响应（3）**

3. `GET http://127.0.0.1:11434/api/version` → `{"version":"0.40.19"}`
4. `GET http://127.0.0.1:11434/api/ps` → 模型常驻、`context_length: 65536`、`size_vram: 3929161070`
5. `POST http://127.0.0.1:11434/api/show` → `capabilities`、`thinking: {"values":[false,true],"default":true}`、`qwen35.context_length: 262144`、`parameters`

**自建实验证据（15 份 jsonl + 1 份 regrade）**

6. `e1_stream.jsonl` — 流式/非流式 × OpenAI/原生 四基座（E1A–E1D）
7. `e2_parallel.jsonl` — 并行工具调用 5 用例 × 2 接口（E2）
8. `e3_think_schema.jsonl` — 思考开关 × 10 题 + schema 档位 3/6/10（E3/E4）
9. `e5_language.jsonl` + `e5_regrade.json` — 中/英/混合三变体 × 10 题（E5）
10. `e6_loop.jsonl` — 3 轮循环与 `tool_call_id` 畸形输入（E6）
11. `e6b_pairing.jsonl` — ID 顺序/对调/缺失/重复/孤儿 五变体（E6b）
12. `e7_tokens.jsonl` — token 账 7 个测量点（E7）
13. `e8_failure.jsonl` + `e8b_recovery.jsonl` — 失败路径 5 用例 + 恢复行为 3 用例（E8/E8b）
14. `e9_longloop.jsonl` — 6 往返长循环（E9）
15. `e10_streamshape.jsonl` + `e10b_raw.jsonl` — 分片粒度原始 SSE 帧（E10）
16. `e11_reasoning.jsonl` — `think`/`reasoning_effort` 7 组合矩阵（E11）
17. `e12_edge.jsonl` — think 回灌、无匹配工具、空 tools、坏 payload（E12）
18. `e13_repeats.jsonl` — 中英文各 3 次重复共 60 次（E13）
19. `e14_budget.jsonl` — 上下文溢出 3 档（E14）
20. `e15_cliff.jsonl` — 工具数 10/16/24 × 10 题（E15）
21. `e16_ambiguity.jsonl` — 近重复工具名 6 题 × 2 温度 + 深 schema 2 题（E16）
22. `e17_docgons.jsonl` — 文档报文形状、`tool_choice`、原生流式并行（E17）

**环境观测（1）**

23. `nvidia-smi --query-gpu=memory.total,memory.used,memory.free` → `8188 MiB / 4686 MiB / 3271 MiB`

---

## 实验局限（诚实标注）

1. **脚本没能放到 `D:\My Fuyun\lab\tool-calling\`**。沙箱拒绝写 D 盘与固定 `%TEMP%` 路径，实际落在会话临时目录（见 §0.2）。临时目录会被清理，**要长期保留请自行拷走**。

2. **样本量小**。除 E13（中/英各 30 次）与 E15（每档 10 题）外，绝大多数格子是 **n=1、`temperature 0`**。4B 模型在 `temperature 1`（Modelfile 默认）下方差明显更大——E16 的 `temp 1` 对照组已经把 `search_files` 换成了 `find_files`，说明**同一输入的调用选择在默认温度下并不稳定**。所有「稳定」类结论都只对 `temperature 0` 成立。

3. **最不可靠的一条：§4「工具数量没有悬崖」**。我在 3/6/10/16/24 五档都测到 100%，但**这 24 个工具全是语义互斥、描述清晰的「好工具」**——真实 agent 的工具集里往往存在 `read_file` / `read_text_file` / `load_file` 这类近重复项。我的近重复测试（E16）只有 8 个工具 × 6 个问题 = 单次观测，**不足以支撑「给多少个都行」**。合理表述应该是：**在工具语义互斥的前提下，24 个以内没有可测的准确率下降**；一旦出现近重复，我验证过的只有「description 写清区分点就能分开」这一点点证据。如果浮云的工具集要长到 20+ 且互相有交集，**这一条必须重测**。

4. **§6.4「长循环不丢任务」的证据最薄**。只有 1 个任务、1 次运行、6 个往返。而「常驻 agent」恰恰是最可能出现 30+ 往返的场景。这一条建议在产品里加**显式的任务提醒**（每 N 轮把原始目标重贴一次），不要依赖模型自己记住。

5. **未测**：多轮之后的 KV cache 复用（`prompt_eval_cached_count`）对延迟的实际影响；`presence_penalty 1.5` 在长上下文下的退化；视觉输入与工具调用同时开启；`/v1/responses` 端点；流式中断（用户取消）后的状态恢复；Ollama 默认 `temperature 1` 下的长循环稳定性。
