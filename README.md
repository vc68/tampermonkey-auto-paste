# 一键自动粘贴 (Auto Paste to Input)

一个油猴（Tampermonkey）脚本：页面右下角会有一个悬浮的 📋 按钮，点一下就会**自动找到当前页面最合适的输入框，并把剪贴板内容粘进去**——不需要先点输入框，一次点击搞定。

兼容 React / Vue 等现代框架，也支持富文本编辑器（Quill、ProseMirror、微信读书等）。

---

## 一键安装

前提：浏览器已安装 **Tampermonkey** 扩展。
（[Chrome 版](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) / [Edge 版](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd)）

安装好 Tampermonkey 后，**点下面这个链接**，Tampermonkey 会自动弹出安装页面，点「安装」即可：

### 👉 [点此一键安装脚本](https://raw.githubusercontent.com/vc68/tampermonkey-auto-paste/main/%E4%B8%80%E9%94%AE%E8%87%AA%E5%8A%A8%E7%B2%98%E8%B4%B4.user.js)

> 仓库已设为公开，raw 链接可匿名访问，点上面的链接即可直接安装。

### 手动导入（备用方式）

1. 打开仓库里的 [`一键自动粘贴.user.js`](./一键自动粘贴.user.js)
2. 点右上角 **Raw** 按钮，全选复制全部代码
3. 打开 Tampermonkey 面板 → **添加新脚本**
4. 全选粘贴覆盖编辑器里的模板内容 → **Ctrl+S** 保存

---

## 怎么用

| 操作 | 效果 |
|---|---|
| **单击** 📋 按钮 | 自动找输入框并粘贴剪贴板文本 |
| **拖动** 📋 按钮 | 移到任意位置（位置会自动记住，刷新后仍在） |
| **右键** 📋 按钮 | 打开菜单：隐藏/显示、加/移出黑名单、重置位置 |

粘贴成功会弹一个绿色的 `✓ 已粘贴` 提示；失败会给出具体原因（剪贴板为空 / 无权限 / 找不到输入框）。

---

## 右键菜单功能

| 菜单项 | 说明 |
|---|---|
| 隐藏 / 显示悬浮按钮 | 藏起来不挡视线，设置会记住 |
| 将当前站点加入 / 移出黑名单 | 加入后该站点不再出现按钮，刷新生效 |
| 重置按钮位置 | 按钮跑到奇怪的地方时用这个 |
| 清空黑名单 | 一次清掉所有已屏蔽的站点 |

黑名单支持通配符，例如 `*.example.com` 会屏蔽 example.com 的所有子域名。

---

## 找输入框的优先级

脚本按下面的顺序挑目标，命中就停：

1. **最近一次获得过焦点的输入框**（还在页面上且可见）
2. **当前正在聚焦的输入框**
3. **全局扫描 + 打分**：textarea > 富文本编辑器 > text 类 input；同时考虑是否在视口内、尺寸大小、离屏幕中心的距离

扫描范围包含**同源 iframe** 和 **Shadow DOM**（深度上限 12 层），所以大多数嵌套在组件库里的输入框也能找到。

**会主动跳过**：密码框、只读/禁用元素、隐藏元素、`type=number` 数字框。

---

## 关于浏览器权限

这个脚本需要**读取剪贴板**的权限。首次使用时浏览器可能会弹窗询问，选「允许」即可。

如果点了按钮提示「无法读取剪贴板」，检查：
- 浏览器地址栏左侧的权限图标里，剪贴板权限是否为「允许」
- 页面是否为 `https`（部分浏览器在 http 页面禁用剪贴板 API）

脚本也会**写入网页的输入框**，但不会读取页面上的其他内容，也不会把任何数据发往外部。所有设置都保存在 Tampermonkey 的本地存储里。

---

## 更新日志

### v2.2.2
- contenteditable 插入按编辑器类型分层：框架编辑器（ProseMirror / Lexical / Slate / Quill / Draft / Monaco 等）走 paste 事件，原生 contenteditable 走 execCommand，都失败才走 Range
- 框架编辑器彻底禁用 Range 兜底，改为明确提示手动 Ctrl+V
- 合成 paste 事件的 `clipboardData` 注入加 `Object.defineProperty` 兜底
- 去掉 `.disabled` 的 `pointer-events:none`，避免点击穿透误触页面元素
- 目标编辑器未聚焦时显式落到末尾，避免 focus() 把光标顶到开头

### v2.2.1
- 去掉默认的 `navigator.clipboard.read()`（卡顿主因），改回 `readText()`；富文本 HTML 改为可选开关
- 读剪贴板与查找目标并行；可见性判断优先 `checkVisibility()`；主文档快路径
- 插入校验改用 `textContent`/`value` + `MutationObserver`；Range 兜底标记为 risky
- 成功后按钮锁定 900ms → 200ms

### v2.2.0
- 修复 iframe 内重复渲染（`@noframes` + 顶层守卫）、Toast 淡出、contenteditable 后代误判、Shadow DOM 焦点识别等
- 新增合成 paste 事件（含 text/html）、Alt+V 快捷键、maxlength 截断提示、选区备份
- 粘贴优先 `execCommand('insertText')` 以支持 Ctrl+Z 撤销
- 黑名单站点仍注册「移出黑名单」菜单入口

### v2.0.0
- **修复拖动后位置被窗口缩放回滚**的问题
- **修复 `position:fixed` 被祖先 transform 劫持**导致按钮跑偏
- **修复 `offsetParent === null` 误杀 fixed 元素**，改用 `getClientRects()` 判定可见性
- **剔除 `type=number`** 候选（原生 setter 无法写入长文本）
- **粘贴改为在光标处局部插入**，不再覆盖输入框里已有的内容
- **先读剪贴板再找输入框**，避免 user activation 超时
- 补 `pointercancel` / `lostpointercapture`，修拖动被打断后的状态残留
- Toast 淡出时长与 JS 清理逻辑统一，且点击可提前关闭
- Shadow DOM 递归加深深度限制，大页面不再卡顿
- **新增右键菜单**（隐藏/显示、黑名单、重置位置）
- **新增站点黑名单**，支持通配符

### v1.2.0
- 初始版本

---

## 目录说明

| 文件 | 说明 |
|---|---|
| `一键自动粘贴.user.js` | 脚本本体，`.user.js` 后缀让 Tampermonkey 识别为可安装脚本 |
| `README.md` | 本说明文档 |
| `一键自动粘贴.optimized.js` | 与脚本本体内容相同的命名版本，便于本地保存 |

---

## 仓库维护说明

本仓库由 AI 协助维护。需要更新脚本时说一句「同步一下」，会自动：

1. 把本地最新的 `一键自动粘贴.optimized.js` 复制为 `一键自动粘贴.user.js`（两者内容一致）
2. 脚本元数据里的 `@downloadURL` / `@updateURL` 指向本仓库 raw 固定链接，Tampermonkey 会自动检查更新
3. 提交并推送，校验远端与本地一致

---

MIT License
