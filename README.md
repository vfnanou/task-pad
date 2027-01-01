# Task Pad · 待办与日程

A to-do list and month calendar for Mira — repeating tasks, subtask checklists, due dates and priority, a status line on the right bar, Inbox reminders for what is due today or overdue, a shared **team to-do list on every channel's head**, agent tools, and a "turn a message into a to-do" menu item (mine or the channel's team).

Mira 的待办清单 + 月历插件（分类：`productivity`）：个人待办支持重复任务和子任务清单；每个频道 / 群组头部有一份大家共用的「团队待办」。

## 三步使用

1. **安装**：Mira › 插件 › 添加 › 从 Git 安装 `vfnanou/task-pad`（或选择本地文件夹）。
2. **打开**：右栏「应用 › 插件页面」/ ⌘K 搜「待办与日程」打开个人待办；在任意频道顶部点「团队待办」打开本频道的共享清单。
3. **使用**：输入一条回车就加好；点 ↻ 设成每天 / 工作日 / 每周几 / 每月几号 / 每隔 N 天；点 ☰ 拆成子任务；频道消息右键「记成待办」可选「我的待办」或「本频道团队」。也可以直接对智能体说“每周五提醒我写周报”“把这件事指派给李娜”。

## 功能

- **列表**：快速添加（标题 + 日期 + 重要星标 + 重复）、分组（逾期 / 今天 / 明天 / 以后 / 无日期 / 已完成）、带件数的筛选、编辑（双击或 ✎）、勾选完成、删除与「清除已完成」（8 秒内可撤销）
- **重复任务**：每天、工作日（周一至周五）、每周几（可多选）、每月几号（29–31 号在小月落在最后一天）、每隔 N 天。勾掉这一次就自动生成下一次（按原节奏排到今天之后，迟做不会堆出一串逾期副本；误勾后取消勾选会撤掉刚生成的下一次）；「⤼ 跳过本次」把它挪到下一次；行上显示「↻ 每周五」，月历里用虚线预告本月后面的各次
- **子任务**：任务里的清单，行上显示进度「☑ 2/5」和进度条，点开可勾选、删除、回车连续添加；重复任务的下一次会带上同样的步骤（未勾选）
- **团队待办**（`channel.header` 槽位，每个频道 / 群组一份）：大家共用一张清单，可指派给自己或频道里的人、设截止日期、勾选完成（记下谁完成的）；「我来」一键认领；筛选 未完成 / 我的 / 未指派 / 已完成；频道头部的状态行显示未完成件数，悬停是整句“团队待办：3 件未完成，1 件是你的，1 件逾期”；个人待办页的「团队」筛选汇总各频道指派给你的事
- **键盘**：`N` 或 `/` 聚焦添加框，`Esc` 清空 / 离开；焦点在某条的勾选框上时 `E`/`F2` 编辑、`S` 标星、`C` 展开子任务、`Delete` 删除（团队待办里 `M` 认领）；编辑时回车保存、`Esc` 取消
- **月历**：周一开头的月历网格，每天显示到期事项与重复任务的预告；点选某天可在下方查看 / 添加 / 处理那天的待办
- **右栏状态行**（app 声明 `status: true`）：`3待办` + 悬停整句 “待办：3 件未完成，1 件逾期，1 件今天到期”
- **收件箱提醒**（`inbox:post`）：今天到期或逾期未完成的个人待办会以 `todo` 类型进收件箱（每任务一条，key `task:<id>`，摘要里带「重复 每周五」「子任务 1/3」），点击打开待办页并高亮该任务；完成 / 删除 / 改期 / 跳过 会自动撤掉提醒，重复任务的下一次到期时再提醒。插件没有自己的时钟，所以页面打开时和跨天时会调用 `todoSync` 重新核对，只重发内容变了的提醒，新提醒每小时最多 20 条
- **智能体工具**（`contributes.tools`，走 `mira-plugins` MCP 沙箱函数，不需要本机程序），并附带 `skills/task-pad/SKILL.md` 告诉智能体什么时候该用：
  - `todo_list` — 列出个人待办（可按 status / due 过滤；返回 repeat、subtasks 与进度）
  - `todo_add` — 添加待办（due、priority、`repeat`、`subtasks`）
  - `todo_update` — 按 id 或标题片段改标题 / 日期 / 优先级 / 重复方式、`skip` 跳过本次、增删勾子任务、标完成或重新打开
  - `todo_done` — 完成任务；重复任务返回自动生成的 `next`
  - `todo_team_list` / `todo_team_add` / `todo_team_update` — 按频道名读取、添加、指派、完成团队待办（`assigned: "me"` 看各频道指派给我的事）
- **消息菜单「记成待办」**（`message.menu` 槽位）：弹窗顶部可选「我的待办 / 本频道团队」（记住上次的选择）；预填消息文字（只有附件时用文件名）、可改文字、设截止日期（今天 / 明天 / 下周）；个人待办可标重要，团队待办可指派给自己、发言人或频道里出现过的人；同一条消息之前记过会提示

`repeat` 写法（工具和函数通用）：`daily`、`weekdays`、`weekly:mon,thu`、`monthly:15`、`every:3`、`none`；单写 `weekly` / `monthly` 取截止日期的星期 / 日期。重复任务总有截止日期（没给时取今天起第一个符合的日子）。

## 权限 / 数据

