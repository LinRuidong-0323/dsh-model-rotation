# 排查报告：Trae 网关长对话为什么每轮都要 8–11 秒

> 生成时间：2026-12-06 03:06
> 排查对象：trae2api-hub 1.7.2（8791）SOLO 通道
> 结论：**不是模型思考慢，是 prompt 缓存命中率 0%，每轮都在重算全部 59 万 token。**

---

## 一、现象

用户观察：一个「监控-训练与评估4」会话跑了 **20 分 44 秒**还没结束。

DSH 状态栏显示：

```
13 轮 364 步 · 4886 tok/s
95.1M tok · 缓存命中 5%
窗口健康 100 · 压缩 0 次 · 占用 44%
```

用户疑问：「下面显示都才不到一半（44%），为什么还这么慢？」

---

## 二、关键数据（实测）

### 2.1 单次调用耗时

从 `D:\06_Source Code\trae2api-hub\usage\usage.jsonl` 取最近 12 条：

| 输入 token | 输出 token | 耗时 |
|---|---|---|
| 593,529 | — | 9,688 ms |
| 594,068 | — | 8,734 ms |
| 595,069 | — | 10,734 ms |
| 595,504 | — | 8,297 ms |
| 595,774 | — | 7,562 ms |
| 595,799 | — | 7,688 ms |
| 596,213 | — | 8,327 ms |
| 596,484 | — | 7,686 ms |
| 596,509 | — | 10,875 ms |
| 596,899 | — | 7,686 ms |
| 597,170 | — | 10,406 ms |
| 484,813 | — | 6,702 ms |

**单次调用 5–12 秒，输入上下文 48–60 万 token。**

### 2.2 缓存命中率（决定性证据）

同一批请求的 `cached_tokens`：

```
in= 593529  cached=      0  命中率= 0.0%
in= 594068  cached=      0  命中率= 0.0%
in= 595069  cached=      0  命中率= 0.0%
in= 595504  cached=      0  命中率= 0.0%
in= 595774  cached=      0  命中率= 0.0%
in= 595799  cached=      0  命中率= 0.0%
in= 596213  cached=      0  命中率= 0.0%
in= 596484  cached=      0  命中率= 0.0%
in= 596509  cached=      0  命中率= 0.0%
in= 596899  cached=      0  命中率= 0.0%
in= 597170  cached=      0  命中率= 0.0%
in= 484813  cached=      0  命中率= 0.0%
```

**12 条连续请求，缓存命中全部为 0。**

### 2.3 对照：WB 网关同规模上下文

从 `D:\Program Files\workbuddy2api-hub\usage\usage.jsonl`：

| 输入 token | cached | 命中率 | 模型 |
|---|---|---|---|
| 433,126 | 431,104 | **99.5%** | deepseek-v4.1-flash |
| 434,426 | 423,424 | **97.5%** | deepseek-v4.1-flash |
| 435,306 | 421,888 | **96.9%** | deepseek-v4.1-flash |
| 435,918 | 435,200 | **99.8%** | deepseek-v4.1-flash |
| 92,081 | 77,312 | 84.0% | deepseek-v4.1-flash |

**WB 在 43 万 token 上下文下，缓存命中 97–99.8%，每轮只需算 0.5–3% 的新内容。**

### 2.4 请求结构

从 usage 日志的 `n_msgs` / `prefix_sha` 字段：

```
msgs=1478  prefix_sha=4bd0d0b0  in=595799  cached=0
msgs=1480  prefix_sha=4e27b9d1  in=596213  cached=0
msgs=1482  prefix_sha=c1aa07b8  in=596484  cached=0
msgs=1484  prefix_sha=c008747e  in=596509  cached=0
msgs=1486  prefix_sha=f3783dc4  in=596899  cached=0
msgs=1488  prefix_sha=8eaa69b5  in=597170  cached=0
```

**消息数 1478 → 1488 递增（追加式对话），但 prefix_sha 每轮都变。**

按常理，追加式对话的前缀应该稳定，缓存应该命中。但实际是 0。

---

## 三、为什么「占用 44%」会误导

这是两个完全不同的指标：

| 指标 | 含义 | 用户的値 |
|---|---|---|
| **占用 44%** | 上下文窗口用了多少（59万 / 约130万） | 44%，确实不到一半 |
| **缓存命中 5%** | 有多少 token 被复用、没有重算 | **几乎全部重算** |

**类比**：
- 「占用 44%」= 你的书包装了不到一半
- 「缓存命中 0%」= 每次出门都要把整本书重新抄一遍

**上下文只用了一半，但每轮都在重算那一半的全部内容。**

---

## 四、根因分析

### 4.1 已验证的事实

1. ✅ Trae 网关 12 条连续请求 `cached_tokens` 全为 0
2. ✅ WB 网关同规模上下文缓存命中 97–99.8%
3. ✅ Trae 走的是 SOLO 通道（`/api/agent/v3/llm_utils_chat`），非标准 `llm_raw_chat`
4. ✅ SOLO 是**非流式**接口：一次性返回完整结果（已从 `trae_solo_chat()` 源码确认）
5. ✅ 消息数是追加式递增（1478→1488），但 prefix_sha 每轮变化
6. ✅ 单次调用耗时与输入 token 量正相关（59万 → 8–11s；48万 → 6.7s）

### 4.2 推断（未直接验证，需进一步确认）

⚠️ **推断 A：SOLO 通道不支持 prompt caching**

