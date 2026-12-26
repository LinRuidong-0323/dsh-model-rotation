# 变更说明 — dsh-model-rotation 0.3.5

> **把本地网关的 503「账号池无可用账号」识别成明确的中文提示，
> 并把插件的报错文案统一改成中文。**
> **205 / 205 单元测试通过（新增 11 项 `test/messages.test.js`）。**

---

## 一、问题

会话里出现这样一条报错：

```
本轮运行失败  every route in chain "chain-3" failed —
             trae2api-hub/DeepSeek-V4.1-Flash-1214: SERVER;
             trae2api-hub/GLM-5.3-Flash: SERVER
```

用户看不出 `SERVER` 是什么。实际原因是本地 Trae 网关返回：

```json
503 {"message":"no CN account available","type":"server_error","code":503}
```

宿主把 503 映射成 `SERVER` 错误码，插件又把每个路由的失败只打印成
`provider/model: CODE`，于是真正的原因（账号池里没有可用账号）完全丢失。
其他错误提示（超时、断流、跳过原因等）也都是英文。

---

## 二、真实数据里网关会返回什么

从本机会话日志里提取到的真实失败记录：

| 网关 | HTTP | 响应 message | 宿主错误码 |
|---|---|---|---|
| Trae | 503 | `no CN account available` | `SERVER` |
| Trae | 503 | `no usable account for realm 'cn': every candidate is disabled, cooling down, expired, out of upstream quota or parked by a local limit；各账号：…` | `SERVER` |
| WorkBuddy | 503 | `reserve_credits_exhausted: Local balance floor exhausted` | `SERVER` |
| WorkBuddy | 503 | `no usable account - add or enable one at the dashboard (/)` | `SERVER` |
| WorkBuddy | 503 | `no healthy account available in pool; check /status or retry later` | `SERVER` |

宿主在 `failure.message` 里保留的是完整形态：

```
503: {"message":"no CN account available","type":"server_error","code":503}
```

所以识别时先剥掉 `503: ` 前缀并解析 JSON，再取 `message` 字段。

---

## 三、修复

### 3.1 新增 `src/messages.js`

- `FAILURE_LABELS`：宿主 `LLM_FAILURE_CODES` 的中文短标签
  （`TRANSPORT` → 网络连接失败，`TIMEOUT` → 请求超时，…）。
- `gatewayHint(provider, message)`：识别网关 503 响应体里的
  `no CN account available` / `no usable account` / `no healthy account available` /
  `reserve_credits_exhausted`，按 provider 前缀给出网关名
  （`trae*` → 本地 Trae 网关，`wb*` → 本地 WorkBuddy 网关）。
- `describeFailure(code, message, provider)`：全链失败摘要里每个路由的短描述。
- `formatFailure(code, message, provider)`：会话里终止错误的完整消息。

### 3.2 错误码保持不变

只改 `message`，**不改 `failure.code`**。这一点是刻意的：

- `SERVER` 仍在 `RETRYABLE_CODES` 里，链会继续尝试下一个路由；
- 冷却、请求日志、宿主 `dsh-llm-retry` 的策略判断都依赖错误码；
- 如果把 503 改成自定义错误码，未知码默认终止，链会在第一条路由上停下。

验证（`_isolation/verify-chinese-messages.mjs`）：第一条路由返回 Trae 503、
第二条路由正常时，第二条照常回答（`terminal kind: stop`），降级没有受影响。

### 3.3 改后的实际输出

全链都是 Trae 503：

```
轮换链「chain-x」全部路由均失败：trae2api-hub/DeepSeek-V4.1-Flash-1214：本地 Trae 网关账号池暂无可用账号（全部冷却中、已停用或额度耗尽）；trae2api-hub/GLM-5.3-Flash：本地 Trae 网关账号池暂无可用账号（全部冷却中、已停用或额度耗尽）
```

WorkBuddy 余额保护线：

```
轮换链「chain-x」全部路由均失败：wb-proxy/glm-5.3-flash：本地 WorkBuddy 网关触发余额保护线（账号余额低于保留值，暂不派发）
```

