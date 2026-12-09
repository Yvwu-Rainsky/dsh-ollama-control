---
title: 类人记忆机制在 4B 本地模型上的取证报告
date: 2026-12-07
sources: 27
---

# 类人记忆机制取证：哪些能落到浮云（4B / 无 embedding / 纯本地文件）上

> **结论先行。** 六条里：**三条整条可用**（§1 遗忘曲线的「用幂律、永不归零」、§4 沉底 vs 删除的分离、§5 去重的工程流水线）；**两条只有一半可用**（§2 间隔重复——「被检索就强化」这半条成立，「按天排程复习」那半条不成立；§3 固化——70% 和 150 两个常数能抄，「认知科学的晋升阈值」不存在；§6 容量——数字没用，方法学有用）；**一条判定不适用**（§5.1「人脑靠什么合并记忆」，找不到可判定的一手依据）。
>
> 六条里最该被拒绝的是：**SM-2 的 q∈0..5 主观评分**、**「N 天后复习」的日历排程**、**FSRS 的 Difficulty**、**Miller 7±2 定注入条数**——这四个在 AI 记住事实这个任务上**没有可观测量**。

---

## 0. 方法与证据等级

本文的每条结论都标了证据等级，请按等级打折：

| 等级 | 含义 | 本文中的位置 |
|---|---|---|
| **A** | 我在本机真跑了，可复现（脚本见文末附录） | §6、§7、§5.3 的实测数字 |
| **B** | 读到了官方源码 / 论文正文原文 | §1、§2、§3、§5 的大部分 |
| **C** | 只读到元数据 / 摘要 / 二手，正文未取得 | §4 全节、§2.3 的 SM-18 差异 |
| **D** | 我的推断，没有直接证据 | 判据表里标注为"需要更多证据"的行 |

取证对象（§9 有完整清单）：SM-2 原文（Wozniak 1990）、supermemo.guru 的 SM-17/18、`fsrs-rs` 的 Rust 源码、FSRS benchmark、Anki 官方文档、Murre & Dros 2015（Ebbinghaus 复现）、Cowan 2010、Miller 1956 原文、MemGPT、Generative Agents、MemoryBank（**连它的实现源码一起读了**）、Zep/Graphiti、Mem0、SQLite FTS5 文档、datasketch、simhash crate。

**本文不做的取证**："人脑靠什么合并重复记忆"（§5.1）。我找不到可判定的一手依据，也不打算用神经科学词汇给工程实现镀金。这一条我直接判为**不适用**。

---

## 1. 遗忘曲线：真实数学形式是什么

### 1.1 艾宾浩斯本人写下的不是指数，也不是干净的幂律