依据：
- SOLO 是非流式、一次性接口，与 OpenAI 兼容的流式接口设计目标不同
- Trae 面板/文档中未发现缓存相关配置项
- 12 条连续请求全部 0 命中，不是偶发

**但这条是推断，不是实测。** 验证方法见 §6。

⚠️ **推断 B：prefix_sha 每轮变化可能是缓存失效的原因**

消息数在递增，按理前缀应该稳定。prefix_sha 每轮都变，说明请求体前缀有变动。

可能原因：
- 系统提示词里含时间戳/随机数
- 工具输出被插到消息中间而非末尾
- 消息顺序被重排

**但这也不确定** —— 即使前缀稳定，如果 SOLO 本身不支持缓存，照样 0 命中。

---

## 五、结论

**20 分 44 秒 = 13 轮 × 每轮 8–11 秒 × 重算 59 万 token + 工具执行时间**

慢的原因链条：

```
上下文 59 万 token
    ↓
缓存命中 0%
    ↓
每轮从零计算全部 59 万
    ↓
单轮固定 8–11 秒（与思考内容无关）
    ↓
13 轮累积 → 20 分 44 秒
```

**不是模型慢，不是插件慢，是缓存没生效导致每轮重复计算。**

---

## 六、如何验证推断

### 6.1 验证 SOLO 是否支持缓存

用同一个 prompt 连发两次，看第二次的 `cached_tokens`：

```powershell
# 连发两次完全相同的请求，间隔 10 秒
# 如果第二次 cached_tokens > 0，说明 SOLO 支持缓存，问题在别处
# 如果第二次仍是 0，说明 SOLO 不支持缓存
```

### 6.2 验证前缀稳定性

对比连续两轮请求的完整 body，找出差异位置：

```python
# 抓取两次 build_trae_body 的输出，diff 出变化的部分
```

### 6.3 对比 llm_raw_chat 通道

Trae 还有标准 `llm_raw_chat` 通道（`PATH_CHAT`），走的是流式 SSE。

**如果 raw_chat 通道缓存正常，那问题就锁定在 SOLO 通道选择上。**

---

## 七、建议

### 7.1 立刻可做（不改代码）

**① 长上下文任务切到 WB**

DSH 模型选择器里，把主模型从 `trae2api-hub/DeepSeek-V4.1-Flash` 换成 `wb-proxy/deepseek-v4.1-flash`。

| | Trae | WB |
|---|---|---|
| 缓存命中 | 0% | 97–99.8% |
| 43万上下文耗时 | 8–11s | 预计 1–2s |

**② 调整 model-rotation 链路顺序**

当前 chain-1：

```
1. trae2api-hub/DeepSeek-V4.1-Flash      ← 缓存 0%
2. wb-proxy/deepseek-v4.1-flash          ← 缓存 99.5%
3. trae2api-hub/GLM-5.3-Flash
4. wb-proxy/glm-5.3-flash
```

建议改成：

```
1. wb-proxy/deepseek-v4.1-flash          ← 缓存 99.5%
2. trae2api-hub/DeepSeek-V4.1-Flash      ← 保留作备份
3. wb-proxy/glm-5.3-flash
4. trae2api-hub/GLM-5.3-Flash
```

**③ 关掉「自动继续」**

13 轮 364 步，每轮烧 59 万 token。非必要连续跑时关掉。

**④ 清掉 6 条排队消息**

截图里的 `[SCHEDULE REMINDER]` 全是定时提醒，对当前任务无帮助，只会让上下文继续膨胀。

### 7.2 根本解决

**⑤ 这个会话该重开了**

1478 条消息、59 万 token。建议让当前任务跑完，记下结论，然后开新会话。

**⑥ 长任务拆分**

「监控-训练与评估4」这种需要 364 步的任务，不适合在单会话里跑完。拆成多个短会话，每个会话专注一个子目标。

---

## 八、关于「之前在插件上修复过」

**本次排查在插件代码里没有找到任何缓存相关的修复。**

已检查：
- `dsh-model-rotation` 全部 `.md` 文档（README / HANDOFF / 7 个 CHANGELOG）
- `src/` 下全部 `.js` 源码
- git 提交历史（6 条 commit）

搜到的 `cache` 相关代码都是**插件自己的元数据缓存**（`#infoCache`、`#pruneInfoCache`），用于缓存路由的上下文窗口/模态能力，**与 prompt 缓存无关**。

**如果确实修过，可能是在**：
- 另一个插件（不是 dsh-model-rotation）
- DSH 宿主本身（不是插件层）
- 或者修的是别的网关

**建议**：如果要找那次修复，可以搜这些关键词：
- `cached_tokens` / `prompt_cache` / `cache_read_input_tokens`
- `前缀` / `prefix` / `prefix_sha`
- `trae_raw_chat` / `llm_raw_chat`

---

## 九、附：数据来源

| 文件 | 用途 |
|---|---|
| `D:\06_Source Code\trae2api-hub\usage\usage.jsonl` | Trae 请求记录（含 cached_tokens） |
| `D:\Program Files\workbuddy2api-hub\usage\usage.jsonl` | WB 请求记录（对照） |
| `D:\06_Source Code\trae2api-hub\trae_proxy.py` | SOLO 通道实现（`trae_solo_chat`） |
| `D:\Cache\trae2api-logs\stderr.log` | 网关实时日志 |

---

## 十、变更记录

| 时间 | 内容 |
|---|---|
| 2026-12-06 03:06 | 初版，基于实测数据 |