| 权限 | 用途 |
|---|---|
| `inbox:post` | 把今天到期 / 逾期的个人待办放进你自己的收件箱，完成后撤掉（唯一权限，0.3.0 未新增） |

- 个人数据存于插件 `user` 级 `space.storage`：`task-pad:tasks`（任务数组；0.3.0 起任务可带 `repeat`、`subs`、`next` 字段，旧数据无需迁移）、`task-pad:notices`（已发提醒记录与每小时配额）、`task-pad:prefs`（「记成待办」上次选的目标）。
- 团队待办存于插件 `space` 级 storage（同一 Mira 空间的成员共享，按频道一份）：`task-pad:team:<频道 id>`，含事项、负责人、谁添加 / 完成、以及这份清单见过的成员名（用于指派下拉）。每个频道最多 300 条，超出时先丢最早完成的。
- **观察者**：可以查看团队待办，但不能添加或修改（Mira 不允许观察者写 `space` 存储，界面会隐藏操作并提示）；个人待办页对观察者保持只读，与 0.2.0 一致。
- 不联网、不跑本机程序；插件读不到频道消息，只有你在消息菜单里点「记成待办」时拿到那一条。
- 团队待办的状态行和提醒都只属于当前这个人：Mira 的收件箱只能发给使用插件的本人，所以指派给别人不会给对方发通知，对方在频道头部或个人待办页的「团队」里看到。
- “今天”以页面所在的本地日期为准：页面调用函数时带上 `today`（与函数沙箱的日期相差不超过 1 天，否则用沙箱日期）。
- 所有写入（页面、两个弹窗、智能体工具）都经过 `pro.mira/functions.js`，状态行与收件箱提醒随之同步。

## 更新 0.3.0

- 新增：**重复任务**——每天 / 工作日 / 每周几 / 每月几号 / 每隔 N 天；完成一次自动生成下一次，可跳过本次，月历预告后续各次；收件箱提醒与 `todo_add` / `todo_update` 的 `repeat` 字段同步支持
- 新增：**子任务清单**——进度 x/y 与进度条，勾选 / 删除 / 连续添加；智能体可用 `subtasks`、`subtasks_add`、`subtasks_done` 等字段
- 新增：**频道团队待办**——频道头部「团队待办」弹窗（状态行显示未完成件数），可指派、设截止、认领、勾选、撤销删除；「记成待办」可选「我的 / 本频道团队」；个人待办页新增「团队」筛选；新增 `todo_team_list` / `todo_team_add` / `todo_team_update` 三个工具
- 新增：`skills/task-pad/SKILL.md`，让智能体在合适的时候主动用这些工具
- 清单：`engines` 设为 `>=0.0.931`（`channel.header` / `message.menu` 槽位与 `space` 级存储需要较新的 Mira）；函数超时 20 → 30 秒（汇总各频道团队待办时读取较多）；权限不变

### 0.3.0 (English)

Repeating tasks (daily, weekdays, weekly on chosen days, monthly on day N, every N days; completing one adds the next, skip an occurrence, calendar preview), subtask checklists with progress, and a shared team to-do list per channel on the channel head (assign, claim, due dates, done-by, status line = open count; observers read-only). "Add to to-dos" can target my list or the channel's team. Three new agent tools for team lists, `repeat`/`subtasks` on the personal tools, and a bundled agent skill. `engines >=0.0.931`; no new permissions.

## 更新 0.2.0

- 修复：收件箱提醒只在写入时更新的问题——新增 `todoSync`，页面打开 / 跨天 / 回到前台时核对全部提醒，记录每条已发内容避免重复发送，并遵守每小时 20 条新提醒的上限
- 修复：页面与函数各用各的 `new Date()` 判断“今天”，现在由页面传入本地日期并校验
- 修复：「记成待办」弹窗把 `space.context()` 当同步值读取，导致预填文字和来源从不出现；现在按 API 先 `await space.me()` 再 `await space.context()`
- 修复：编辑中其他窗口或智能体改了列表时，输入框会失去焦点；从通知打开已删除的任务时没有提示；跨年的日期只显示月日
- 新增：`todo_update` 智能体工具；筛选条显示件数；「清除已完成」（可撤销）；行内操作（星标 / 编辑 / 删除）悬停或聚焦时显示；键盘快捷键；更友好的空状态；月历标出逾期、本月未完成数，窄屏下月历改为圆点；弹窗加「下周」、附件名、重复提醒
- 界面：统一用 Mira CSS 变量并带深色兜底，焦点环、悬停态更一致，约 380px 宽度下排版正常；观察者（只读）不显示添加与操作按钮

## 文件

```
plugin.json
pro.mira/functions.js        个人待办、团队待办、提醒与状态行（所有写入）
pro.mira/ui/todo.html        待办页（列表 / 月历 / 团队筛选）
pro.mira/ui/team.html        频道头部「团队待办」弹窗
pro.mira/ui/msg-todo.html    消息菜单「记成待办」弹窗
pro.mira/assets/             图标与封面
skills/task-pad/SKILL.md     给智能体的使用说明
```

## 本地试用

```sh
P="C:/Users/<you>/.mirasim/bin/mirasim-publish"
$P plugin check <this dir>
$P plugin dev <this dir>        # 挂载到运行中的 Mira（改文件 0.3s 热重载）
$P plugin dev --off
```

## 上架

公开 GitHub 仓库（`plugin.json` 在仓库根）+ topic `mira-plugin` + 与 `version` 一致的 tag，然后 `$P plugin submit`、`$P plugin status`。
