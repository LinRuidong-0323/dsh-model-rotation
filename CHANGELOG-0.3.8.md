# 变更说明 — dsh-model-rotation 0.3.8

> **修一个数据损坏事故：一次保存把所有链名写成了 `????`，模型选择器整组变问号。
> 现已恢复数据，并加了防再犯的双保险。**
> **211 / 211 单元测试通过（新增 `test/http.test.js` 4 项）。**

---

## 一、症状

模型选择器里「模型轮换」组显示：

```
????
MiniMax-M3.1-Flash????
deepseek-v4.1-flash????
GLM-5.3-Flash????
Kimi K3.1 pro????
```

`settings.json` 里的链名全部变成了字面问号（0x3F）——不是显示问题，
是文件里的数据真的坏了。

---

## 二、根因

某个保存请求的 body 被按 GBK 解码（推测：POST 未带 `charset=utf-8`，
中间层用了平台代码页）。`免费模型` → `????`。服务端 `JSON.parse` 通过
（问号是合法 JSON 字符串），`normalizeSettings` 不校验内容，于是乱码原样落盘。

之前用 PowerShell 手工改配置时也碰到过同一类坑（GBK 解码 / UTF-8 编码），
这次换了个入口又犯了一次。

---

## 三、数据恢复

`_isolation/repair-chain-names.mjs`：把 5 个链名从已知值恢复
（chain-4 免费模型 / chain-8 MiniMax / chain-9 deepseek / chain-10 GLM / chain-5 Kimi），
并清掉一个损坏的 `??` 备注。原子写 + 回读校验，live API 已确认返回正确名称。

---

## 四、防再犯（双保险）

### 4.1 服务端拒收乱码（`src/http.js`）

`/save` 解析 body 后扫描用户编写的字段（链名、路由备注）：
出现 **连续两个及以上的 `?`** 即判为乱码（GBK 解码把每个不可映射字符换成恰好一个
`?`，`免费模型` → `????` 是一串，不会是单个），返回 400：

```
检测到乱码（4 处 "？"）：请求体编码不是 UTF-8，已拒绝保存以保护现有配置
```

单个 `?`（正常标点）不受影响。只扫用户编写的字段，误报可能性极低。

### 4.2 客户端显式声明编码（`client.js`）

保存请求的 `content-type` 从 `application/json` 改为
`application/json; charset=utf-8`，编码链路端到端显式。

---

## 五、测试

新增 `test/http.test.js` 4 项：

1. GBK 乱码 body 被拒收（400，且不落盘）
2. 乱码备注同样被拒
3. 正常中文 body 照常保存
4. 单个 `?` 标点不误判

全量 **211 / 211 通过**。

---

## 六、文件改动

| 文件 | 改动 |
|---|---|
| `src/http.js` | `findMojibake` 检查 + 400 拒收 |
| `client.js` | `content-type` 加 `charset=utf-8` |
| `test/http.test.js` | 新增 4 项 |
| `package.json` | 版本 0.3.8 |
| `_isolation/repair-chain-names.mjs` | 一次性数据修复脚本（留档） |

---

## 七、生效

- **数据已恢复**：live API 返回正确链名，无需重启。
- **防再犯代码**：需重启 DSH 加载 0.3.8。加载前若再发生同类保存，乱码仍会落盘
  （但已知正确链名，可再跑修复脚本）。