普通网络错误：

```
轮换链「chain-x」全部路由均失败：wb-proxy/deepseek-v4.1-flash：网络连接失败
```

### 3.4 其他中文化

| 位置 | 原文 | 现在 |
|---|---|---|
| 全链失败摘要 | `every route in chain "x" failed — …` | `轮换链「x」全部路由均失败：…` |
| 跳过原因 | `p2/b: skipped (route cannot accept images)` | `p2/b：已跳过（该路由不支持图片输入）` |
| 未知链 | `unknown rotation chain "x"` | `未知轮换链「x」` |
| 空链 | `rotation chain "x" has no routes` | `轮换链「x」没有配置任何路由` |
| 超时 | `no progress for 90000ms` | `超过 90000ms 没有收到新内容` |
| 空响应 | `route produced no output` | `路由没有返回任何内容` |
| 断流 | `stream ended without a finish reason` | `响应流提前结束，没有收到结束标记` |
| 设置读取失败 | `settings file is unreadable; using defaults (…)` | `设置文件无法读取，已使用默认配置（…）` |
| 设置卡片 | `Save failed` / `state 500` / `Chain N` | `保存失败` / `HTTP 500` / `轮换链 N` |
| 宿主日志 | `served by … in …ms` 等 | 中文 |

**上游原文仍保留在非网关失败的消息里**（`中文标签：原文`），排查时不会丢信息；
网关 503 的原文被中文说明替代，但 `failure.code` 和请求日志里的错误码不变。

---

## 四、测试

- 新增 `test/messages.test.js` 11 项：Trae 503 识别、WorkBuddy 网关名、
  `no usable account` 详情、余额保护线、`no healthy account`、无关消息不误判、
  `formatFailure` / `describeFailure` 行为、未知码回退、错误码标签完整性。
- 更新 `test/rotation.test.js` 里 8 处断言英文文案的测试为中文断言。
- 全量：**205 / 205 通过**。

```powershell
cd 'D:\Deeseek_HARENSS\创建插件\dsh-model-rotation'
Get-ChildItem test -Filter '*.test.js' | ForEach-Object { node --test $_.FullName }
```

---

## 五、随 0.3.5 一并提交的上一轮改动

工作区里还有上一轮（12-15）已实现但尚未提交的改动，本次一起发布：

- **推理强度新增「关闭」**：`OFFERED_EFFORTS = ['off', 'high', 'max']`，菜单为
  `默认 / 关闭 / high / max`；`off` 的显示名固定为「关闭」。
- **没有 reasoning 元数据的路由对显式档位判不支持并跳过**：宿主对
  `reasoning === undefined` 的模型会直接抛 `UNSUPPORTED_REASONING_EFFORT`，
  不降档也不改写；跳过它才能让链走到真正支持该档位的路由。
  `resolveModelInfo` 完全拿不到元数据（`info === undefined`）时仍视为兼容。
- **`UNSUPPORTED_REASONING_EFFORT` 列入 `RETRYABLE_CODES`**：派发前被拒时继续
  尝试后续路由。
- `README.md` 3.5.2 节与相关测试同步更新（`rotation.test.js` 由 95 项增至 99 项）。

---

## 六、文件改动

| 文件 | 改动 |
|---|---|
| `src/messages.js` | 新增：错误码中文标签、网关 503 识别、消息格式化 |
| `src/adapter.js` | 摘要/终止错误改用 `messages.js`；日志中文化 |
| `src/attempt.js` | 空响应/断流/超时/兜底描述中文化 |
| `src/capability.js` | 跳过原因中文化 |
| `src/config.js`、`src/http.js`、`src/request-log.js`、`index.js` | 日志文案中文化 |
| `client.js` | 新增 `loadFailed`、`chainDefault` 文案；默认链名中文化 |
| `test/messages.test.js` | 新增 11 项测试 |
| `test/rotation.test.js` | 更新 8 处文案断言 |
| `README.md` | 版本、测试数、3.6.1 节中文错误提示 |
