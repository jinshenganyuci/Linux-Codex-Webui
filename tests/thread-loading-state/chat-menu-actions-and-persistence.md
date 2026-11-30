# Feature: Chat menu actions and persistence

## Prerequisites / setup

- Start the current checkout on disposable port `4173`.
- Prepare one disposable legacy chat, one disposable paginated chat, and one disposable project.
- Allow clipboard access and browser downloads for the test origin.

## Actions and expected results

| Menu action | Action | Expected result | Reload persistence |
| --- | --- | --- | --- |
| Add automation… | Create a named automation for the chat, close the dialog, then reopen it. | The saved automation appears in the dialog and the chat shows its automation indicator. | Must persist through the automation API and remain after reload. |
| Browse files | Click the action for a project chat. | A local file-browser page opens for that chat's `cwd`. | One-shot navigation; no persistent UI state is expected. |
| Export project | Click the action and accept the download. | A project ZIP download starts and contains the selected project. | One-shot download; no persistent UI state is expected. |
| Copy path | Click the action, then paste into a text field. | The chat working-directory path is in the clipboard. | Clipboard action only. |
| Copy chat | Select the chat, open its menu, click the action, then paste. | Markdown for the selected conversation is in the clipboard; the item stays disabled for a non-selected chat. | Clipboard action only. |
| Create chat fork | Fork the disposable legacy chat. | A new forked chat is created and selected. | The fork remains in the thread list after reload. |
| Pin this chat | Pin, reload, then reopen the same menu. | The chat remains under `Pinned chats`; the menu changes to `Unpin this chat`. | Must persist through `/codex-api/thread-pins`. |
| Rename thread | Rename the disposable chat. | Sidebar and conversation heading use the new title. | The title remains after reload. |
| Archive chat | Archive the disposable chat. | It leaves the active sidebar and appears in archived conversations. | Archive state remains after reload; an existing pin is explicitly removed. |
| Delete permanently | Open the action directly below `Archive chat`, cancel once, then reopen and confirm. | Cancel keeps the chat. Confirm sends one `thread/delete` and no `thread/archive`; the chat leaves the active and pinned lists, and the current route moves to an adjacent chat when needed. | After reload, the chat is absent from both active and archived conversations. |

## Mobile sidebar thread-menu touch regression

### Feature/Change Name

Thread-row three-dot menus remain touchable when the sidebar is open as a mobile drawer.

### Prerequisites/Setup

1. Run the current checkout and prepare at least one non-destructive test chat in the sidebar.
2. Use a touch/mobile viewport with the sidebar drawer open.

### Exact Actions

1. Tap the three-dot button at the right end of a chat row.
2. Verify the menu is visible above the drawer backdrop.
3. Tap `Copy path` and verify the menu closes while the drawer remains open.

### Expected Results

- The three-dot trigger opens its menu on the first tap.
- The fixed menu receives touch input instead of being covered by the mobile drawer backdrop.
- The menu stays below modal dialogs, so an active modal remains the topmost interaction layer.

### Rollback/Cleanup Notes

- No data is changed by this check. Clear the clipboard if the copied path is not needed.

## Failure checks

1. Make the automation, fork, pin, rename, or archive request fail.
   - The UI must show or retain an actionable failure instead of silently presenting success.
   - If pin state cannot be loaded, pin and archive stay locked instead of overwriting unknown server state.
   - If removing a pin fails during archive, the archive action stops and the chat remains active.
2. Reload after each successful persistent action.
   - Only actions marked persistent above must survive reload.
   - Clipboard, navigation, and download actions must not create fake saved state.
3. Make the permanent-delete request fail.
   - The chat, current selection, and pin state must remain unchanged, and the error must remain visible.
4. After a successful permanent delete, query `thread/list` with both `archived:false` and `archived:true`.
   - The deleted chat id must be absent from both results.
5. On Codex 0.154.0 and 0.159.3, open a disposable paginated chat's sidebar menu and per-message history actions.
   - `Create chat fork` is available for both history modes. Forking from a response sends one `thread/fork(lastTurnId)` with `excludeTurns:true`, keeping the selected turn and excluding later turns.
   - Editing a paginated user message sends `thread/revert(beforeTurnId)`, then loads one head page. It never calls `thread/rollback` or the file-undo endpoint.
   - On 0.154.0 a legacy edit uses history rollback; on 0.159.3 it creates a prefix fork before the edited turn, preserving the source chat.
   - The edit action visibly explains that it changes conversation history and preserves files; legacy chats may open a new branch. Reload retains the mutation and source/fork distinction.
   - A delayed older-page response received after revert cannot restore removed messages or obsolete cursors.

## Rollback / cleanup

- Delete the disposable automation.
- Unpin and archive/delete the disposable legacy/paginated chats and any legacy forks.
- Remove downloaded ZIP files if no longer needed.
- Stop only the disposable `4173` process if this test started it.

## 删除失败提示（Codex CLI 0.172.0）

