# 交接文档 — 0.3.0，待重启生效

> 写于 2026-12-05 20:55
> **状态：0.2.6–0.2.11 已生效；0.3.0 新增推理强度选择，需重启。**

---

## 零、本轮新增：推理强度（默认 / high / max）

### 菜单为什么正好三项

用户要的是「默认 / high / max」。关键发现（读
`dsh-client-ui-model-selection/lib/client.js` 确认）：

```js
effortChoices = [
  ...(reasoning.defaultEffort === undefined
        ? [{ effort: undefined, label: "默认" }]   // ← 宿主自己加的
        : []),
  ...reasoning.efforts.map(e => ({ effort: e.id, label: e.name }))
]
```

**「默认」是宿主在 `defaultEffort` 缺失时自动插入的**，表示"不发送档位，由 provider
决定"。所以：

- **不要**伪造一个 id 叫 `default` 的档位——会把 `"default"` 发给 provider，没人认
- **不要**设 `defaultEffort`——宿主会去掉「默认」项并预选那一档
- 只要暴露 `high` 和 `max`，且不设 defaultEffort，菜单就是三项

### 只暴露 high / max

`OFFERED_EFFORTS = ['high', 'max']`（`src/capability.js`）。
provider 的五档先取并集，再过滤到这个白名单。

### 为什么是并集

链的不同路由档位不同（trae 5 档，wb 3 档）。宿主在遍历**之前**用这个列表校验请求，
取交集会让 `max` 选不到。取并集 + 派发前 `routeSupportsEffort` 筛选，把请求送到真正
支持它的路由。未声明档位的路由视为未知，放行。

### 修掉一个自己引入的 bug

第一版实现完，验证报 `FAIL 档位被转发下去 → undefined`。原因有两层：

1. `prepareCall` 只传了 `{provider, model}`，没传档位 → 宿主解析不出
2. 转发时 `prepared.config` 展开在 `requestBody` 之后，`reasoningEffort: undefined`
   把请求里的 `'max'` 覆盖掉了

**教训**：界面选了档位、日志不报错，但请求没带上。只有断言"下游收到了什么"才能发现。

详见 `CHANGELOG-0.3.0.md`。

---

## 一、链间是**故意**隔离的

```
选中 A（日常主力）   → 只在 A 内部逐条降级 → A 全失败才报错
选中 B（强推理模型） → 只在 B 内部逐条降级 → B 全失败才报错
```

**不要再把它"优化"成链间级联。** A 链全失败本身是用户需要知道的信号。

生产配置（用户自己维护）：

```
chain-1 "日常主力"    4 条：trae × DeepSeek-V4.1 → wb × deepseek-v4.1
                            → trae × GLM-5.3-Flash → wb × glm-5.3-flash
chain-2 "强推理模型"  2 条：trae × GLM-5.3 → wb × kimi-k2.8-preview
```

---

## 二、0.3.0 改了什么

| 文件 | 改动 |
|---|---|
| `src/capability.js` | 新增 `reasoningOf`、`routeSupportsEffort`；`OFFERED_EFFORTS` 白名单 |
| `src/adapter.js` | `#infoOf` 读 reasoning；`resolveModel`/`listModels` 暴露；派发前档位筛选；转发时带上档位 |
| `test/rotation.test.js` | +12 项推理测试 |
| `README.md` | 3.5.2 推理强度章节 |
| `CHANGELOG-0.3.0.md` | 新增 |
| `package.json` | 0.2.11 → 0.3.0 |

---

## 三、需要重启

`src/capability.js` 和 `src/adapter.js` 是后端改动，**需要重启 DSH**。

重启后：设置 → 模型 → 选「模型轮换 / 日常主力」，应出现强度下拉，
选项为 `默认 / high / max`。

---

## 四、验证状态

| 项 | 结果 |
|---|---|
| 单元测试 | **172 / 172** |
| 真实配置推理验证 | 14 / 14 |
| 降级修复 | 9 / 9 |
| 链间隔离 | 25 / 25 |
| 冷却与链完整性 | 14 / 14 |
| 视觉端到端 | 10 / 10 |

```powershell
cd 'D:\Deeseek_HARENSS\创建插件\_isolation'
node verify-real-reasoning.mjs    # 本轮新增，用真实 provider 声明
node verify-reasoning.mjs         # 合成场景
node verify-failover-fix.mjs
node verify-chain-isolation.mjs
node verify-cooldown-chain.mjs
node verify-vision-e2e.mjs
```

---

## 五、踩过的坑

### 5.1 PowerShell 会毁掉 UTF-8 文件

`Get-Content -Raw | Set-Content -Encoding utf8` 会按 GBK 读、按 UTF-8 写，中文全变乱码。
**批量改文本只能用 `edit`/`write` 工具**。

### 5.2 查数据必须看时间

曾用 11-16/17 的旧会话断定"trae 不上报 token 用量"，实际 11-18 就修好了。
**看历史数据先看时间戳。**

### 5.3 复现要用真实契约

复现 `INVALID_PREPARED_CALL` 时，前三版假 registry 都太宽容，复现不出来。
必须模拟宿主真实行为：**默认值 materialization** 和**一次性派发守卫**。

### 5.4 主题令牌要在卡片元素上读

`document.documentElement` 上读 `--dsw-alias-*` 全是空，令牌定义在内层作用域。



