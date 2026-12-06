# 变更说明 — dsh-model-rotation 0.3.3

> **修 0.3.2 没修干净的问题：模型菜单仍然空白。**
> **186 / 186 单元测试通过。**

---

## 一、0.3.2 修了什么，漏了什么

0.3.2 修了 hooks 顺序（那确实是个真 bug），但**菜单还是空白**。

用户的原话很关键：

> 虽然是空白的，但是鼠标移动过去还是可以看到和选择模型的

**hover 能看到**说明元素存在、可交互，只是**文字没有渲染**。这不是崩溃，是内容被吞掉了。

---

## 二、真正的根因：宿主不会为 `null` 回退

读了宿主的 `SlotOutlet`（`dsh-client-ui-renderer/lib/client.js`）：

```js
if (spec.kind === 'single') {
  const entry = host.entriesOfSlot(slotKey)[0]
  if (!entry) return fallback ?? null          // ← 只有"没有占用者"才回退
  return guarded(entry, entryKeyOf(entry))     // ← 有占用者就直接渲染
}
```

**关键区别**：

| 情况 | 宿主行为 |
|---|---|
| 槽位**没有**占用者 | 渲染 `fallback`（宿主自己的模型名） |
| 槽位**有**占用者，但返回 `null` | 渲染 `null`，**不回退** |

所以只要我的组件注册了，宿主就把这一格完全交给我。我返回 `null` = **这一格空白**。

这解释了所有现象：
- 菜单空白 ✅（我返回了 null）
- hover 能选中 ✅（DOM 元素还在，只是没内容）

---

## 三、修复

**每一处不显示徽标的分支，都返回宿主原本要显示的模型名，而不是 `null`。**

```js
const defaultLabel = typeof model.name === 'string' && model.name !== '' ? model.name : model.id

if (!wanted) return defaultLabel
if (hit === null) return defaultLabel
// 只有真正的徽标才返回自定义元素
return h('span', { className: 'dshMr-badge', ... }, label + ' · ' + hit.model)
```

`model.id` 是兜底：万一 catalog 条目没有显示名，至少显示 `chain-1` 而不是空白。

---

## 四、为什么 0.3.1 和 0.3.2 都没发现

两轮测试都断言 `assert.equal(tree, null)`——**"不显示"被我定义成了 `null`**。

这个断言本身就是错的：它把「不该显示徽标」和「这一格应该空白」混为一谈。
真实需求是「不该显示徽标时，显示宿主的默认文字」。

**测试和实现犯了同一个错，所以测试永远通过。**

修复后的断言改成检查默认文字：

```js
assert.equal(tree, '日常主力')
```

---

## 五、新增/修正的测试

`test/route-badge.test.js` 13 项：

| 测试 | 断言 |
|---|---|
| a non-rotation model gets the host default caption, not a blank cell | 返回 `日常主力` |
| menu rows and options show the plain model name | 菜单行返回 `日常主力` |
| an unselected chain shows the plain model name | 未选中返回 `日常主力` |
| no request yet means the plain model name | 无记录返回 `日常主力` |
| a failing settings API falls back to the model name | 接口失败返回 `日常主力` |
| the default caption survives a model without a name | 无显示名时返回 `model.id` |

**这 6 项在修复前会全部失败**（它们断言 `null`）。

---

## 六、教训

一个组件"接管"了槽位，就**必须承担那个槽位原本的职责**。

我把它当成"可选装饰"——需要时显示，不需要时什么都不做。但 `single` 槽位的语义是
**替换**，不是**叠加**。不显示我的东西时，我得把宿主原来的东西还回去。

这条规则应该写进任何 slot 插件的检查清单：

> 注册到 `single` 槽位后，组件的**每一个**返回路径都必须产出可见内容，
> 除非你确定宿主有 fallback 机制（本宿主没有）。

---

## 七、需要重启

`client.js` 是前端改动，**刷新页面或重启 DSH** 后生效。

重启后：
- 模型菜单**恢复正常**，能看到每个模型名
- 输入框右下角显示 `日常主力  Trae国内版 · DeepSeek-V4.1-Flash`
