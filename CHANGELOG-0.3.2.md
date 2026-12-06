# 变更说明 — dsh-model-rotation 0.3.2

> **修 0.3.1 引入的三个 bug，其中一个是严重回归：模型选择菜单变空白。**
> **185 / 185 单元测试通过。**

---

## 一、0.3.1 出了什么问题

用户反馈两点：

1. 徽标有小字，但显示 `trae2api-hub · DeepSeek-V4.1-Flash`，
   **不是**描述的 `Trae国内版 · DeepSeek-V4.1-Flash`
2. **模型选择界面整个变空白了**

第 2 点是我造成的严重回归。三个 bug 都出在 0.3.1 新加的 `RouteBadge`。

---

## 二、Bug 1（严重）：Hooks 顺序违规，菜单空白

### 原因

```js
function RouteBadge(props) {
  if (placement !== 'trigger' || owner.selected !== true) return null   // ← 提前返回
  if (provider.id !== 'model-rotation') return null

  const [hit, setHit] = React.useState(null)   // ← hook 在返回之后
  React.useEffect(...)
}
```

宿主会在**同一个 slot** 里用不同 props 多次渲染这个组件：
输入框 trigger、下拉菜单每一行、菜单选项。

- 第一次渲染（trigger）→ 走完两个 hook
- 第二次渲染（menu）→ 提前返回，**hook 少调用两个**

React 检测到 hook 数量变化就抛错。而这个组件住在模型控件里，抛错直接把
**整个模型菜单**变成空白。

### 修复

把所有 hook 移到提前返回**之前**，用变量决定显示什么：

```js
const [hit, setHit] = React.useState(null)
const wanted = placement === 'trigger' && owner.selected === true && provider.id === 'model-rotation'

React.useEffect(() => {
  if (!wanted) return undefined
  ...
}, [wanted, model.id])

if (!wanted) return null
if (hit === null) return null
```

**这是 React 的基本规则**：hooks 必须在每次渲染时以相同顺序调用。我写的时候把
"提前返回省事"放在了规则前面。

### 回归测试

```
test('rendering every placement in sequence does not throw')
```

按 `menu → trigger → option → menu → trigger` 的顺序连续渲染，断言不抛错。
这个测试在修复前会失败。

---

## 三、Bug 2：渠道名永远解析不出来

### 原因

```js
let catalogCache = { at: 0, byId: {} }

function catalogName(providerId) {
  if (Date.now() - catalogCache.at > 60_000) return undefined   // ← 逻辑写反
  return catalogCache.byId[providerId]
}
```

`at` 初始是 `0`，所以 `Date.now() - 0 > 60000` **恒为真**。
`catalogName` 永远返回 `undefined`，徽标永远回退到原始 id `trae2api-hub`。

**把"从未加载"当成了"已过期"。**

### 修复

```js
if (catalogCache.at !== 0 && Date.now() - catalogCache.at > 60_000) return undefined
```

### 回归测试

```
test('the provider name resolves on the very first render')
```

断言首次渲染就得到 `Trae国内版`，且不包含 `trae2api-hub`。

---

## 四、Bug 3：catalog 缓存可能在启动时为空

### 原因

原实现在 `apply()` 里调用一次 `primeCatalog()`。如果那一刻宿主的 catalog 还没加载好，
缓存就一直是空的，整个会话都显示原始 id。

### 修复

删掉一次性的 `primeCatalog()`，改由徽标**每次轮询 `/state` 时顺带刷新**缓存：

```js
const byId = {}
for (const group of next?.catalog ?? []) byId[group.id] = group.name
if (Object.keys(byId).length > 0) catalogCache = { at: Date.now(), byId }
```

这样 catalog 什么时候就绪，徽标什么时候就能显示正确的名字。

---

## 五、验证

```
单元测试   185 / 185
```

`test/route-badge.test.js` 从 9 项增加到 12 项，新增的三项正好对应三个 bug：

| 测试 | 守住什么 |
|---|---|
| rendering every placement in sequence does not throw | Bug 1：hooks 顺序 |
| the provider name resolves on the very first render | Bug 2：缓存新鲜度 |
| the badge picks up a catalog that loads after mount | Bug 3：延迟加载 |

---

## 六、需要重启

`client.js` 是前端模块，**刷新页面或重启 DSH** 后生效。

重启后输入框右下角应显示：

```
日常主力  Trae国内版 · DeepSeek-V4.1-Flash
```

**并且模型选择菜单必须恢复正常。**

---

## 七、我的失误

这三个 bug 有一个共同点：**它们都在离线测试的盲区里**。

0.3.1 的 9 项测试全部通过，但都只测了单次渲染、单次调用。没有测：

- 同一组件用不同 props 交替渲染（Bug 1）
- 缓存为空时的首次调用（Bug 2）
- 依赖延迟到达（Bug 3）

而这三个恰好都是"**时序**"问题。单点测试测不出时序问题——这需要按真实调用顺序
驱动组件，而不是一次一次独立调用。

新增的三个测试就是按真实顺序驱动的。以后给这个组件加功能，这三个测试会守住。
