### Feature: Restore clipboard image paste attachments in composer

#### Prerequisites
- Start the app from this repository (`pnpm run dev`).
- Open any thread where the composer is enabled.
- Have an image copied to system clipboard (for example screenshot copy).

#### Steps
1. Focus the composer textarea.
2. Paste clipboard content that contains only an image file payload.
3. Confirm an image chip/preview is added to composer attachments.
4. Copy plain text only and paste into composer.
5. Copy mixed content (plain text + image, if source provides both) and paste once.
6. Copy long plain text (at least 2000 characters) and paste into composer.
7. Confirm the long text is attached as a `.txt` file instead of being inserted into the textarea.
8. Send the message with the pasted image/text attachment.

#### Expected Results
- Image-only clipboard paste adds an image attachment to composer.
- Plain-text paste still inserts text into the composer and does not create an attachment.
- Mixed payload paste attaches the image while preserving text paste behavior.
- Long plain-text paste (>= 2000 chars) creates a `.txt` attachment and does not insert raw text into the textarea.
- Sending proceeds with the attached pasted image.
- The sent screenshot message remains a single user-message row after its server history refresh; the image's generated file attachment must not create a second copy of the same text.

#### Rollback/Cleanup
- Remove the attached image chip from composer if not needed.

### 上传或发送时收到 413

- **前置条件：** 用一次性 `CODEX_HOME` 在回环 4173 端口启动当前前后端。无须真实认证或发送模型回合。执行 `IMAGE_TEST_CODEX_HOME=<该临时目录> node scripts/verify-image-upload-413.cjs`。脚本用 Playwright 拦截超过 1 MiB 的上传请求以模拟代理，较小请求仍走真实上传接口；1 MiB 是测试阈值，不是产品或供应商默认值。
- **选图验证：** 输入未发送的草稿，选择合成 PNG。模拟入口返回 413 后，应提示是**上传**被拒绝，包含文件名和大小；这张图没有预览、草稿保留，不会自动重试。其他已成功的附件不应删除。
- **缩小副本：** 从加号菜单选择“缩小图片后上传（JPEG 副本）”，重新选择同一文件。预览应为 `-small.jpg`，宽高比不变；原始“添加图片和文件”、拖放和粘贴仍按原样上传。副本仅支持 PNG/JPEG、透明区域变白，不适用于必须保持逐像素细节的图片。无法生成更小副本时不应偷偷上传原图。会话切换后不能把上一草稿的异步结果附到新草稿上。
- **发送阶段：** 用例或假供应商令已开始的回合返回 `Request Entity Too Large`。实时失败和已保存的错误行都应保留原文，并提示减少当前附件、必要时另开聊天携带摘要。不自动截断历史、重发或删除旧聊天。普通聊天正文提到 413、其他错误中恰好出现数字 413 都不应显示该提示。
- **性能与验收边界：** 桌面浅色 1440×900、手机暗色 375×812、平板暗色 768×1024 中，2400×1200 合成 PNG 的 multipart 请求均为 9,887,826 字节，显式生成的 1600×800 JPEG 请求为 664,296 字节。两次用户操作各一次请求。缩小模式一批文件逐个处理，最长边最多 1600 像素，最多尝试三次编码；普通上传不解码图片。此样本不能保证任何图片都小于特定网关的限制，且不会缩小既有历史。测试截图在 `output/playwright/image-upload-413/`。
- **清理：** 退出测试浏览器即可丢弃测试草稿；按需清理本轮隔离 home 和测试上传。无需调整代理限制、生产服务或反馈者会话。

### 2026-12-11 隔离检查记录

- 打包 WebUI 与 `@openai/codex@0.177.0` 安装到临时 Docker 验收镜像。以 `CODEX_DOCKER_TEST_PORT=4191 CODEX_DOCKER_TEST_VERSION=0.177.0 CODEX_DOCKER_TEST_PREFIX=image-size-01770 CODEX_01593_NATIVE_HISTORY=0 CODEX_01593_DOCKER_IMAGE=linux-codex-webui-image-size:01770-local CODEX_ACCEPTANCE_BROWSER_PATH=/usr/bin/google-chrome-stable node scripts/verify-codex-01593-docker.cjs` 检查无认证、损坏认证、假无效/过期认证、假供应商切换五案，均通过。无效/过期认证刷新后错误仍在，重复浮层为零；报告及逐项截图路径见 `output/playwright/image-size-01770-report.json`。
- 另在 `127.0.0.1:4192` 使用上述镜像、独立临时 home、仅容器内回环的假 Responses 接口。输入仅含合成文字，发送成功受理后假接口返回 413；Codex 保存了 `httpConnectionFailed.httpStatusCode=413` 的失败回合。1280×900 中文明暗主题刷新后只出现一个大小提示、零重复实时浮层，截图在 `output/playwright/image-upload-413/provider-413-{light,dark}.png`。这验证的是响应处理，不代表反馈者使用了同一代理限额或确实由历史图片引起。
