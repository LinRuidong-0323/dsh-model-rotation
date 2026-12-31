# 变更说明 — dsh-model-rotation 0.3.7

> **AUTH 改为可降级：一个网关的 key 失效不再挡住链上的其他渠道。**
> **207 / 207 单元测试通过。**

---

## 一、问题

chain-5（Kimi K3.1 pro自动轮换）配置：

```
aiwork/kimi-k3 → wb-proxy/kimi-k3.1-pro → wb-init/kimi-k3.1-pro
```

`aiwork` 的 key 失效，请求日志显示：

```
17:58:42 failed AUTH aiwork/kimi-k3  tried=aiwork/kimi-k3=AUTH
17:59:23 failed AUTH aiwork/kimi-k3  tried=aiwork/kimi-k3=AUTH
```

`tried` 只有一条——链在第一条路由上就停了，后两条完全健康的 WorkBuddy 路由
根本没被尝试。用户问"不应该是轮换吗"。

---

## 二、根因

`AUTH` 在 `TERMINAL_CODES` 里。原设计理由："key 失效在每条路由上都会同样失败，
降级只会让用户多看几次同样的错误。"

**这个假设只在同一 provider 内成立。** 实际链路是跨渠道混合的：

```
aiwork       ← 第三方中转，独立 key（已失效）
wb-proxy     ← WorkBuddy 网关，完全独立的凭据（健康）
wb-init      ← WB 国际版，独立凭据（健康）
```

一个网关的 key 失效不代表别的网关也失效。终止 AUTH 让一个坏 key 扣下整条链。

---

## 三、修复

`src/chain.js`：`AUTH` 从 `TERMINAL_CODES` 移入 `RETRYABLE_CODES`。

- AUTH 失败的路由**进入冷却**（同其他可降级码：基础 15s、×2 增长、上限 10min），
  死路由每轮只多花一次快速失败（实测约 0.8–1.1s），不会循环。
- `INVALID_REQUEST` 等真正的请求形状错误仍保持终止——它们在每条路由上确实
  都会同样失败。
- 链间隔离、提交语义、请求日志、中文文案都不受影响。

同时（配置侧）：已通过设置 API 把失效的 `aiwork/kimi-k3` 从 chain-5 删除，
chain-5 现在是 `wb-proxy/kimi-k3.1-pro → wb-init/kimi-k3.1-pro`。

---

## 四、测试

- `rotation.test.js`：原"AUTH 终止整条链"测试拆为两项——
  AUTH 降级到健康兄弟路由（并验证冷却）、`INVALID_REQUEST` 仍终止。
- `retry-boundary.test.js`：同遍历内 AUTH 降级（`calls = ['p1/a', 'p2/b']`），
  且 p1 进入冷却。
- `cooldown.test.js`：AUTH 触发冷却（原"不触发"断言反转）。
- 全量：**207 / 207 通过**（rotation 101 项）。

---

## 五、生效

代码改动需**重启 DSH** 加载（版本 0.3.7）。chain-5 的路由删除已即时生效
（设置 API 写入，无需重启）。

---

## 六、文件改动

| 文件 | 改动 |
|---|---|
| `src/chain.js` | `AUTH` 移入 `RETRYABLE_CODES` |
| `test/rotation.test.js` | AUTH 降级 + INVALID_REQUEST 终止两项测试 |
| `test/retry-boundary.test.js` | 同遍历 AUTH 降级 + 冷却 |
| `test/cooldown.test.js` | AUTH 触发冷却 |
| `README.md` | 3.6/3.8 节更新；测试数 207 |
| `package.json` | 版本 0.3.7 |
