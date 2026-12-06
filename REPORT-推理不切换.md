# 排查报告：模型轮换为什么不切换到下一个模型

> 初版：2026-12-06 02:30
> **修正：2026-12-06 02:50 —— 初版结论错误，已推翻并重写**
> 排查对象：`@local/dsh-model-rotation` v0.3.0（本机生产 profile）
>
> **结论：不是插件 bug。真正的问题是 trae 网关的流式分支丢弃了 reasoning_content，
> 已于 2026-12-06 02:47 修复并上线。**

---

## 零、初版错在哪里（必读）

初版写道：

> 「trae 接受请求、返回正常答案、但不做深度思考，也不返回错误。插件只在失败时降级，
> 所以永远不会切走。」
>
> 「trae 的积分保护不是通过报错实现的——它静默接受请求、返回答案、但不思考。」

**这两条都是错的。** 真相：

| 初版断言 | 实际 |
|---|---|
| trae 上游不产出推理 | **上游一直产出推理**（实测 188–220 字符） |
| 积分保护导致不思考 | **不存在这回事**，与积分无关 |
| 1623 条消息 0 条含推理 → 上游问题 | 是**网关**丢的，上游没问题 |

**错因**：初版只看了 DSH 侧的会话记录（那已经是网关丢完推理的产物），
没有往下追到 trae 网关的 SSE 输出层。看到「下游没有推理」就直接归因给上游。

**教训**：判断"上游不产出"之前，必须直连上游验证一次，不能只看下游记录。

---

## 一、现象

1. 模型选择器显示「日常主力 Max」，推理强度已生效
2. Trae 网关面板显示所有请求「**思考 0**」
3. WorkBuddy 面板显示真实推理 tokens（162 / 631 / 745）
4. 请求**一直停在 trae**，从不切换到 `wb-proxy`
5. 用户以为「trae 两个账号都到积分保护了」

---

## 二、真实结论

| 环节 | 状态 | 证据 |
|---|---|---|
| 插件声明推理档位 | ✅ 正确 | 链返回 `["high","max"]` |
| 插件转发档位 | ✅ 正确 | 实际发送 `reasoning_effort: "max"` |
| 宿主记录档位 | ✅ 正确 | `request/header` 含 `"reasoningEffort":"max"` |
| 网关下发档位给上游 | ✅ 正确 | `build_trae_body` 产出 `reasoning_effort_level: "extra_high"` |
| **上游产出推理** | ✅ **正常** | 直连 SOLO 通道实测 188–220 字符 |
| **网关流式转发推理** | ❌ **丢弃** | `_handle_agent_solo` 流式分支漏了 `reasoning_content` |
| 插件降级 | ✅ 无理由是对的 | 网关返回 200 + 正常内容，插件无从判断 |

**根因一句话：网关的流式分支没把 reasoning_content 写进 delta，只写了 content。**

---

## 三、证据链

### 3.1 上游确实产出推理（直连验证）

用网关自己的 `trae_solo_chat()` 直连上游：

```
effort='max'   → reasoning len=188
effort='high'  → reasoning len=207
effort=None    → reasoning len=208
```

上游 `deepseek-v4.1-flash` 无论是否指定档位都返回推理。

### 3.2 档位确实下发到上游

`build_trae_body()` 输出：

```json
{"model_name":"deepseek-v4.1-flash","messages":[...],"stream":true,
 "parameters":{"max_tokens":800,"reasoning_effort_level":"extra_high"}}
```

档位映射正确（`max` → 原生 `extra_high`）。

### 3.3 网关流式输出丢失推理（关键证据）

**修复前**，生产 8791 流式响应：

```
帧数: 3
帧0 delta keys: ['role', 'content']          ← 没有 reasoning_content
含 reasoning_content 的帧数: 0 / 3
```

**修复后**：

```
帧数: 3
帧0 delta keys: ['role', 'content', 'reasoning_content']   ← 有了
推理长度: 220
```

### 3.4 代码位置

[trae_proxy.py](../../../06_Source%20Code/trae2api-hub/trae_proxy.py) `_handle_agent_solo()`：

```python
# 修复前（约 11499 行）
delta = {"role": "assistant", "content": result["content"] or None}

# 修复后
delta = {"role": "assistant", "content": result["content"] or None}
if result.get("reasoning"):
    delta["reasoning_content"] = result["reasoning"]
```

同一函数的**非流式**分支一直是对的：

```python
message = {"role": "assistant", "content": result["content"] or None,
           "reasoning_content": result["reasoning"]}    # ← 一直有
```

**只有流式分支漏了。** DSH 全走流式，所以永远看不到推理。

### 3.5 为什么 WB 能出推理（架构差异）

| | WB（能出） | Trae（之前不出） |
|---|---|---|
| 上游通道 | **真流式 SSE** | **SOLO 非流式**（一次性返回完整结果） |
| 网关处理 | 逐帧透传，`clean_chunk` 只删空值 | 自己合成 delta 帧 |
| 结果 | `reasoning_content` 原样保留 | 合成时漏了字段 |

WB 的 [wb_proxy.py](../../../Program%20Files/workbuddy2api-hub/wb_proxy.py) `_chat_stream_response()`：

