# 变更说明 — dsh-model-rotation 0.3.0

> **新功能：模型轮换支持选择推理强度，菜单为「默认 / high / max」。**
> **172 / 172 单元测试通过，并用真实 provider 配置验证。**

---

## 一、之前为什么没有

插件从来没有在 `resolveModel` 里返回 `reasoning` 字段。宿主的模型选择器只在模型
声明了推理档位时才显示强度下拉，所以整条链在界面上就是"没有推理强度"。

代码里那行注释其实已经写对了方向：

> Reasoning levels are a vocabulary rather than a capacity, so they are not
> intersected here — each attempt resolves its own route's levels.

想法是对的，但**没有实现**：`resolveModel` 直接没带这个字段。

---

## 二、菜单为什么是三项

你要求的是「默认 / high / max」。这里有个关键发现，读宿主源码
（`dsh-client-ui-model-selection`）确认的：

```js
effortChoices = [
  ...(reasoning.defaultEffort === undefined
        ? [{ effort: undefined, label: "默认" }]   // ← 宿主自己加的
        : []),
  ...reasoning.efforts.map(e => ({ effort: e.id, label: e.name }))
]
```

**「默认」不是插件要伪造的档位。** 宿主在 `defaultEffort` 缺失时会自动在最前面插入
一个 `effort: undefined` 的条目——选中它表示"不指定档位，由 provider 自己决定"。

所以正确做法是：

| 做法 | 结果 |
|---|---|
| 伪造一个 id 叫 `default` 的档位 | 会把 `"default"` 这个字符串发给 provider，而没有任何 provider 认这个 id |
| **不设 `defaultEffort`** | **宿主自动加「默认」，且真的不发送档位** |

我选了后者。

---

## 三、档位收窄：只暴露 high 和 max

你的 provider 实际声明五档（`off/low/medium/high/max`），但全部暴露会让菜单变长而不
增加有效选择。插件现在只保留两档：

```js
const OFFERED_EFFORTS = Object.freeze(['high', 'max'])
```

- `high` —— provider 的默认强度，显式列出，方便从 `max` 切回
- `max` —— 路由能给出的最深推理

`off/low/medium` 被过滤掉。这个过滤是**在并集之后**做的，所以不会因为某条路由缺少
`max` 就把 `max` 从菜单里删掉。

---

## 四、设计难点：每条路由的档位不一样

你配置里的真实情况：

| 模型 | 声明的档位 |
|---|---|
| `trae2api-hub/DeepSeek-V4.1-Flash` | off, low, medium, high, max |
| `trae2api-hub/GLM-5.3-Flash` | off, low, medium, high, max |
| `wb-proxy/deepseek-v4.1-flash` | low, high, max |
| `wb-proxy/glm-5.3-flash` | low, high, max |
| `wb-proxy/kimi-k2.8-preview` | 未声明 |

一条链在界面上是**一个模型**，只能给一个档位列表。取交集会让链只剩 `high`
（因为有的路由没有 `max`）；**取并集**才能让 `max` 可用，再由派发前的能力筛选
把请求送到真正支持它的路由。

**采用并集 + 派发前筛选。**

---

## 五、实现

### 5.1 新增两个纯函数（`src/capability.js`）

| 函数 | 职责 |
|---|---|
| `reasoningOf(infos)` | 合并各路由档位 → 过滤到 high/max → 排序；不设 `defaultEffort` |
| `routeSupportsEffort(info, requested)` | 判断一条路由能否接这个档位 |

### 5.2 派发前筛选

```js
const effortVerdict = routeSupportsEffort(info, options?.reasoningEffort)
if (!effortVerdict.ok) {
  skipped.push({ route, reason: effortVerdict.reason })
  continue
}
```

没有这道筛选，并集就是假的：用户选 `max`，请求被发给一条只支持 `high` 的路由，
然后在上游报错。

**未声明档位的路由视为"未知"，照常放行**——和图像、窗口的处理保持一致。

---

## 六、修掉一个自己引入的 bug：档位没有转发下去

第一版实现完，验证脚本报了 `FAIL 档位被转发下去 → undefined`。

转发时的展开顺序：

```js
const forwarded = {
  ...requestBody,        // reasoningEffort: 'max'
  ...(prepared.config),  // reasoningEffort: undefined  ← 覆盖掉了
  provider, model,
}
```

而 `prepared.config` 里为什么是 `undefined`？因为插件调用 `prepareCall` 时**只传了
provider 和 model，没传档位**，宿主自然解析不出档位。

两处都要修：

1. `prepareCall({ provider, model, reasoningEffort })` —— 让宿主解析并校验
2. 转发时若 `prepared.config` 没回填，回落到请求自带的档位

**教训**：界面上选了档位、日志里也不报错，但实际请求没带上。只有断言"下游真的收到了
什么"才能发现。

---

## 七、验证

### 7.1 单元测试（新增 12 项）

```
单元测试   172 / 172
```

覆盖：只留 high/max、并集、排序、**不设 defaultEffort**、无可用档位时返回 undefined、
`resolveModel`/`listModels` 一致、档位筛选、转发、全不支持时报错。

### 7.2 真实配置验证

```
node _isolation/verify-real-reasoning.mjs
```

用你 profile 里真实的 `reasoningEfforts` 声明跑完整链路：

```
链声明的档位: high, max
宿主菜单: 默认 / high / max
档位 "high" 落到支持它的路由  → trae2api-hub/DeepSeek-V4.1-Flash  effort=high
档位 "max"  落到支持它的路由  → trae2api-hub/DeepSeek-V4.1-Flash  effort=max
"默认" 不发送档位              → undefined
```

两条链全部通过。

---

## 八、需要重启

`src/capability.js` 和 `src/adapter.js` 是后端改动，**需要重启 DSH**。

重启后：设置 → 模型 → 选「模型轮换 / 日常主力」，应出现推理强度下拉，
选项为 `默认 / high / max`。

> 如果某条链的所有路由都不声明 `high` 或 `max`，那条链不会出现强度下拉——
> 这是正确的：没有可选项时不该显示一个空菜单。
