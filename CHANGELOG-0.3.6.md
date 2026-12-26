# 变更说明 — dsh-model-rotation 0.3.6

> **推理强度档位不再裁剪：API 声明哪些档位，菜单就列哪些。**
> **206 / 206 单元测试通过。**

---

## 一、问题

之前 `OFFERED_EFFORTS = ['off', 'high', 'max']` 把菜单收窄成
`默认 / 关闭 / high / max`。用户反馈：**有时候需要低推理等级（`low` / `medium` /
`minimal` / `xhigh`），菜单里找不到**。

截图里的推理等级配置正是这个问题：模型声明了 `off / low / medium / high` 等档位，
但插件只暴露了三档。

---

## 二、修复

`src/capability.js` 的 `reasoningOf()` 不再按白名单过滤档位：

```js
// 旧
const OFFERED_EFFORTS = Object.freeze(['off', 'high', 'max'])
...
if (!OFFERED_EFFORTS.includes(effort.id)) continue

// 新：保留每条路由声明的全部档位
```

- 菜单 = 链上所有路由声明档位的**并集**，按 `EFFORT_ORDER` 排序
  （`off` → `minimal` → `low` → `medium` → `high` → `xhigh` → `max`，未知 id 排最后）。
- `off` 的显示名固定为「关闭」。
- 仍然**不设 `defaultEffort`**，宿主自动加「默认」项。
- 派发前的 `routeSupportsEffort` 能力筛选不变：只把请求发到真正声明该档位的路由。
- `routeSupportsEffort` / `RETRYABLE_CODES` / 错误文案都不受影响。

---

## 三、实际效果

以用户 profile 里的声明为例：

| 路由 | 声明档位 | 菜单 |
|---|---|---|
| `trae2api-hub/DeepSeek-V4.1-Flash` | off, low, medium, high, max | 默认 / 关闭 / low / medium / high / max |
| `wb-proxy/deepseek-v4.1-flash` | low, high, max | 默认 / low / high / max |
| `wb-proxy/kimi-k3.1-pro` | off, low, medium, high, xhigh, max | 默认 / 关闭 / low / medium / high / xhigh / max |
| `wb-proxy/hy4flash-free` | high | 默认 / high |

低推理等级现在可以直接在模型选择器里选中。

---

## 四、测试

- `rotation.test.js` 更新 5 项断言：
  - 并集测试改为期望全部声明档位 `['off', 'low', 'medium', 'high', 'max']`；
  - 新增「七档词汇表保留 xhigh 顺序」测试；
  - `resolveModel` / `listModels` 期望完整声明词汇表；
  - 「只暴露路由声明的档位」测试改为验证不伪造未声明档位。
- 全量：**206 / 206 通过**（`rotation.test.js` 100 项）。

```powershell
cd 'D:\Deeseek_HARENSS\创建插件\dsh-model-rotation'
Get-ChildItem test -Filter '*.test.js' | ForEach-Object { node --test $_.FullName }
```

---

## 五、文件改动

| 文件 | 改动 |
|---|---|
| `src/capability.js` | 移除 `OFFERED_EFFORTS` 白名单；`reasoningOf` 保留全部声明档位；`EFFORT_ORDER` 加入 `xhigh` |
| `test/rotation.test.js` | 更新 5 项档位测试，新增 xhigh 顺序测试 |
| `README.md` | 3.5.2 节改为「菜单来自 API 声明本身」；测试数 206 |
| `package.json` | 版本 0.3.6 |
