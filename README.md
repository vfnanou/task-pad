# Task Pad · 待办与日程

A to-do list and month calendar for Mira — quick add, due dates and priority, a status line on the right bar, Inbox reminders for what is due today or overdue, agent tools, and a "turn a message into a to-do" menu item.

Mira 的待办清单 + 月历插件（分类：`productivity`）。

## 功能

- **列表**：快速添加（标题 + 日期 + 重要星标）、分组（逾期 / 今天 / 明天 / 以后 / 无日期 / 已完成）、带件数的筛选、编辑（双击或 ✎）、勾选完成、删除与「清除已完成」（8 秒内可撤销）
- **键盘**：`N` 或 `/` 聚焦添加框，`Esc` 清空 / 离开；焦点在某条的勾选框上时 `E`/`F2` 编辑、`S` 标星、`Delete` 删除；编辑时回车保存、`Esc` 取消
- **月历**：周一开头的月历网格，每天显示到期事项；点选某天可在下方查看 / 添加 / 处理那天的待办
- **右栏状态行**（app 声明 `status: true`）：`3待办` + 悬停整句 “待办：3 件未完成，1 件逾期，1 件今天到期”
- **收件箱提醒**（`inbox:post`）：今天到期或逾期未完成的待办会以 `todo` 类型进收件箱（每任务一条，key `task:<id>`），点击打开待办页并高亮该任务；完成 / 删除 / 改期到以后 会自动撤掉提醒。插件没有自己的时钟，所以页面打开时和跨天时会调用 `todoSync` 重新核对所有未完成任务（“明天到期”到了第二天变成“今天到期”、逾期天数更新），只重发内容变了的提醒，新提醒每小时最多 20 条，超出的留到下次核对
- **智能体工具**（`contributes.tools`，走 `mira-plugins` MCP 沙箱函数，不需要本机程序）：
  - `todo_list` — 列出待办（可按 status / due 过滤）
  - `todo_add` — 添加待办（due 支持 `YYYY-MM-DD` / `today` / `tomorrow` / `next-week`）
  - `todo_update` — 按 id 或标题片段改标题、改期 / 清除日期（`none`）、改优先级、标完成 / 重新打开
  - `todo_done` — 按 id 或标题片段完成任务（多个匹配时返回候选）
- **消息菜单「记成待办」**（`message.menu` 槽位）：在频道消息的右键菜单里把一条消息转成待办，弹窗里预填消息文字（只有附件时用文件名）、可改文字、设截止日期（今天 / 明天 / 下周）和优先级，回车即添加，并记录来源（房间 / 发言人）；同一条消息之前记过会提示

## 权限 / 数据

- `inbox:post`（唯一权限）。
- 数据存于本机插件 `user` 级 `space.storage`：`task-pad:tasks`（任务，纯 JSON 数组）和 `task-pad:notices`（已发提醒的记录与每小时配额）；不联网、不跑本机程序。
- “今天”以页面所在的本地日期为准：页面调用函数时带上 `today`（`YYYY-MM-DD`，且与函数沙箱的日期相差不超过 1 天，否则用沙箱日期）。
- 所有写入（页面按钮、消息弹窗、智能体工具）都经过 `pro.mira/functions.js`，状态行与收件箱提醒随之同步。

## 更新 0.2.0

- 修复：收件箱提醒只在写入时更新的问题——新增 `todoSync`，页面打开 / 跨天 / 回到前台时核对全部提醒，记录每条已发内容避免重复发送，并遵守每小时 20 条新提醒的上限
- 修复：页面与函数各用各的 `new Date()` 判断“今天”，现在由页面传入本地日期并校验
- 修复：「记成待办」弹窗把 `space.context()` 当同步值读取，导致预填文字和来源从不出现；现在按 API 先 `await space.me()` 再 `await space.context()`
- 修复：编辑中其他窗口或智能体改了列表时，输入框会失去焦点；从通知打开已删除的任务时没有提示；跨年的日期只显示月日
- 新增：`todo_update` 智能体工具；筛选条显示件数；「清除已完成」（可撤销）；行内操作（星标 / 编辑 / 删除）悬停或聚焦时显示；键盘快捷键；更友好的空状态；月历标出逾期、本月未完成数，窄屏下月历改为圆点；弹窗加「下周」、附件名、重复提醒
- 界面：统一用 Mira CSS 变量并带深色兜底，焦点环、悬停态更一致，约 380px 宽度下排版正常；观察者（只读）不显示添加与操作按钮

## 本地试用

```sh
P="C:/Users/<you>/.mirasim/bin/mirasim-publish"
$P plugin check <this dir>
$P plugin dev <this dir>        # 挂载到运行中的 Mira（改文件 0.3s 热重载）
$P plugin dev --off
```

挂载后在 Mira 右栏「应用 › 插件页面」/ ⌘K 里打开「待办与日程」。

## 上架

公开 GitHub 仓库（`plugin.json` 在仓库根）+ topic `mira-plugin` + 与 `version` 一致的 tag，然后 `$P plugin submit`、`$P plugin status`。
