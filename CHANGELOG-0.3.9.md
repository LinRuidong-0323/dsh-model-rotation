# 变更说明 — dsh-model-rotation 0.3.9

> **网关返回「模型不可用」（upstream 11102）不再终止整条链，改降级到下一条路由。**
> **213 / 213 单元测试通过。**

---

## 一、症状

会话「dsh-视频-W5素材创作6」连续三轮失败：

```
本轮运行失败  请求参数无效：upstream 400: {"code":11102,
             "msg":"model [deepseek-v4.1-flash-paid] service info not found", ...}
             INVALID_REQUEST
```

chain-9 的配置：

```
wb-init/deepseek-v4.1-flash → wb-proxy/deepseek-v4.1-flash →
wb-init/deepseek-v4.1-flash-paid → wb-proxy/deepseek-v4.1-flash-paid → trae2api-hub/…
```

会话日志（seq 5055）显示 `tried` 只有一条——链在
`wb-init/deepseek-v4.1-flash-paid` 上就停了，后面健康路由没被尝试。
而同一个会话**下一个 turn**（seq 5067 起）由 chain-9 正常回答
（`wb-init/deepseek-v4.1-flash`）：请求本身没问题。

---

## 二、根因

网关对"该账号调不了这个模型"回 **HTTP 400**，宿主把它映射成
`INVALID_REQUEST`，插件把它当**终止码**。

"请求形状坏了"这个假设对真正的形状错误成立（坏工具 schema、坏采样参数——
每条路由都会同样失败），但 11102 不是：它说的是**这条路由没接这个模型**，
是路由的属性，不是对话的属性。兄弟路由声明了同一个模型，完全可以接。

---

## 三、修复

`src/chain.js` 的 `shouldFailover(code, message)` 现在接收失败消息：
`INVALID_REQUEST` 且消息命中"模型不可用"特征（`11102` /
`service info not found` / `当前模型不可用` / `Model unavailable`）时降级，
其余 `INVALID_REQUEST` 保持终止。

- 命中的路由进冷却（同其他可降级码），死路由每轮只多一次快速失败。
- 降级失败消息由 `messages.js` 中文呈现。
- 验证分类行为：`11102` → `true`；schema 错误 → `false`；无消息 → `false`；
  `AUTH`/`SERVER` → `true`；`ABORTED` → `false`。

`src/adapter.js` 三处调用点（准备失败、派发失败、流失败）都把
`outcome.message` / `describe(error)` 传入。

---

## 四、测试

`rotation.test.js` 新增 2 项：

1. **11102 降级**：第一条路由返回 400+11102，第二条健康路由回答
   （`calls = ['p1/a','p2/b']`），且 p1 进入冷却。
2. **真形状错误仍终止**：schema 错误、无消息都不降级；11102 降级。

全量 **213 / 213 通过**（rotation 103 项）。

---

## 五、生效

代码改动需**重启 DSH** 加载 0.3.9。加载前若再撞 11102，链仍会在该路由停下
（点「继续」通常能过——下一轮链头变了或网关恢复了）。

---

## 六、文件改动

| 文件 | 改动 |
|---|---|
| `src/chain.js` | `shouldFailover(code, message)`；`MODEL_UNAVAILABLE_PATTERN` |
| `src/adapter.js` | 三处调用点传入失败消息 |
| `test/rotation.test.js` | 新增 2 项 |
| `README.md` | 测试数 213 |
| `package.json` | 版本 0.3.9 |