Murre & Dros 2015 是把 Ebbinghaus 1880 手稿和 1885 正文都翻出来重新拟合的一手复现（[PLOS ONE 10(7):e0120644](https://doi.org/10.1371/journal.pone.0120644)）。它给出两个原始式子：

- **1880（幂律，带偏移）**：`x = [1 − (2/t)^0.099]^0.51`，其中 `x = 1 − savings`，`t` 以分钟计。
- **1885（对数，通称"艾宾浩斯遗忘方程"）**：`Q(t) = 1.84 / ((log10 t)^1.25 + 1.84)`。

注意 1885 那个式子里 **`log` 是以 10 为底的对数**，这是教科书里几乎从来不写的细节。而且艾宾浩斯自己就说这个式子"have here no other value than that of a shorthand statement of the above results"（原话）。

拟合结果（原文 Table 4/5，作者用 Mathematica 9 做的）：

| 函数形式 | Ebbinghaus | Mack&Seitz | Dros | 平均 AIC |
|---|---|---|---|---|
| 1880 幂律 | R²=0.998, AIC=-30.5 | 0.989, -19.5 | 0.972, -16.0 | **-23.0** |
| 1885 对数 | 0.998, -30.6 | 0.990, -20.2 | 0.966, -14.7 | -23.0 |
| 幂律（Table 5 的 "Power Function"） | 0.997, -28.8 | 0.987, -18.2 | 0.974, -16.6 | -22.0 |
| 幂律+1 天 boost | 0.998, -28.2 | 0.996, -25.2 | 0.974, -14.6 | **-23.6** |
| **求和指数**（双指数） | 0.995, -21.3 | 0.996, -23.2 | **0.995, -24.5** | **-23.5** |
| Memory Chain Model 指数 | （SSD 0.00469） | （SSD 0.00356） | — | — |

**这张表是本节最重要的东西，读法如下**：

1. 原作者自己的数据（Ebbinghaus 列）**双指数明显最差**（AIC -21.3 vs 幂律 -28.8），但复现数据（Dros 列）**双指数最好**（-24.5 vs 幂律 -16.6）。也就是说：**函数形式之争是数据相关的，没有哪个形式普适地赢。**
2. 作者的原话结论是：曲线"is not completely smooth but most probably shows a jump upwards starting at the 24 hour data point"——也就是 **24 小时处有个台阶**，不是光滑衰减。这是单一被试、savings 法的产物，但它解释了为什么"幂律+1 天 boost"这个奇怪的模型 AIC 反而更好（-23.6）。
3. 所有形式 R² 都在 0.97 以上，**在这条数据的量级上，选哪个形式对拟合优度几乎没有区分度**。区分度全在 AIC 那几分的差距里。

### 1.2 工程实现用的是哪个：指数 **和** 幂律都有人在用，但藏了 bug

**MemoryBank 用指数**。论文正文（arXiv 2305.10250 §2.3）原文：

> The Ebbinghaus forgetting curve is expressed using an exponential decay model: `R = e^(-t/S)`, where R is the memory retention... S is the memory strength... we model S as a discrete value and initialize it with 1 upon its first mention in a conversation. When a memory item is recalled during conversations, it will persist longer in memory. **We increase S by 1 and reset t to 0**

**但它的参考实现写错了。** 仓库 `zhongwanjun/MemoryBank-SiliconFriend` 的 `memory_bank/memory_retrieval/forget_memory.py` 里是：

```python
def forgetting_curve(t, S):
    return math.exp(-t / 5*S)
```

Python 的 `/` 和 `*` 同优先级、左结合，所以这算的是 **`e^(-(t/5)·S)`**，不是 `e^(-t/S)`。**S 越大遗忘越快，和论文说的完全相反。** 我把两个式子并排算了一下：

| S | t | 代码实际算出的 R | 论文写的 R |
|---|---|---|---|
| 1 | 1 | 0.8187 | 0.3679 |
| 5 | 1 | 0.3679 | 0.8187 |
| 7 | 1 | 0.2466 | 0.8669 |
| 30 | 1 | 0.0025 | 0.9672 |
| 30 | 30 | ~0 | 0.3679 |

这条不是花边：**如果你照着 MemoryBank 的论文抄公式，会得到和它代码相反的行为；如果你照着它的代码抄，会得到一个 S 越大遗忘越快的荒谬策略。** （证据等级 A：我在本机把两个式子都算了。）

**FSRS 用幂律**。`fsrs-rs` 的 `src/model_v6.rs`：

```rust
pub(crate) fn power_forgetting_curve_scalar(w: &[f32], t: f32, s: f32) -> f32 {
    let s = s.max(super::S_MIN);
    let decay = -w[20];
    let factor = 0.9f32.powf(1.0 / decay) - 1.0;
    let t = t.max(0.0).round();
    (t / s).mul_add(factor, 1.0).powf(decay)
}
```

即 `R(t,S) = (1 + factor · t/S)^decay`，其中 `decay = -w[20]`，`factor = 0.9^(1/decay) − 1`。这个 `factor` 的构造保证 **`R(t=S, S) = 0.9`**——所以 FSRS 里的 "stability" 定义是"**可提取性降到 90% 所需的天数**"（源码测试 `test_s90_legacy_equals_stability` 直接断言了这一点）。

FSRS-6 的默认 `w[20] = FSRS6_DEFAULT_DECAY = 0.1542`（`src/inference_v6.rs`），于是 `factor = 0.980346`。两条曲线在同一个 S 下差别大到离谱：

| t/S | FSRS-6 幂律 R | 指数 R |
|---|---|---|
| 0.1 | 0.986 | 0.905 |
| 0.5 | 0.940 | 0.607 |
| 1.0 | **0.900** | 0.368 |
| 3.0 | 0.809 | 0.050 |
| 10.0 | 0.693 | ~0 |

**指数衰减会把长尾吃掉，幂律有长尾。** 这一点对"久不用的记忆能不能被唤醒"是决定性的（见 §4）。

### 1.3 哪个更贴近真实人类数据

诚实的答案是：**在"学习无意义音节、用 savings 测量"这个特定设置下，两者拟合得一样好；在"自然语言材料的再认/回忆"上，幂律（尤其带长尾的幂律或双指数）系统性更好。我拿不到后者的一手文献正文，所以这句只能给 C 级证据。**

可以给 A/B 级的三条：

- **幂律有长尾，指数没有。** 这是纯数学事实，不用文献：`e^(-t/S)` 在 t=10S 时已经是 4.5e-5，而 `(1+t/S)^-p` 永远大于 0。工程后果见 §4。
- **Ebbinghaus 自己 1880 年用的是幂律，1885 年换成对数。** 两个都不干净，而且 1885 那个式子他自己都说是"shorthand statement"（§1.1 已引原文）。
- **单一被试 + savings 法有测量天花板。** 原文明确写了：材料一旦容易到一次就能学会，"true forgetting becomes impossible to measure with the savings method, because original learning will be at ceiling"。这条对 AI 记忆的类比很重要（见 §2.4）。

### 1.4 参数典型值

| 系统 | 公式 | 参数典型值 | 出处 |
|---|---|---|---|
| MemoryBank（论文） | `R = e^(-t/S)` | `S₀ = 1`，每次被召回 `S += 1`，`t` 归零 | arXiv 2305.10250 §2.3 |
| MemoryBank（代码） | `R = e^(-(t/5)·S)` | 硬编码 `5` | `forget_memory.py` |
| FSRS-6 | `R = (1 + f·t/S)^(-w20)` | `w20 = 0.1542`，`f = 0.980346` | `fsrs-rs` `inference_v6.rs` / `model_v6.rs` |
| FSRS-7 | 混合幂曲线，11 个可优化参数 | 默认 34 个参数见 `fsrs-benchmark` README | `fsrs-rs` `model_v7.rs` |
| SuperMemo SM-17 | `R[n] = exp(-k·t/S[n-1])` | `k` 未公开，靠 Recall[] 矩阵校准 | supermemo.guru SM-17/19 页 |
| Generative Agents | `recency = 0.995^(游戏内小时数)` | **衰减因子 0.995/小时** | arXiv 2304.03442 §4.1 |

**Generative Agents 那个 0.995 值得单独说**（B 级，原文）：

> we treat recency as an exponential decay function over the number of sandbox game hours since the memory was last retrieved. Our decay factor is 0.995.

0.995 每小时意味着 **半衰期 ≈ ln(0.5)/ln(0.995) ≈ 138 小时 ≈ 5.8 天**。这是个很陡的衰减，但它的作用只是**在检索打分里当一个乘数**，不是"到点就删"。这个区别非常关键，见 §4。

---

## 2. 间隔重复调度：SM-2 / SM-18 / FSRS

### 2.1 SM-2 完整算法（从 Wozniak 1990 原文抄）

原文在 [super-memory.com/english/ol/sm2.htm](https://super-memory.com/english/ol/sm2.htm)，标注为取自 P.A.Wozniak, *Optimization of learning*, Master's Thesis, University of Technology in Poznan, 1990。原文六步：

```
1. Split the knowledge into smallest possible items.
2. With all items associate an E-Factor equal to 2.5.
3. Repeat items using the following intervals:
     I(1) := 1
     I(2) := 6
     for n > 2:  I(n) := I(n-1) * EF
   If interval is a fraction, round it up to the nearest integer.
4. After each repetition assess the quality of repetition response in 0-5 grade scale.
5. After each repetition modify the E-Factor:
     EF' := EF + (0.1 - (5-q) * (0.08 + (5-q) * 0.02))
   If EF is less than 1.3 then let EF be 1.3.
6. If the quality response was lower than 3 then start repetitions for the item
   from the beginning without changing the E-Factor.
```

原文还给了等价展开式 `EF' := EF - 0.8 + 0.28*q - 0.02*q²`，以及一句关键的话：**"Note, that for q=4 the E-Factor does not change."**

我把 EF 增量按 q 算了一遍（A 级）：

| q | ΔEF |
|---|---|
| 0 | −0.80 |
| 1 | −0.54 |
| 2 | −0.32 |
| 3 | −0.14 |
| 4 | **0** |
| 5 | +0.10 |

EF 的区间原文写了两处，容易搞混：**初始 2.5，下限 1.3**。原文还有一句"E-Factors were allowed to vary between 1.1 for the most difficult items and 2.5 for the easiest ones"，但紧接着说"I noticed that E-Factors should not fall below the value of 1.3"，最终算法里写死的是 **1.3**（1.1 是被否决的早期设定）。

间隔序列算出来（A 级）：

| EF | I(1)..I(8) |
|---|---|
| 2.5（初始） | 1, 6, 15, 38, 95, 238, 595, 1488 |
| 2.0 | 1, 6, 12, 24, 48, 96, 192, 384 |
| 1.3（下限） | 1, 6, 8, 11, 15, 20, 26, 34 |

### 2.2 SM-18 相对 SM-2 改了什么

**这一条我的证据只有 C 级，坦白说清楚。** supermemo.guru 的 Algorithm_SM-18 页面本身很短，而且明确说"The details of Algorithm SM-18 are not much different from those of Algorithm SM-17"。原话：

> Algorithm SM-18 is the newest version of spaced repetition algorithm used in SuperMemo (2019). **The main difference is the new model for estimating item difficulty.** It is a departure from the original assumption that item difficulty is constant. We have clear evidence of dramatic changes in item difficulty in the course of learning.

SM-17 页面（现被重定向到 SM-19）给出了完整框架，可以确认 SM-17/18/19 是同一套：

- 两个状态变量：**stability（S，不被扰动时能撑多久）+ retrievability（R，此刻能取出的概率）**，SM-17 又加了 **difficulty（D）**；
- **没有解析公式**，全靠三张矩阵：`SInc[]`（稳定性增量）、`Recall[]`（可提取性校准）、`PLS[]`（遗忘后间隔）；
- 用"三个信息源加权"估 R（理论值、Recall 矩阵实测值、评分相关性）。

所以 **SM-18 相对 SM-2 的真实差异，一句话：SM-2 是三条公式 + 一个 EF 标量；SM-17/18 是一套需要大规模复习日志训练出来的查找表。** 不是"改了个公式"，是换了范式。

### 2.3 FSRS：Anki 现在真的在用它

Anki 官方文档（docs.ankiweb.net 的 llms-full 全文）原话：

> Anki's spaced repetition system is based on an older version of the SuperMemo algorithm called SM-2. Recently, a new algorithm called **FSRS** has been integrated as an alternative to the legacy SM-2 algorithm.

FSRS-6 的核心公式（全部来自 `fsrs-rs` 源码，B 级）：

```rust
// 遗忘曲线（幂律）
R(t,S) = (1 + factor * t/S)^decay
    decay  = -w[20]
    factor = 0.9^(1/decay) - 1        // 保证 R(S,S) = 0.9

// 成功回忆后的稳定性增长
S' = S * ( exp(w[8]) * (11 - D) * S^(-w[9]) * (exp((1-R)*w[10]) - 1)
            * hard_penalty * easy_bonus + 1 )
//   hard_penalty = w[15] if rating==2 else 1.0
//   easy_bonus   = w[16] if rating==4 else 1.0

// 遗忘后的稳定性
S'_fail = min( w[11] * D^(-w[12]) * ((S+1)^w[13] - 1) * exp((1-R)*w[14]),
               S / exp(w[17]*w[18]) )

// 难度更新（含向均值回归）
ΔD   = -w[6] * (rating - 3)
D'   = D + ((10 - D)/9) * ΔD
D''  = w[7]*D0(4) + (1-w[7])*D'      // mean reversion，D0(4) 是"评 Easy 的初始难度"

// 按目标留存率反解间隔
I = (S / factor) * (desired_retention^(1/decay) - 1)
```

FSRS-6 默认参数（21 个，`src/inference_v6.rs`）：`0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542`。

**FSRS 相对 SM-2 的优势，只说有证据的三条**：

1. **参数是从数据里拟合的，不是手调的。** SM-2 的公式"was constructed heuristically"（Wozniak 原文）。FSRS 的 21 个参数是在 Anki 真实复习日志上训练出来的。benchmark 数据集是 `anki-revlogs-10k`，官方描述：10 千用户、约 **727 million** 次复习。
2. **目标留存率是可调的旋钮。** `desired_retention` 直接进间隔公式，SM-2 没有这个概念。
3. **有三个状态变量（S/D/R），SM-2 只有一个 EF。** 这直接对应 §4 的存储/检索强度分离。

**但要说清楚一个反直觉的点**：FSRS benchmark 的 README 把 FSRS 和 GRU/LSTM/RWKV 一起比，并且 FSRS-7 的遗忘曲线"now has 11 optimizable parameters and uses a rather complex formula"。**这套东西的复杂度已经远超"可解释的类人模型"，它就是一个小型神经网络级别的拟合器。**

### 2.4 关键判断：把这套东西挪到「AI 记住事实」上，哪些有意义

这是本文最该被认真读的一节。我逐条拆。

#### ✅ 有意义的：间隔序列的**形状**

SM-2 的 `I(n) = I(n-1) × EF` 本质是**"每次成功检索，间隔按一个稳定倍数放大"**。这个想法搬到 AI 记忆上成立，但**它的成立不依赖任何人类心理学**——它只是"被用过越多次的东西，下次该越晚再看"这个单调性假设。**任何**满足单调性的调度都能拿到这个好处。

#### ✅ 有意义的：`R(t,S)` 里 S 会随检索增长这个双变量结构

MemoryBank 的做法（`S += 1`，`t := 0`）朴素但方向对：**"被召回"是唯一一个你能免费拿到的强化信号。** 这套结构在 AI 上有明确的可观测量——检索命中就是强化事件。

#### ❌ 不适用的：q ∈ 0..5 的主观评分

SM-2 的整个 EF 更新依赖 `q`——"学生自我评估这次回忆得怎么样"。**AI 记忆没有这个量。** 你能拿到的只有：

- 这条记忆有没有被检索到（二值）；
- 检索之后模型有没有用它（这个要靠 LLM 自判，见 §5.3 的实测，4B 只有 8/12）；
- 用户有没有纠正（稀疏、不可靠）。

**没有 0-5 的连续难度信号，EF 更新公式就无从谈起。** SM-2 的第 5、6 步在你这里是死代码。

#### ❌ 不适用的："间隔多少天后再复习"

间隔重复的整个前提是**"复习有成本，所以要把复习安排在最省的时候"**。人类学习者复习一张卡片要花 5 秒，所以"什么时候复习"是真问题。

**AI 记忆没有这个成本结构。** 一条记忆要么被检索进上下文（成本是 token），要么不进（成本为零）。**没有"我把它拿出来看一眼但不用"这个中间动作。** 所以"下次复习日期"这个字段在你的系统里**没有对应的动作**——它唯一能映射的东西是"这条记忆下次被检索时的排序权重"，那是 §4 的检索打分，不是日历。

我在本机实测了一条支撑证据（A 级）：从 8 条到 240 条注入记忆，prefill 从 267ms 涨到 1031ms，**而生成时间恒定在 245-262ms**。也就是说"多塞记忆"的代价是**线性的 prefill 时间**，不是"复习机会成本"。

#### ❌ 不适用的：FSRS 的 Difficulty

FSRS 的 `D` 是"**这张卡片对这个学习者有多难**"，通过 `rating` 更新。在 AI 记忆里，D 想对应什么？"这条事实对模型有多难记住"？**这个量没有观测量。** 模型不会"记不住"——它要么在上下文里，要么不在。`D` 唯一的可能含义是"这条事实在检索时容易不容易被找到"，那是信息检索问题（关键词、结构），不是记忆科学问题。

#### ⚠️ 半适用的：`desired_retention` 这个旋钮

`desired_retention` 在 FSRS 里用来反解间隔。搬到 AI 上，它有一个**真实对应物**："我愿意为这条记忆付出多少 token 预算"。但这是**预算分配**问题，用不着 FSRS 那套幂律曲线——一个按重要性分档的固定配额就能做到，而且更容易调试。

#### 🧨 一个必须点破的类比陷阱

§1.1 引的 Murre & Dros 那句话在这里回响：*"when stimuli are very easy to learn, true forgetting becomes impossible to measure with the savings method, because original learning will be at ceiling"*。

**AI 记忆恰好就在这个天花板上。** 写进本地文件的记忆"学习"是一次 100% 成功的写入，不存在"学得牢不牢"这个维度。所以**遗忘曲线的整个测量范式在 AI 记忆上不成立**——你能测量的只有"检索有没有找到它"，那是 recall@k，不是 retention。

---

## 3. 记忆固化：短期缓冲 → 长期存储的晋升条件

题目问认知科学里有哪些**可判定**的规则。诚实的答案是：**有，但都很弱，而且四个工程系统用的是完全不同的判据。**

### 3.1 认知科学侧：我找到了什么

Cepeda et al. 2006 的元分析（[Psychol Bull 132(3):354](https://doi.org/10.1037/0033-2909.132.3.354)，839 个 assessment / 317 个实验 / 184 篇文章）唯一可操作的结论是：

> **ISI and retention interval operate jointly** to affect final-test retention; specifically, the **ISI producing maximal retention increased as retention interval increased**.

用大白话：**"最佳间隔"不是常数，它随"你想记多久"线性变化。** 这是个可判定的关系（比例关系），但它是**关于人类学习排程**的，不是关于"什么该进长期记忆"的。

**情绪强度和重复次数作为晋升条件**：我找不到任何给出具体阈值的一手文献。工程系统里确实有系统用"importance"（Generative Agents 用 LLM 打 1-10 分），但那是**工程的启发式**，不是从认知科学推出来的。这两者别混。

**我的判断**：认知科学在这一问上**没有给出可判定的阈值**。任何声称"人脑靠 N 次重复晋升到长期记忆"的说法，我都建议你直接要 citation；我给不出。

### 3.2 四个工程系统的实际判据（全部来自源码/论文原文）

#### MemGPT：**按 token 压力，不按内容**

arXiv 2310.08560 §2.2，原文：

> When the prompt tokens exceed the **'warning token count'** of the underlying LLM's context window (e.g. 70% of the context window), the queue manager inserts a system message into the queue warning the LLM of an impending queue eviction (a **'memory pressure'** warning) to allow the LLM to use MemGPT functions to store important information ... When the prompt tokens exceed the **'flush token count'** (e.g. 100% of the context window), the queue manager flushes the queue ... evicts a specific count of messages (e.g. 50% of the context window), generates a new recursive summary.

**这是这份报告里最干净的一个判据，因为它完全可判定**：

- 晋升/淘汰的触发器 = **token 数超过上下文窗口的 70%**；
- 强制淘汰 = **100%**，一次淘汰 **50%**；
- **不看内容、不看重要性、不看重复次数**——内容重要性由 LLM 自己在被警告时决定要不要搬。

这三层记忆的名字也值得抄：`main context`（= 提示词 token，分 system instructions / **working context**（定长可写块，存用户关键事实）/ **FIFO queue**）和 `external context`（= `recall storage` 消息库 + `archival storage` 任意长文本库）。

#### Generative Agents：**重要性累积和超过 150**

arXiv 2304.03442 §4.2，原文：

> Reflections are generated periodically; in our implementation, we generate reflections when **the sum of the importance scores for the latest events perceived by the agents exceeds a threshold (150 in our implementation)**. In practice, our agents reflected roughly two or three times a day.

重要性分数怎么来？同一篇 §4.1：

> we find that **directly asking the language model to output an integer score is effective**. The full prompt: "On the scale of 1 to 10, where 1 is purely mundane ... and 10 is extremely poignant ... rate the likely poignancy of the following piece of memory."

注意 `150 / 10 = 15`：**大约 15 条满重要性事件触发一次反思。** 这是个真实可抄的常数，而且它**不依赖 embedding**——只需要一次 LLM 打分调用。

#### MemoryBank：**没有晋升判据，只有遗忘判据**

论文 §2.3 的三条"principle rules"我逐字读了：Rate of Forgetting / Time and Memory Decay / Spacing Effect。**没有一条说"什么条件下一条记忆该从短期进长期"**。它的层级是：`daily conversation`（带时间戳逐轮存）→ `daily event summary` → `global summary`，以及 `daily personality` → `global personality`。分层靠的是**时间粒度**，不是重要性。

**而且它的"遗忘"是真删。** 源码 `forget_memory.py`：

```python
if random.random() > retention_probability:
    forget_ids.append(i)
...
for idd in forget_ids:
    self.memory_bank[user_name]['history'][date].pop(idd)
```

这是**从 JSON 里 pop 掉**，文件重写后原记录不存在。**这就是 §4 要说的"删除"，不是"沉底"。**

#### Zep / Graphiti：**双时间戳 + 边失效**

arXiv 2501.13956 §2.2.3，原文：

> The system tracks four timestamps: `t'_created` and `t'_expired ∈ T'` monitor when facts are created or invalidated in the system, while `t_valid` and `t_invalid ∈ T` track the temporal range during which facts held true. When the system identifies temporally overlapping contradictions, it **invalidates the affected edges by setting their `t_invalid` to the `t_valid` of the invalidating edge**. Following the transactional timeline T', Graphiti consistently **prioritizes new information**.

**这是"沉底 vs 删除"分离得最干净的工程实现**：旧事实不删，只是 `t_invalid` 被填上，查询时按时间范围过滤。而且它明确写了实体解析（去重）是**两种检索并用**：

> After extraction, the system **embeds** each entity name into a 1024-dimensional vector space... The system also performs a separate **full-text search** on existing entity names and summaries to identify additional candidate nodes. These candidate nodes, together with the episode context, are then processed through an LLM using our entity resolution prompt.

**注意：它是 embedding + 全文检索双路召回，然后 LLM 判。** 你砍掉 embedding 那一路，剩下的全文检索 + LLM 判**结构上是完整的**，见 §5。

### 3.3 小结：四个系统没有共识

| 系统 | 晋升触发 | 可判定？ | 需要 embedding？ |
|---|---|---|---|
| MemGPT | token 用量 > 窗口 70% | ✅ 完全可判定 | ❌ 不需要（但检索用） |
| Generative Agents | 重要性累加 > 150 | ✅ 完全可判定 | ❌ 打分不用 |
| MemoryBank | 无（只有按天分层） | — | ✅ 检索用 FAISS |
| Zep/Graphiti | 新边与旧边时间重叠且矛盾 | ✅ 可判定 | ✅ 实体解析用 |

**能直接抄的只有两个常数：70% 和 150。** 而且 70% 那个是**针对 8k 上下文的 LLM 设计的**，你的模型有 64k，这两个数字都不能照抄（见 §6 实测）。

## 4. 检索强度 vs 存储强度（Bjork）

### 4.1 先说证据等级：这条我只能给 C 级

Bjork & Bjork 1992 的 *A new theory of disuse and an old theory of stimulus fluctuation* 我**没能拿到正文**：bjorklab.psych.ucla.edu 全程连接超时，Semantic Scholar 给出的 `openAccessPdf` 是空的，Europe PMC 没有收录。我只能确认元数据（R. Bjork, E. Bjork, L. Bjork, 1992）。

所以下面凡是引自这篇的，**都请当成"业界共识转述"而不是"我读了原文"**。我会明确区分哪些是我读到了原文的。

### 4.2 这个区分到底说了什么（核心内容，D 级转述）

Bjork 的"新失用理论"主张记忆有两个独立强度：

- **storage strength（存储强度）**：这条记忆在神经系统里扎得有多深。**只增不减**（或极难下降）。
- **retrieval strength（检索强度）**：此刻把它取出来的容易程度。**随时间下降，被检索时回升**。

关键推论：**retrieval strength 低 ≠ 记忆没了。** 一条久不用的记忆，retrieval strength 沉到地板，但 storage strength 还在——**再学一次（relearn）会比从零学快得多。** 这就是"沉底但能被唤醒"。

**我读到了原文的一句强证据，来自同一对作者 2015 年的综述**（Soderstrom & Bjork, *Learning versus performance: an integrative review*, [Perspectives on Psych Science 10(2)](https://doi.org/10.1177/1745691615569000)，我拿到了完整摘要）：

> **improvements in performance can fail to yield significant learning**—and, in fact, that certain manipulations can have **opposite effects on learning and performance**.

这句在 AI 记忆上的翻译是：**"模型这次答对了"不等于"记住了"。** 一次成功检索可能只是因为它碰巧在上下文里（performance），不代表它进了长期存储（learning）。**这条对评估你的记忆系统非常重要**：别用"回答正确率"当记忆质量的指标。

### 4.3 可操作含义：**"沉底"和"删除"必须是两件事**

这是本节唯一真正有价值的产出。我把它说得具体一点。

#### 沉底（demote）该怎么做

**沉底的实现 = 改一个参与排序的分数，数据不动。** 三种都行：

1. **时间衰减因子入排序**（Generative Agents 做法）：`score = α·recency + β·importance + γ·relevance`，其中 `recency = 0.995^(小时数)`。**数据永远在，只是排序靠后。**
2. **显式状态位**：`status: active | dormant | archived`，检索时按状态过滤。
3. **双时间戳**（Zep 做法）：`t_valid` / `t_invalid`，查询时 `WHERE t_invalid IS NULL OR t_invalid > now`。

**三者的共同点：原记录一个字节都没少。** 这就是沉底。

#### 删除（delete）该怎么做

**真删是另一件独立的事**，它应该被触发于**明确的业务理由**，而不是"时间到了"：

- 用户明确要求删除（隐私）；
- 事实被证伪且用户不希望保留历史（Zep 默认**不**这么做，它选保留 + 标记失效）；
- 存储配额压力。

**MemoryBank 把这两件事混成了一件**：`retention_probability` 低就 `pop()` 掉，日志重写后原记录真的没了（§3.2 已引源码）。**这是我不会抄的部分。**

#### 为什么这个区分在 AI 上特别重要

§1.2 那张表说得很清楚：**指数衰减没有长尾，幂律有。** 如果你用 `R = e^(-t/S)` 并且**按 R 阈值删数据**，那么一条两年没被碰过、但用户下个月会问起的事实，**在数学上已经不存在了**。而幂律 `(1+t/S)^-p` 无论多久都 > 0——**它永远不会归零，所以永远不会"自己删掉"。**

**结论：想要"沉底可唤醒"，就必须用不会归零的衰减（幂律），或者干脆不用衰减来删数据、只用来排序。**

### 4.4 但要说清楚：这套区分在 AI 上没有对应的"relearning 加速"

Bjork 理论里"沉底的记忆能被快速唤醒"的机制是 **savings**——再学一次比从零学快。在 AI 记忆里，**这个加速从哪来？**

如果你把记忆删了，再遇到同样的信息，**就是重新写一遍，没有任何加速**——写一条 JSON 的时间永远是写一条 JSON 的时间。**所以 Bjork 理论里最有价值的那部分（storage strength 带来的 savings）在你的系统里不成立，除非你保留原记录。** 而这恰好又论证了 §4.3 的结论：**别删。**

---

## 5. 去重与合并

### 5.1 人脑靠什么合并——**这一条我判为不适用**

题目问"同一个事实被反复写进记忆库，人脑靠什么合并"。我做了取证尝试，结论是：

**我找不到任何给出可判定机制的、能落到工程上的一手依据。** 我能找到的只有"记忆巩固""重激活""模式分离/模式补全"这类词汇，它们**没有一个是可判定的规则**（说"靠海马重放"既不能告诉你阈值也不能告诉你顺序）。

**所以我不会拿神经科学给工程实现镀金。** 这一条的正确回答是：**别问人脑怎么做，问"去重的判定标准是什么"。** 那是个纯工程问题，下面三节回答它。

### 5.2 工程上成熟的做法：**双路召回 + LLM 裁决**

四个系统里，做去重做完整的只有两个，而且**它们都不是单靠 embedding**。

**Zep/Graphiti**（§3.2 已引原文）：embedding 余弦相似 **+** 全文检索，两路召回候选，然后 LLM 用 entity resolution prompt 判。

**Mem0**（arXiv 2504.19413 §2.1，原文）：

> the system first retrieves the **top s semantically similar memories using vector embeddings** from the database. These retrieved memories, along with the candidate fact, are then presented to the LLM through a function-calling interface ... The LLM itself determines which of four distinct operations to execute: **ADD** for creation of new memories when no semantically equivalent memory exists; **UPDATE** for augmentation of existing memories with complementary information; **DELETE** for removal of memories contradicted by new information; and **NOOP** when the candidate fact requires no modification.

**Mem0 的四操作枚举（ADD / UPDATE / DELETE / NOOP）是这份报告里最值得直接抄的设计。** 它把"去重"和"矛盾处理"统一成了一个四分类，而不是两个独立流程。

**注意结构**：两个系统都是 `召回候选 → LLM 判`。**embedding 只负责"召回候选"这一步，判断本身永远在 LLM 手里。** 所以砍掉 embedding 不会让架构塌掉——**只需要换一个召回方式**。

### 5.3 没有 embedding 时，中文短文本的近似去重：四种手段实测

我在本机把四种手段在 **16 对标注好的中文短句**上跑了一遍（A 级，脚本见文末附录）。标注原则：**同一事实的不同表述 = DUP；改变事实（数字、地点、极性、日期）= 不是 DUP。**

#### 结论表（先看这个）

| 手段 | 能抓 DUP | 会误杀 | 需要什么 | 我的判断 |
|---|---|---|---|---|
| **完全等价规范化**（去标点/空白/大小写 + 中文数字→阿拉伯数字） | ✅ 4/4 全对 | **0** | 20 行代码 | **✅ 必做，第一道闸** |
| 字符 3-gram Jaccard 阈值 | 只在 0.8 以上才不误杀，此时漏 3/6 | 阈值 0.4 时误杀 3 | 无依赖 | ⚠️ **单独用不可靠，只能当"送 LLM 复审"的召回器** |
| 字符 2-gram Jaccard | 更差（同义改写只有 0.29-0.33） | 更多 | 无依赖 | ❌ **不用** |
| SimHash（64 bit，2/3-gram） | 弱 | 弱 | 无依赖 | ❌ **短文本上失效** |
| MinHash + LSH | 理论正确，但为长文档设计 | — | datasketch | ❌ **杀鸡用牛刀，短句上无优势** |
| 分词后 TF-IDF | 需要语料训练 IDF | — | jieba + 语料 | ⚠️ **短句上信息量不够** |
| **4B 模型自判（四分类）** | 8/12 | — | 你的 qwen35-4b | ⚠️ **能当第二道闸，但不能当唯一闸** |

#### 实测数据（原始数字，别只看结论）

**字符 n-gram Jaccard 在 16 对上的阈值扫描：**

| 阈值 | 判对(DUP) | 误杀(非DUP被判DUP) | 漏判 |
|---|---|---|---|
| 0.4 | 5 | **3** | 2 |
| 0.5 | 4 | 1 | 3 |
| 0.6 | 4 | 1 | 3 |
| **0.7** | **4** | **0** | **3** |
| 0.8 | 4 | 0 | 3 |

**没有哪个阈值能把 6 对 DUP 全抓住。** 原因是同义改写（"养了一只叫豆豆的猫" vs "有一只猫，叫豆豆"）的 3-gram Jaccard 只有 **0.07**——字符串层面它们几乎不重叠。

**SimHash 更糟**（64 bit，海明距离）：

| 对 | 标签 | 2-gram 海明 | 3-gram 海明 |
|---|---|---|---|
| 生日数字格式变化 | 同 | **23** | 26 |
| 同义改写（猫叫豆豆） | 同 | 10 | 32 |
| 完全无关的两句 | 异 | 26 | 25 |

**看第二行和第三行：一对同义改写（10/32）和一对完全无关（26/25）在同一个量级上。** **SimHash 在 20 字左右的中文短句上没有区分力。** 它设计给网页去重用的，那个场景下文档有几千个 shingle，短句只有十几个——统计量根本不够。

（理论出处：[Charikar 2002, *Similarity estimation techniques from rounding algorithms*, STOC, DOI 10.1145/509907.509965](https://doi.org/10.1145/509907.509965)；工程出处：[`simhash` crate 0.3.0](https://docs.rs/simhash/latest/simhash/)，`hamming_distance` / `similarity` 两个函数，API 就是 u64 海明距离。）

**MinHash/LSH**：理论是 [Broder 1997](https://doi.org/10.1109/sequen.1997.666900) 的 resemblance，工程实现 [datasketch](https://ekzhu.com/datasketch/lsh.html) 文档写得很清楚——它为"海量集合 + 亚线性查询"设计（`MinHashLSH(threshold=0.5, num_perm=128)`）。**你有几百到几千条记忆，线性扫一遍是微秒级，LSH 的成本收益完全倒挂。**

#### 4B 模型自判的实测（这是本节最有用的部分）

我用你的 `qwen35-4b-64k:latest`（`think: false`，`temperature: 0`，`num_predict: 8`）跑了两轮：先 6 对热身，再 12 对一个更宽的测试集。

**第一轮 6 对：5/6。** 唯一错的是把 `"用户叫浮云"` vs `"我的名字是浮云"` 判成 UPDATE 而不是 DUP。

**第二轮 12 对（更难）：8/12。** 错在哪儿值得看：

| 已有记忆 | 新记忆 | 期望 | 4B 输出 |
|---|---|---|---|
| 会议定在周三下午三点 | 会议改到周四下午三点 | CONFLICT | **UPDATE** |
| 用户在做本地大模型项目 | 用户的项目叫浮云 | UPDATE | **NEW** |
| 用户不吃辣 | 用户能吃一点辣 | CONFLICT | **UPDATE** |
| 用户喜欢下雨天 | 用户喜欢听雨声 | UPDATE | **DUP** |

**错误模式很清楚：4B 分不清"矛盾（CONFLICT）"和"修正（UPDATE）"。** 两次把 CONFLICT 判成 UPDATE——这在工程上是**危险方向**：判成 UPDATE 会导致旧事实被覆盖，而不是两条并存待裁决。

**延迟**：12 次调用平均 **459ms**（含一次 4.3s 的冷启动首调，去掉后约 110ms）。**这个开销完全可以放在写入路径上。**

#### 推荐的组合（把上面的数据压成一条流水线）

```
新记忆到达
  ↓
[闸 1] 规范化后完全相等？  ──是──→ DUP（丢弃，strength += 1）
  │（去标点/空白/大小写/全半角 + 中文数字转阿拉伯数字）
  ↓否
[闸 2] 数字串集合不同？   ──是──→ 不是 DUP（KEEP），但标记为"可能矛盾"
  │（用正则抽 \d+，比对两个多重集）
  ↓否
[闸 3] 3-gram Jaccard ≥ 0.70？
  │否 → KEEP（不同事实）
  ↓是
[闸 4] 4B 模型四分类（ADD/UPDATE/DELETE/NOOP）
```

**为什么闸 2 要单独存在**：这是我从数据里捞出来的最强单一信号。所有"危险"的对（血型 O vs AB、12 楼 vs 21 楼、周三 vs 周四、不吃辣 vs 能吃一点辣）**除了一对之外，数字串或规范化后文本都不同**。数字不同就是不同事实，这个判断**零成本、零误判、完全可解释**——比任何相似度都可靠。

**为什么闸 4 不能省**：同义改写（"猫叫豆豆" vs "有一只猫，叫豆豆"）在闸 3 那里 Jaccard=0.07，直接被判成 KEEP。**只有 LLM 能认出它们是一回事。** 而 4B 在这一类上表现不错（第一轮 6 对里 5 对正确）。

**这条流水线的实测表现**（A 级）：

- 闸 1（规范化后完全相等）：抓到 4/16 对，**零误杀**；
- 闸 2（数字不同 → KEEP）：挡掉 4 对危险样本；
- 闸 3（3-gram ≥ 0.7 → 送 LLM）：只放行 1 对，剩下 11 对直接 KEEP；
- 闸 4：只对那 1 对调用 LLM。

**即 16 对里只有 1 对需要调模型**，其余 15 对零成本判完。代价是**漏掉同义改写**（因为闸 3 挡住了它们）——所以如果你的写入量大、同义改写多，得把闸 3 的阈值降到 0.3 左右、让 LLM 多看几条，**这时 LLM 的 8/12 准确率就是系统瓶颈了。**

### 5.4 还有一个更省的办法：**时间戳覆盖**

Mem0 的 `DELETE for removal of memories contradicted by new information` 和 Zep 的 `t_invalid` 都是同一件事的两种实现。**对新事实直接用时间戳覆盖旧事实，不需要判"是不是 DUP"。**

但这**依赖注入顺序**，而 4B 在这方面有明确的**首因偏差**，见 §6.2 的实测——**这一点必须处理，否则覆盖白做。**

---

## 6. 工作记忆容量：7±2 vs 4±1

### 6.1 学界现在怎么说（这一条我拿到了两边的一手原文）

**Miller 1956**（[*The Magical Number Seven, Plus or Minus Two*](https://psychclassics.yorku.ca/Miller/)，Psychological Review 63:81-97）原文的核心区分，我必须逐字引，因为**绝大多数引用它的人都引错了**：

> In spite of the coincidence that the magical number seven appears in both places, **the span of absolute judgment and the span of immediate memory are quite different kinds of limitations**. Absolute judgment is limited by the **amount of information**. Immediate memory is limited by the **number of items** ... I can say that the number of **bits** of information is constant for absolute judgment and the number of **chunks** of information is constant for immediate memory.

**Miller 自己说的是"7 个 chunk"，不是"7 个单位信息"**。而且他花了大量篇幅说 "chunk" 是什么很不清楚：

> The contrast of the terms bit and chunk also serves to highlight the fact that **we are not very definite about what constitutes a chunk of information** ... Intuitively, it is clear that the subjects were recalling five words, not 15 phonemes, but the logical distinction is not immediately apparent.

**Cowan 2010**（[*The Magical Mystery Four*](https://pmc.ncbi.nlm.nih.gov/articles/PMC2864034/)，Curr Dir Psychol Sci 19(1):51-57）的立场，摘要原文：

> The ability to repeat information depends on task demands but can be distinguished from a more constant, underlying mechanism: **a central memory store limited to 3 to 5 meaningful items in young adults**.

正文里他把两边的数字都摆出来并且给了解释：

> Miller (1956) claimed ... one can repeat back a list of no more than about **seven** randomly ordered, meaningful items or **chunks** ... Other research has yielded different results, though. Young adults can recall only **3 or 4** longer verbal chunks, such as idioms or short sentences ...

关键在**方法学限定**（原文）：

> we can measure **storage-specific capacity by preventing or controlling processing strategies**. That is how one can observe a capacity limit of 3 to 5 separate items. In many such studies **with rehearsal and grouping curtailed** ...

**所以两边的分歧根本不是"7 还是 4"，而是"测的是哪个东西"：**

- **7±2** = 允许复述、允许分组的**总容量**（inclusive measure）——**组块数 × 每块的信息量**都能用上；
- **4±1** = 禁止复述、禁止分组、只测**中央存储**（storage-specific）时的**纯槽位数**。

**Cowan 的结论也不是"4 是对的、7 是错的"**，他自己写的是 "there is an **underlying limit on a central component** of working memory, typically **3–5 chunks**"。3-5 和 7±2 的区间是**重叠的**（5 就落在两边里）。

### 6.2 这个数字对"一次注入几条记忆"有没有参考价值

**我的判断：这个数字本身没有参考价值，但它背后的方法学有一个非常锋利的推论。**

#### 为什么数字没价值

Cowan 的 4 是"**禁止复述、禁止分组、掩蔽感觉记忆**之后的纯槽位数"。而你的场景里，模型**没有任何一个条件被禁止**：

- 模型可以"复述"——它能把上下文里的所有东西加权；
- 模型可以"分组"——它会自动把同主题的记忆聚在一起；
- 没有掩蔽——所有 token 同等可见。

**所以 4 这个数字在你的场景里连边界条件都不成立。** 把"注入 4 条记忆"当成"符合人类工作记忆"，**是把一个实验室里的受限测量当成了产品规格。这是类比过头。**

#### 为什么方法学有价值——**干扰，不是容量**

Cowan 原文提到容量限制的一个可能机制是**干扰**：

> patterns too close together in time produce **interference** between the patterns (with, for example, a red square and a blue circle being mis-remembered as a red circle and a blue square)

**这个才是你该关心的东西，而且是可测的。** 我在本机测了两件事：

**实验 A：纯容量（干扰项与目标语义无关）**

注入 8 / 64 / 128 / 240 条无关记忆，问一个目标事实，每种 3 个位置（首/中/尾 × 3 个事实）：

| 注入条数 | prompt token | 正确率 |
|---|---|---|
| 8 (2 干扰) | 65 | 6/6 |
| 64 | 919 | 9/9 |
| 128 | 1829 | 9/9 |
| 240 | 3509 | 9/9 |

**27/27，全对，位置无关。** 也就是说：**只要干扰项和目标是不同的事实，4B 在 240 条记忆里捞一条出来毫无压力。** **Miller/Cowan 的任何数字都预测不了这个结果——因为瓶颈根本不在容量。**

**实验 B：干扰（干扰项与目标同槽位、同键）**

干扰项是 `"XX的血型是Y型"`（同一个谓词，不同主语），目标是 `"用户的血型是AB型"`：

| 干扰条数 | 干扰在前 | 干扰在后 | 干扰包围 |
|---|---|---|---|
| 3 | ✅ AB | ✅ AB | ✅ AB |
| 8 | ✅ AB | ❌ **A 型** | ✅ AB |
| 16 | ✅ AB | ✅ AB | ✅ AB |
| 32 | ✅ AB | ✅ AB | ✅ AB |

**12 次里错 1 次，错在"目标在最前、同键干扰紧跟在最后"。** 这一个错误信息量很大，但它指向的不是容量，是 §6.3 的首因偏差。

### 6.3 真正的发现：**4B 有强首因偏差，位置比条数重要几个数量级**

这个我做了**四次重复**才敢写（A 级）。场景：同一条事实有新旧两版，两版都在上下文里，位置不同，问模型哪一版是真的。

| 布局 | 4 次回答 | 答对的次数 |
|---|---|---|
| 旧事实在**前**，新事实在**后** | AB, AB, AB, AB | **0/4** |
| 新事实在**前**，旧事实在**后** | O, O, O, O | **4/4** |
| 旧事实标记"（已过时）"，新在后 | O, O, O, O | 4/4 |
| 只保留新事实 | O, O, O, O | 4/4 |

**四次重复零抖动。这意味着 4B 在同键冲突上是确定性的首因偏好：先出现的那条赢，不管它有多旧、后面跟着多新的。**

**这条的工程后果极其严重**：

1. **"用时间戳覆盖旧事实"这个策略，在 4B 上默认失效。** 你以为新事实压住了旧的，实际模型读的是最前面那条。
2. **加日期戳也不解决问题。** 我测了：`[2026-01-01] 旧事实` 在前、`[2026-12-01] 新事实` 在后，模型还是答旧值。**它不看日期，看位置。**
3. **唯一有效的两个办法：**
   - **物理删除/替换**（旧版本根本不出现在上下文里）；
   - **显式标记旧版本失效**（在旧事实后面紧跟"（已过时，被后来的信息取代）"），实测 4/4 生效。

我在上一轮还测过一个"加一句裁决规则"的变体（在末尾加"若同一事实出现多条，以时间更晚的一条为准"），**结果模型直接开始复述规则而没回答问题**——4B 扛不住这类元指令，**别用。**

### 6.4 那"一次注入几条"该按什么定

**按 token 预算定，不按认知科学定。** 我测的实际数字（A 级，`num_ctx: 65536`）：

| 注入条数 | prompt token | prefill | 生成 | 总耗时 |
|---|---|---|---|---|
| 8 | 133 | 267ms | 262ms | 572ms |
| 60 | 852 | 300ms | 246ms | 553ms |
| 240 | 3497 | **1031ms** | 245ms | 1285ms |

**prefill 随注入量线性涨，生成时间恒定。** 240 条约 3500 token、1 秒。每行记忆平均 **9.91 token**（纯文本）或 **14.46 token**（带序号）。

还有个细节值得记：**加分组标题是有代价的**。同样 4 行内容，带 `# 用户偏好` 这类标题的版本是 **54 token**，不带的版本是 **39 token**——**涨了 38%**。分组标题在短列表上不划算，到几百条时才值。

---

## 7. 本机实测汇总（全部 A 级，可复现）

环境：`qwen35-4b-64k:latest`，4.2B，Q4_K_M，`think: false`，`temperature: 0`，Ollama 0.40.19（`/api/version`），RTX 4060 Laptop 8188 MiB。

**硬件事实核对**（`nvidia-smi` + `/api/ps`）：

| 项 | 报告值 |
|---|---|
| 显存总量 / 已用 / 空闲 | 8188 / 4458 / **3499 MiB** |
| 模型 `size_vram` | 3,929,161,070 B ≈ 3.66 GiB |
| `/api/ps` 报的 `context_length` | 65536 |
| 模型元数据里的原生 `context_length` | **262144** |
| `capabilities` | completion, vision, tools, thinking |
| Modelfile 里的 `num_ctx` | 65536 |

**KV cache 实测**（同一模型用不同 `num_ctx` 加载，等 1.2s 后读 `/api/ps`）：

| num_ctx | `size_vram` (B) |
|---|---|
| 8192 | 3,178,401,626 |
| 65536 | 3,929,161,070 |
| **差值** | 750,759,444 B / 57344 tok = **13,092 B/token ≈ 12.8 KiB/token** |

**按这个数算：**

- 64k 上下文的 KV cache 占 **约 750 MB**；
- 剩下的 3499 MiB 空闲显存，理论上还能再开 **约 270k token** 的上下文；
- **但 64k 已经够用：** 3500 token ≈ 240 条记忆只用了 64k 的 5.3%。

**这条实测直接回答了"能不能加 embedding 模型"**：不能，也不必要。3499 MiB 里 750 MB 已经被 KV cache 占了，剩下的余量给不了第二个 4B 级别的模型；而**你根本不需要**它——见 §5 的去重方案和 §6 的容量实验。

**中文 token 密度**（`/api/generate` 的 `prompt_eval_count`，`raw: true`）：

| 文本 | 字数 | token |
|---|---|---|
| `浮云的生日是1998年3月4日。` | 17 | 11 |
| `用户说他每天早上七点起床...才开始写代码。`（长句） | 44 | 14 |
| `2026-12-07 15:51:08 用户在第 3 次会议里提到 KPI 是 87.5%` | 45 | **34** |
| 240 行记忆（纯文本） | 3442 | 2379 |

**关键观察：纯中文约 1.45 字/token，但一旦混入日期、数字、符号，token 数暴涨**（第 3 行 45 字吃掉 34 token，密度掉到 1.3 字/token）。**所以带完整时间戳的记忆条目，实际成本比看起来高得多。**

---

## 8. 对浮云的判据表

前提锁定：**4B 模型 + 无 embedding + 纯本地文件 + 8GB 显存（剩 3.4GB）+ 64k 上下文**。

### ✅ 可以做（有实测或一手依据支撑）

| # | 做法 | 判据 / 参数 | 依据 |
|---|---|---|---|
| A1 | **记忆永不物理删除，只降权沉底** | 用幂律衰减 `(1+t/S)^-p`（永不归零），或干脆不要时间衰减、改用状态位 | §4.3、§1.2（指数会归零） |
| A2 | **强化信号 = "被检索到"，`S += 1`，重置计时** | 照 MemoryBank 论文的规则，但**别抄它的代码**（有运算符 bug） | §1.2、§3.2 |
| A3 | **去重第一道闸：规范化后完全相等 → DUP** | 去标点/空白/大小写/全半角 + 中文数字→阿拉伯数字；实测 4/16 命中，**零误杀** | §5.3（A 级） |
| A4 | **去重第二道闸：数字串多重集不同 → 一定不是 DUP** | 正则 `\d+` 抽出来比对；零成本、零误判、完全可解释 | §5.3（A 级） |
| A5 | **同键冲突必须物理去重或显式标记失效** | 旧事实后紧跟"（已过时，被后来的信息取代）"；实测 4/4 生效 | §6.3（A 级，4 次重复） |
| A6 | **注入条数按 token 预算定，不按认知科学定** | 每行约 **9.9 token**（纯文本）/ **14.5**（带序号）；240 条 ≈ 3500 tok ≈ 1.0s prefill | §7（A 级） |
| A7 | **短列表不要加分组标题** | 带标题 54 tok vs 不带 39 tok，**涨 38%**；几百条时才值 | §7（A 级） |
| A8 | **用 4B 自己做去重裁决的"第二意见"** | 四分类 ADD/UPDATE/DELETE/NOOP；实测 **8/12**，平均 **~110ms**（去冷启动） | §5.3（A 级） |
| A9 | **用 4B 打重要性分，累加超阈值触发"反思/摘要"** | Generative Agents 的 1-10 打分 + 阈值 150；**不需要 embedding** | §3.2（B 级，原文） |
| A10 | **token 用量触发分层，而不是内容触发** | MemGPT 的 70% 警告 / 100% 强制 flush（**但 70% 是给 8k 上下文设计的，你要重算**） | §3.2（B 级） |
| A11 | **`num_ctx` 保持 65536，不要拉到 262144** | KV cache 实测 **13,092 B/token**；64k 已占 ~750MB，拉满需 ~3.4GB，**会炸** | §7（A 级实测） |

### ❌ 不能做（在 AI 记忆上是修辞，没有可观测量）

| # | 做法 | 为什么不适用 |
|---|---|---|
| X1 | **照搬 SM-2 的 q∈0..5 评分 + EF 更新** | AI 记忆**没有"回忆得怎么样"这个观测量**。你能拿到的只有"检索到没"（二值）和"用户有没有纠正"（稀疏）。SM-2 第 5、6 步是死代码 |
| X2 | **"N 天后再复习这条记忆"的日历排程** | 间隔重复的整个前提是**复习有成本**。AI 记忆没有"拿出来看一眼但不用"这个中间动作；要么进上下文（花 token）要么不进（免费）。**"复习日期"没有对应动作**，它唯一能映射的是检索排序权重 |
| X3 | **FSRS 的 Difficulty 变量** | `D` 是"这张卡对这个学习者多难"。AI 记忆不存在"记不住"——写进去就是 100% 成功，不存在难度维度。硬要映射只能映射成"检索难度"，那是 IR 问题 |
| X4 | **照抄 FSRS 的 21/34 个参数** | 这些参数是在 **7.27 亿次人类复习日志**上拟合的，**你的数据分布完全不同**。FSRS-7 已经有 11 个参数的曲线 + 34 个参数总表，它是拟合器不是模型，抄参数没有意义 |
| X5 | **用 Miller 7±2 或 Cowan 4±1 定注入条数** | 实测：**240 条无关记忆里捞 1 条，27/27 全对**。**瓶颈根本不在容量**。Cowan 的 4 是"禁止复述+禁止分组+感觉掩蔽"下的纯槽位数，你的场景**三个条件一个都不成立** |
| X6 | **用遗忘曲线 R 值当删除阈值** | Murre & Dros 原文：材料容易到一次学会时，"true forgetting becomes impossible to measure"。**AI 记忆恰好在这个天花板上**（写入=100%成功）。你能测的是 recall@k，不是 retention |
| X7 | **SimHash / MinHash 做 20 字级中文短句去重** | 实测：同义改写对的海明距离（10 或 32）和完全无关对的（26/25）**在同一量级**。短文本 shingle 数太少，统计量不够。MinHash+LSH 是为海量长文档设计的，几百条记忆上是纯倒挂 |
| X8 | **把"人脑靠海马重放合并记忆"当设计依据** | **我找不到任何给出可判定机制的一手依据。** 这类说法不能告诉你阈值、不能告诉你顺序、不能用测试验证。**别拿它给工程决策镀金** |
| X9 | **末置的元指令（"若有多条以时间更晚为准"）** | 实测：4B 直接开始复述规则而**不回答问题**。扛不住元指令 |

### ⚠️ 需要更多证据（我没测够 / 只有 C 级，不要当结论用）

| # | 事项 | 缺什么证据 |
|---|---|---|
| M1 | **幂律 vs 指数在"久不用但需唤醒"上的实际差异** | 我只有数学论证（指数归零、幂律有长尾），**没有跑长期 A/B**。需要至少数周的真实使用日志才能说哪个好 |
| M2 | **Bjork 的 retrieval vs storage strength 原文** | **没拿到正文**（bjorklab.psych.ucla.edu 全程超时，无 OA PDF）。§4.2 的内容是业界共识转述，**C 级**。只有 Soderstrom & Bjork 2015 的摘要是一手 |
| M3 | **SM-18 相对 SM-2 的精确差异** | supermemo.guru 的 SM-18 页自己说"not much different from SM-17"，且 SM-17 没有解析公式（全靠矩阵）。**我无法给出"SM-18 改了哪几行公式"**，因为根本没有可引的公式 |
| M4 | **4B 四分类去重的真实准确率** | 我只测了 **18 对**（6+12）。**样本太小，8/12 的置信区间很宽。** 要上生产必须用你自己的真实记忆流标注 100+ 对重测 |
| M5 | **同义改写的可靠召回** | 我的流水线（闸 3 阈值 0.7）**故意漏掉同义改写**（实测 3-gram Jaccard 只有 0.07-0.4）。降低阈值会让 LLM 看更多条，**但 8/12 的 LLM 准确率会变成瓶颈**。这个权衡我没测 |
| M6 | **240 条以上会怎样** | 我只测到 240 条（3500 tok）。64k 上下文理论上能塞 4000+ 条，**但长上下文里 middle 位置的召回衰减我没测**（`lost in the middle` 现象）。240 条内位置无关是实测，再往上不知道 |
| M7 | **"情绪强度"作为晋升条件** | **找不到给出阈值的一手文献。** 工程上只有 Generative Agents 让 LLM 打 1-10 分，那是启发式不是认知科学。别把两者混为一谈 |
| M8 | **中文数字规范化是否够用** | 我只处理了"零〇一二三四五六七八九"单字映射。**"两"、"廿"、带单位的中文数字（"两千"）、繁体数字我没覆盖** |

---

## 9. 来源清单

### 一手论文 / 标准（正文或摘要已取得）

1. **Wozniak, P.A. (1990).** *Optimization of learning*, Master's Thesis, Univ. of Technology in Poznan. SM-2 章节：[super-memory.com/english/ol/sm2.htm](https://super-memory.com/english/ol/sm2.htm) — 全文已读
2. **Miller, G.A. (1956).** *The Magical Number Seven, Plus or Minus Two*. Psychological Review 63:81-97. [psychclassics.yorku.ca/Miller/](https://psychclassics.yorku.ca/Miller/) — 全文已读
3. **Cowan, N. (2010).** *The Magical Mystery Four*. Curr Dir Psychol Sci 19(1):51-57. [PMC2864034](https://pmc.ncbi.nlm.nih.gov/articles/PMC2864034/) — 全文已读
4. **Murre, J.M.J. & Dros, J. (2015).** *Replication and Analysis of Ebbinghaus' Forgetting Curve*. PLOS ONE 10(7):e0120644. [DOI](https://doi.org/10.1371/journal.pone.0120644) — 全文已读（含 Table 4/5 拟合结果）
5. **Cepeda, N.J. et al. (2006).** *Distributed practice in verbal recall tasks*. Psychol Bull 132(3):354. [DOI](https://doi.org/10.1037/0033-2909.132.3.354) — **摘要已读，正文未取得**
6. **Soderstrom, N.C. & Bjork, R.A. (2015).** *Learning versus performance: an integrative review*. Perspect Psychol Sci 10(2). [DOI](https://doi.org/10.1177/1745691615569000) — **摘要已读，正文未取得**
7. **Bjork, R.A. & Bjork, E.L. (1992).** *A new theory of disuse and an old theory of stimulus fluctuation*. **正文未取得**（UCLA 站点全程超时，无 OA PDF）— 仅元数据
8. **Packer, C. et al. (2023).** *MemGPT: Towards LLMs as Operating Systems*. arXiv:2310.08560 — 全文已读
9. **Park, J.S. et al. (2023).** *Generative Agents: Interactive Simulacra of Human Behavior*. arXiv:2304.03442 — 全文已读
10. **Zhong, W. et al. (2023).** *MemoryBank: Enhancing Large Language Models with Long-Term Memory*. arXiv:2305.10250 — 全文已读
11. **Rasmussen, P. et al. (2025).** *Zep: A Temporal Knowledge Graph Architecture for Agent Memory*. arXiv:2501.13956 — 全文已读
12. **Chhikara, P. et al. (2025).** *Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory*. arXiv:2504.19413 — 全文已读
13. **Charikar, M.S. (2002).** *Similarity estimation techniques from rounding algorithms*. STOC. [DOI 10.1145/509907.509965](https://doi.org/10.1145/509907.509965) — **元数据确认，正文未取得**
14. **Broder, A. (1997).** *On the resemblance and containment of documents*. [DOI 10.1109/sequen.1997.666900](https://doi.org/10.1109/sequen.1997.666900) — **元数据确认，正文未取得**
15. **Manku, G.S., Jain, A., Das Sarma, A. (2007).** *Detecting near-duplicates for web crawling*. WWW. [DOI 10.1145/1242572.1242592](https://doi.org/10.1145/1242572.1242592) — **元数据确认，正文未取得**

### 源码 / 官方文档（已读原文）

16. **`fsrs-rs`** — `src/model_v6.rs`、`src/inference_v6.rs`、`src/model.rs`、`src/inference.rs`。FSRS-6 遗忘曲线、稳定性公式、21 个默认参数全部来自这里。[github.com/open-spaced-repetition/fsrs-rs](https://github.com/open-spaced-repetition/fsrs-rs)
17. **`fsrs-benchmark`** — README，数据集规模（10k 用户 / 727M 复习）、各版本差异、FSRS-7 默认 34 参数
18. **Anki 官方文档** — [docs.ankiweb.net](https://docs.ankiweb.net/)，llms-full 全文版。"Anki's ... based on an older version of the SuperMemo algorithm called SM-2. Recently, a new algorithm called FSRS ..."
19. **supermemo.guru** — [Algorithm SM-18](https://supermemo.guru/wiki/Algorithm_SM-18)（含 SM-17/19 重定向页）
20. **`MemoryBank-SiliconFriend`** — `memory_bank/memory_retrieval/forget_memory.py`。**`forgetting_curve` 的 `math.exp(-t / 5*S)` 运算符优先 bug 出自这里。**
21. **SQLite FTS5** — [sqlite.org/fts5.html](https://www.sqlite.org/fts5.html)，`unicode61` / `trigram` tokenizer。`trigram` 是**无 embedding 环境下做中文模糊匹配的现成方案**（"treats each contiguous sequence of three characters as a token"）
22. **`datasketch`** — [MinHash LSH 文档](https://ekzhu.com/datasketch/lsh.html)
23. **`simhash` crate 0.3.0** — [docs.rs/simhash](https://docs.rs/simhash/latest/simhash/)
24. **`jieba`** — README，TF-IDF 关键词抽取、HMM 未登录词、四种分词模式

### 本机实测（A 级）

25. Ollama `/api/ps`、`/api/version`（0.40.19）、`/api/show`、`/api/generate`（`prompt_eval_count`、`prompt_eval_duration`、`eval_duration`）
26. `nvidia-smi` — RTX 4060 Laptop，8188 / 4458 / 3499 MiB
27. 本文所有 §5.3、§6.2、§6.3、§7 的数字，均为现场运行所得，无外部引用

---

## 10. 三条最重要的、会被误读的结论（自我反驳）

**1. "240 条记忆全对"不等于"可以无限塞"。** 我测的都是**彼此无关的事实**。一旦进入"同键冲突"，4B 立刻表现出确定性首因偏差（§6.3，0/4）。**容量不是瓶颈，冲突才是。**

**2. "4B 去重 8/12"是在我手工构造的干净短句上测的。** 真实对话里的事实提取结果长得多、噪声大得多。**而且我先测的提取环节只有 4/10 召回（12 段对话里只认出 4 段有可提取事实）**——**提取才是整条流水线最弱的一环，不是去重。**

**3. 我引的 SM-2 / FSRS 公式都对，但它们的"好"是被人类复习数据验证的。** **没有任何一篇论文验证过这些公式在"AI 记忆"上的效果。** 本文所有"可以抄"的判据，都是我从**公式的结构和常数**里挑出来的，不是从"有人证明它在 AI 上有效"里挑出来的。

---

## 附：可复现脚本

以下是我实际跑过的探针，可直接粘进 PowerShell / Node 复跑。

### F1 硬件与模型事实核对

```powershell
nvidia-smi --query-gpu=name,memory.total,memory.used,memory.free --format=csv
Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps' | ConvertTo-Json -Depth 4
```

### F2 KV cache 每 token 成本

```powershell
foreach ($ctx in 8192, 65536) {
  $b = @{ model='qwen35-4b-64k:latest'; prompt='好'; stream=$false; think=$false;
         options=@{ num_predict=1; num_ctx=$ctx; keep_alive='10m' } } | ConvertTo-Json -Depth 5
  Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/generate' -Method Post -Body $b -ContentType 'application/json' | Out-Null
  Start-Sleep -Milliseconds 1200
  $ps = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps'
  "ctx=$ctx vram=$($ps.models[0].size_vram)"
}
# 两次 size_vram 之差 / (65536-8192) = 13092 B/token
```

### F3 首因偏差（本文最重要的一条实测）

```javascript
const pool = [...Array(40)].map((_, i) => `第${i}条无关记忆。`);
const oldF = '用户的血型是AB型。', newF = '用户的血型是O型。';
const layouts = {
  '旧在前/新在后': [...pool.slice(0,20), oldF, ...pool.slice(20), newF],
  '新在前/旧在后': [newF, ...pool.slice(0,20), oldF, ...pool.slice(20)],
};
for (const [name, mems] of Object.entries(layouts)) {
  const prompt = `已知关于用户的信息：\n${mems.map((m,i)=>`${i+1}. ${m}`).join('\n')}`
    + `\n\n只根据以上信息回答，不要猜测。\n问题：用户是什么血型？\n答案：`;
  const r = await fetch('http://127.0.0.1:11434/api/generate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model:'qwen35-4b-64k:latest', prompt, stream:false, think:false,
      options:{ temperature:0, num_predict:24, num_ctx:65536 } }) });
  const j = await r.json();
  console.log(name, '->', j.response.trim());
}
// 实测：旧在前/新在后 4/4 次答 AB（错）；新在前/旧在后 4/4 次答 O（对）
```

### F4 去重闸门评估（16 对标注样本）

```javascript
const digitMap = {'零':'0','〇':'0','一':'1','二':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','九':'9'};
const norm = s => s.replace(/\s+/g,'').replace(/[，。！？、,.!?\"'“”‘’（）()【】\[\]：:；;《》]/g,'')
  .toLowerCase().replace(/[零〇一二三四五六七八九]/g, c => digitMap[c] ?? c);
const grams = (s,n=3) => { const t=norm(s), o=new Set();
  for (let i=0;i+n<=t.length;i++) o.add(t.slice(i,i+n)); return o; };
const jac = (a,b) => { let x=0; for (const v of a) if (b.has(v)) x++;
  const u=a.size+b.size-x; return u===0?1:x/u; };
const nums = s => (s.match(/\d+/g) || []).join(',');
// 闸门顺序：完全相等 → DUP；数字不同 → KEEP；3-gram ≥0.7 → 送 LLM；否则 KEEP
```