- **前置条件：** 在同一个临时 `CODEX_HOME` 下启动独立的 WebUI 和第二个 app-server。只为本用例创建会话；先在 `/codex-api/runtime-info` 核对 WebUI 确实使用临时目录和指定的 Codex 命令。不要对真实用户数据测试删除。
- **侧栏占用：** 让第二个 app-server 对测试会话执行 `thread/resume` 并保持连接。在 WebUI 的侧栏打开这条会话的菜单，确认永久删除一次。原生返回 `already has an active writer` 时，错误必须出现在该会话的确认框内，说明应在占用方释放会话；不移除会话、不归档、不清除置顶、不自动重试。释放测试写者后才手动再点确认，重新载入页面，用活动和归档两种 `thread/list` 验证均已移除。
- **归档和其他错误：** 归档另一条测试会话，打开归档页的删除框。拦截第一次 `thread/delete` 并返回 502 和模拟权限错误，确认原因显示在弹窗内而不是被遮挡的列表上。不能把超时或未确认的响应说成已删除；先核对列表，再手动重试。取消或换一条会话时不应继承旧错误。
- **分叉引用：** 在隔离目录创建一个分页会话，注入一条合成消息，然后通过 `thread/fork` 创建分叉。永久删除原聊天时，确认收到 `forked history still references it`，弹窗说明可以保留分叉、归档原聊天，不提示释放写锁或自动删除分叉。归档原聊天后分叉仍可读；仅归档分叉不会解除引用。清理时仅手动删除本次创建的临时分叉，再删除原聊天。以上原生行为已在 0.172.0 的隔离 app-server 验证，无需模型回合。
- **列表可见性：** 有一条合成会话可按 ID 读取，但预览为空，普通列表中没有它，不能据此认为它已经删除。网页验收改用三层分叉链里列表可见、仍被下一级引用的中间会话。侧栏浅色和归档页深色各确认一次：弹窗显示分叉引用原因，每次只发一次针对当前 ID 的删除请求，取消后按 ID 核对三条会话均可读。截图为 `output/playwright/delete-feedback-01720/fork-dependency-{light,dark}.png`。判断真实会话身份时以 ID 为准，不能凭标题相似或相邻列表行推断分叉。
- **验证记录：** 在 `http://127.0.0.1:4173`、1280×850 中文明暗主题中验证以上路径。侧栏使用真实 0.172.0 的双 app-server；归档页仅首次权限失败由浏览器拦截，重试使用真实删除。每次手动确认只有一次删除请求；未发送模型回合。归档暗色弹窗标题、说明、错误文字的实测对比度分别为 12.52、7.01、12.52。截图在 `output/playwright/delete-feedback-01720/`（`active-writer-{light,dark}.png`、`archived-error-{light,dark}.png`）。
- **性能及清理：** 反馈复用本次删除已有的 RPC 响应，没有额外查询、轮询、自动重试或全局错误缓存；一般错误详情最多展示 500 个字符加省略号。释放测试客户端即可，无需手动删除写锁或修改权限。未检查报告者环境；截图中的版本号本身不能证明该用户遇到的是写锁冲突。

### 空预览分叉的侧栏可见性

1. 在独立 `CODEX_HOME` 下运行 0.172.0 和本工作树的 WebUI。创建尚无预览的分页原会话，使用 `thread/fork` 先从原会话、再从一级分叉创建二级分叉，分别命名；另建一条标题具有相同前缀的普通对话作对照。记录本轮创建的 ID，不能用标题或列表行号判断身份。
2. 通过不带侧栏标记的原生 `thread/list` 确认两条分叉均缺席；逐条 `thread/read(includeTurns:false)` 确认可读且预览为空。等待 WebUI 完成一轮后台索引检查。新建浏览器上下文打开首页或刷新，两条未归档分叉应各自在“聊天”或对应项目列表中出现一次。“分叉”标签的提示应分别指向原会话与一级分叉；独立对话不带该标签。
3. 点击二级分叉核对路由 ID；搜索三者的共同标题前缀，确认原生搜索没有返回的分叉也能按已加载标题找到。在浅色和深色主题重复。仅按 `forkedFromId` 或会话头的 `forked_from_id` 识别，不将普通空会话、附属线程或后台子代理当作分叉。
4. 仅归档本次的二级分叉：它应离开活动列表、在归档页出现且仍可识别来源；恢复后范围应反转。不通过复制历史、伪造首条消息或改写 SQLite 来改变列表。测试清理只处理自己创建的 ID，按二级、一级、原会话顺序，并单独处理对照聊天。

**隔离验证：** `http://127.0.0.1:4173`、中文 1440×900、明暗主题均验证了可见性、真实导航、刷新、搜索和归档/恢复。首屏每次 1 个列表请求，浏览器未为展示分叉发起 `thread/read`。补充条目来自已有后台维护的有界扫描与元数据读取；不读取会话正文、改变原生游标或在每次列表请求扫描磁盘，页内总行数仍受 limit 约束。首次启动要等待扫描，未覆盖报告者的真实主机或超出维护扫描上限的历史。截图：`output/playwright/fork-visibility-01720/verified-search-{light,dark}.png`。
