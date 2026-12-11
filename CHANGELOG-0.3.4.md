# 变更说明 — dsh-model-rotation 0.3.4

> **修一个真正的 bug：插件丢掉了上游 failure 的结构化字段，
> 导致宿主的图片 offload 恢复机制永远无法启动。**
> **190 / 190 单元测试通过。**

---

## 一、症状

会话反复报同一个错，无法继续：

```
本轮运行失败  pi-ai request images exceed the route image budget;
             10 more oldest occurrence(s) must be offloaded.
```

连续 4 次，每次都是新的 turn 立刻失败。

---

## 二、我最初的误判

我先查日志，看到记录里 `offloadImages` 是 `undefined`，就断定：

> 这是宿主的 `dsh-llm-pi-ai` 的 bug，它抛错时没把数量传出来。

**这个结论是错的。** 用户质疑「我根本就没搜到这个插件」，我去核实才发现：
包确实存在（我用 PowerShell 的 `Test-Path` 查 app.asar 是错误方法，普通文件系统
读不了 asar），代码也确实传了 `{ offloadImages }`。

真正的 bug 在我自己的代码里。

---

## 三、真正的根因

### 3.1 宿主的设计

`dsh-compaction-image-offload` 监听 `agent/request-error`：

```js
ctx.on('agent/request-error', ({ agent, failure, signal }, next) => {
  if (failure.code !== IMAGE_OFFLOAD_REQUIRED_CODE || failure.offloadImages === undefined)
    return next()                                    // ← 拿不到数量就放弃
  if (!offloadOldestImages(agent.session, ..., failure.offloadImages)) return next()
  return Promise.resolve({ kind: 'retry' })
})
```

**它需要 `offloadImages` 这个数字才知道要 offload 几张图。**

### 3.2 插件的破坏

上游抛的 failure 是完整的：

```js
{ code: 'IMAGE_OFFLOAD_REQUIRED', message: '...', offloadImages: 10 }
```

但插件的两处代码把它削成了两个字段：

```js
// src/attempt.js
const failureOutcome = reason => {
  const code = codeOf(reason) ?? 'UNKNOWN'
  const message = reason?.failure?.message ?? reason?.message
  return { kind: 'failed', code, message }     // ← failure 对象被丢掉
}

// src/adapter.js
function finishError(code, message) {
  return { type: 'finish', reason: { kind: 'error', failure: { code, message } } }
}                                              // ← 重建时只剩两个字段
```

结果：

```
pi-ai 抛错 { offloadImages: 10 }
    ↓
插件 attempt 层丢掉 failure 对象
    ↓
插件 adapter 层用 code+message 重建
    ↓
宿主看到 offloadImages === undefined → return next() → 放弃恢复
    ↓
错误原样抛出，历史没变，下次请求再撞同一限制 → 无限循环
```

---

## 四、宿主认哪些字段

读 `dsh-llm/lib/types/adapter-failure.js` 的 `failureSnapshot`，它只接受这六个：

| 字段 | 用途 |
|---|---|
| `message` | 人类可读的错误 |
| `code` | 机器码 |
| `status` | HTTP 状态，报错时给用户看 |
| `providerRetryAfterMs` | 上游建议的重试等待 |
| `requestId` | 上游请求 id，报 bug 用 |
| **`offloadImages`** | **要 offload 几张图** |

插件的 `finishError` 只保留了前两个，丢了后四个。

---

## 五、修复

### 5.1 `attempt.js` 保留上游 failure 对象

```js
return {
  kind: 'failed',
  code,
  message: typeof message === 'string' ? message : undefined,
  failure: reason?.failure,     // ← 新增
}
```

### 5.2 `adapter.js` 的 `finishError` 透传字段

```js
const FAILURE_FIELDS = Object.freeze(['status', 'providerRetryAfterMs', 'requestId', 'offloadImages'])

function finishError(code, message, source) {
  const failure = { code, message }
  if (source !== null && typeof source === 'object') {
    const from = source.failure ?? source
    for (const field of FAILURE_FIELDS) {
      const value = from[field]
      if (value !== undefined) failure[field] = value
    }
  }
  return { type: 'finish', reason: { kind: 'error', failure } }
}
```

**白名单而不是展开整个对象**：上游可能带任意字段，只转发宿主明确认可的，
避免把无关数据写进会话日志。

### 5.3 三处调用点传入 failure

- 提交后失败（committed）
- 终止码失败
- 全链失败汇总（用 `lastFailure` 记录最后一个）

---

## 六、验证

```
单元测试   190 / 190
```

新增 4 项：

| 测试 | 守住什么 |
|---|---|
| a terminal chunk keeps offloadImages so the host can recover | `offloadImages` 不丢 |
| the other recognised failure facts survive too | status / retryAfter / requestId 不丢 |
| a failure without extra facts still produces a clean chunk | 不产生多余字段 |
| the summary path forwards the last failure facts | 汇总路径也保留 |

修复前后的对比（用真实 failure 驱动插件）：

```
修复前:
  offloadImages 保留了吗: 否 ← 被丢掉了

修复后:
  offloadImages 保留了吗: 是
```

---

## 七、这个错误该不该降级

**不该。** 两个理由：

1. **所有渠道共用同一默认图片预算**（从 profile 核实：没有任何渠道声明
   `maxRequestImages`），换路由必然撞同一限制
2. **宿主有专门的恢复机制**：offload 最旧图片后原地重试，不需要换模型

所以 `IMAGE_OFFLOAD_REQUIRED` 保持未分类（走"未知码默认终止"）是对的。
真正的修复是让宿主的恢复能跑起来。

---

## 八、教训

**归因上游之前，先检查自己的转发层。**

我连续两轮犯同一类错：

- 上一轮：`INVALID_PREPARED_CALL`，我先怀疑宿主，实际是自己没分类
- 这一轮：`offloadImages` 丢失，我先怀疑宿主，实际是自己削掉了字段

**一个 adapter 的职责不只是"转发请求"，还包括"不破坏响应的语义"。**
宿主在 failure 里放结构化字段是有用途的，重建错误时按需保留，不能只留
`code` + `message`。

---

## 九、需要重启

`src/adapter.js` 和 `src/attempt.js` 是后端改动，**需要重启 DSH**。

重启后，那个卡住的会话应该能自动恢复：宿主会 offload 最旧的 10 张图，
然后重试成功。

> 如果会话已经很长（51 张图、42% 上下文），开新会话仍然更快。