```python
if delta.get("reasoning_content"):
    streamed_text.append(delta["reasoning_content"])
...
cleaned = clean_chunk(...)   # 只在为空时才删
write_chunk(cleaned)         # 非空则原样透传
```

**WB 不需要"生成"推理帧，它只是搬运；Trae 需要自己造帧，造的时候漏了。**

### 3.6 初版「0 条 QUOTA 错误」的正确解释

初版把这个当作"积分保护静默生效"的证据。实际：

- 确实没有 QUOTA 错误
- 因为**根本没有积分保护这回事**
- 请求全部正常成功，只是推理被网关丢了

---

## 四、修复与验证

### 4.1 改动

生产源码 `trae_proxy.py` 加 4 行（含注释）：

```python
delta = {"role": "assistant", "content": result["content"] or None}
# SOLO 是非流式通道：推理在这里一次性返回，必须随首个 delta 发出，
# 否则流式客户端（DSH 等）永远收不到 reasoning_content。非流式分支
# 一直带着它，流式这条漏了同一份数据。
if result.get("reasoning"):
    delta["reasoning_content"] = result["reasoning"]
```

### 4.2 隔离验证

在 8899 端口跑隔离副本：

| 项目 | 结果 |
|---|---|
| 流式带推理 | ✅ 212 字符 |
| 非流式不变 | ✅ 208 字符 |
| 无档位时也带推理 | ✅（SOLO 默认就思考） |

### 4.3 回归测试（基线与补丁逐项对照）

| 测试 | 基线 | 补丁 | 差异 |
|---|---|---|---|
| test_issue_solo.py | PASS=52 FAIL=0 | PASS=52 FAIL=0 | 无 |
| test_issue_solo_groups.py | 44F/12E | 44F/12E | 无 |
| test_issue_stream_usage.py | 6F | 6F | 无 |
| test_issue_http.py | UnboundLocalError | 同 | 无 |
| test_issue_usage.py | 64/0 | 64/0 | 无 |
| test_issue_context.py | OK | OK | 无 |

**零回归。** 那些失败在改动前就存在（环境/数据缺失），非补丁引入。

### 4.4 恢复包同步

`trae_proxy.py` 在恢复包 manifest 里，改后必须同步，否则重启会 `unknown upstream`：

- ✅ `payload/trae_proxy.py` 已替换
- ✅ `manifest.json` 的 `final` 改为新哈希
- ✅ 旧哈希保留在 `accepted` 里（回滚用）
- ⚠️ **写 manifest 时踩了 BOM 坑**（§8.9），已修复：首字节 239,187,191 → 123

验证：

```
干跑: ENSURE action=check change=0 fail=0
真实: ENSURE action=none  change=0 fail=0
失败标记: 不存在
```

### 4.5 生产上线

```
old_pid=22940 → new_pid=2668
health: ok=true version=1.7.2 accounts=19
watchdog_pid=9604 online
```

生产实测：`帧0 keys: ['role', 'content', 'reasoning_content']`，推理 220 字符。

---

## 五、已知限制

**SOLO 是非流式通道**，推理会一次性塞进第一个 delta 帧，不是逐字流式。

用户观感：先卡住等完整响应 → 推理和正文同时出现。

这由 SOLO 架构决定，除非改成真流式，否则改不了。

---

## 六、插件是否需要改

**不需要。**

初版方案 C「让插件检测推理缺失并降级」的判断是对的：会把正常行为误判为失败。

现在网关已经正确转发推理，插件保持「失败才降级」的设计即可。

---

## 七、可选的下一步

### 方案 A：把 wb-proxy 提到链首

现在 trae 已能出推理，**优先级降低**。原建议理由（trae 无推理）已不成立。

### 方案 B：观察一段时间

确认推理稳定后再决定是否调整链路顺序。

---

## 八、交给下一个窗口

如果还想深挖，建议方向：

1. **SOLO 是否能改成真流式**：查 `/api/agent/v3/llm_utils_chat` 是否支持流式返回
2. **其他模型的推理产出**：GLM-5.3 / Kimi 等是否也有推理
3. **`reasoning_tokens` 恒为 0**：上游 `usage` 里 reasoning_tokens 一直是 0，
   但 `reasoning_content` 有内容。这是上游上报问题，不影响使用

**不要再按初版方向排查**（「积分保护」「上游不产出」都是错的）。

---

## 九、变更记录

| 时间 | 内容 |
|---|---|
| 2026-12-06 02:30 | 初版报告（结论错误） |
| 2026-12-06 02:40 | 直连上游验证，发现上游正常产出推理 |
| 2026-12-06 02:43 | 定位到 `_handle_agent_solo` 流式分支缺字段 |
| 2026-12-06 02:46 | 隔离验证 + 回归对照，确认零回归 |
| 2026-12-06 02:47 | 同步恢复包、重启生产、验证通过 |
| 2026-12-06 02:50 | 本报告修正完成 |

---

## 十、环境状态

| 项 | 值 |
|---|---|
| 插件版本 | 0.3.0 |
| 插件状态 | active |
| trae 网关 | 1.7.2，PID 2668 |
| trae 推理产出 | ✅ 已修复（流式带 reasoning_content） |
| 恢复链 | action=none，无失败标记 |
| 备份 | `trae_proxy.py.bak-reasoning-20261206-024634` 等 3 份 |
