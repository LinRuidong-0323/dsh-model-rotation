# 变更说明 — dsh-model-rotation 0.3.1

> **新功能：在模型选择器上直接显示当前实际使用的渠道和模型。**
> **182 / 182 单元测试通过，并用真实浏览器验证了槽位注册。**

---

## 一、需求

用户要求：

> 显示一下当前使用模型，比如 WB国内版（模型名称）

原来只有设置页的「最近命中」能看到，对话时必须切到设置页去查。而一条链有 4 条路由，
**正在用哪一条**恰恰是最需要随时看到的信息——尤其当第一条路由出问题、链已经降级到
第二条时。

---

## 二、挂载点选择

查了宿主的 Slot 树（`cordis_inspect_query` → `Slots.listSubTree`），找到
`conversation.input.model.label`：

> Non-interactive inline model label; selection controls remain owner-managed.

这是宿主在**模型名旁边**预留的只读位置。它的 ownerProps 提供了：

```ts
provider: Pick<ModelProviderGroup, 'id' | 'name'>  // 渠道 id 和显示名
model: ModelCatalogModel                            // 模型目录项
placement: 'trigger' | 'menu' | 'option'            // 渲染位置
selected: boolean                                   // 是否当前选中
```

正是需要的。

**没有用 `conversation.composer.dock`**（输入框下方）：那个位置会占用一整行，
而用户要的是一个紧跟模型名的轻量标签。

---

## 三、实现

### 3.1 徽标内容

```
日常主力  WB国内版 · deepseek-v4.1-flash
         └─ 渠道显示名 ─┘   └─ 实际模型 ─┘
```

数据来自插件的 `/state` 接口：

```js
diagnostics.lastHit[chainId] = { provider, model, at }
```

### 3.2 渠道显示名解析

`lastHit` 存的是 provider id（`wb-proxy`），但用户看到的是显示名（`WB国内版`）。
所以从 catalog 建立 id → name 映射，缓存 60 秒。

**映射失败时回退到原始 id**，而不是隐藏徽标——宁可显示 `wb-proxy` 也不要什么都不显示。

### 3.3 只在需要的地方显示

| 条件 | 行为 |
|---|---|
| 不是 `model-rotation` 路由 | 不显示（宿主的标签本来就对） |
| `placement !== 'trigger'` | 不显示（菜单每一行都重复就没意义了） |
| 不是当前选中 | 不显示 |
| 还没有任何请求记录 | 不显示 |
| 设置接口失败 | 不显示，且不抛错 |

**最后一条很重要**：徽标住在输入框里，一个异常会连带把输入框搞坏。

### 3.4 轮换后能自动更新

降级可能发生在会话中途。徽标每 5 秒刷新一次 `/state`，所以切换后几秒内就能看到
新的路由。5 秒是权衡：足够快以察觉一次切换，又足够慢到不产生负担。

---

## 四、验证

### 4.1 单元测试（新增 10 项）

```
单元测试   182 / 182
```

新增 `test/route-badge.test.js`（9 项）+ `client.test.js` 1 项：

| 测试 | 守住什么 |
|---|---|
| the badge shows the provider display name and model | 正确显示 `WB国内版 · deepseek-v4.1-flash` |
| the badge resolves the provider id to its catalog name | 显示名而不是 id |
| the badge falls back to the raw id when the catalog lacks the provider | 映射失败不隐藏 |
| the badge stays hidden for a non-rotation model | 普通模型不打扰 |
| the badge stays hidden in menu rows and options | 菜单不重复 |
| the badge stays hidden when the chain is not selected | 未选中不显示 |
| the badge stays hidden before any request has been served | 无数据不显示 |
| a failing settings API does not break the badge | 接口失败不影响输入框 |
| the badge carries a tooltip naming the exact route | 悬停看完整路由 |
| the route badge registers into the composer model label slot | 槽位注册正确 |

### 4.2 真实浏览器验证

用隔离实例（`iso-web`）启动真实 DSH 页面：

```
PASS  页面有模块加载器
PASS  插件样式已注入  — {"present":true,"hasBadgeRule":true}
PASS  样式含徽标规则
PASS  无未捕获的页面错误
```

样式注入成功说明**客户端模块加载并执行了 `apply()`**。

再用 Cordis Inspect 从宿主侧确认槽位占用：

```json
"occupants": [
  {
    "registrant": "WC",
    "id": "model-rotation-route",
    "priority": 0,
    "active": true
  }
]
```

**槽位已被本插件占用且 active。**

> **未能验证的部分**：徽标的实际视觉渲染。隔离 profile 没有配置任何 provider
> catalog，所以宿主的模型选择器本身不渲染，徽标没有附着点。这一点需要在你的
> 生产环境重启后目视确认。

---

## 五、需要重启

`client.js` 是**前端模块**改动。

检查结果：

```
生产进程启动 : 2026/12/6 11:14:47
client.js 改动: 2026/12/6 11:20:20   ← 晚于启动
```

**进程比代码旧，需要重启 DSH（或刷新页面）才会生效。**

重启后：对话输入框右下角、模型名「日常主力」旁边应出现
`WB国内版 · deepseek-v4.1-flash` 这样的灰色小字。

---

## 六、如果你想要别的样式

当前是紧跟模型名的灰色小字。备选方案：

| 方案 | 效果 | 改动 |
|---|---|---|
| **当前** | 模型名旁边一行小字 | 已完成 |
| 输入框下方常驻条 | 更醒目，但占一整行 | 改用 `conversation.composer.dock` |
| 带渠道颜色的小徽章 | 视觉区分度更高 | 需要给每个 provider 配色 |

告诉我你更想要哪种。
