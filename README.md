# auto-title — CC GUI 会话自动命名

参考 [oil-codex-title](https://github.com/oil-oil/oil-codex-title) 的思路，按 desktop-cc-gui 的实际架构重做：每轮对话结束后，用本机已登录的 CLI 模型生成「类别 emoji + 对象｜目标」标题（如 `🧩 邮箱验证码｜过期修复`），经各引擎可用的标题通道写入，宿主侧边栏/标签页在下一次扫描后显示。

## 界面

![旧标题 → 新标题](docs/screenshot-1.png)

设置 → 插件 → 自动命名（引导步骤），浅色 / 深色：

| 浅色 | 深色 |
| --- | --- |
| ![设置页 浅色](docs/screenshot-2.png) | ![设置页 深色](docs/screenshot-3.png) |

> 首图由 `design/auto-title-promo.html` 渲染（标题对照款式）；素材放在 `docs/`，
> 由 `manifest.json` 的 `icon` / `screenshots` 声明，市场详情页图集按默认分支
> 直接读取——换图不需要发版。

## 支持的引擎与标题通道

| 引擎 | 转录位置 | 写入通道 |
|---|---|---|
| codex | `~/.codex/sessions/**` | 追加 `session_index.jsonl`（宿主 `codex_titles::sync` 扫描同步） |
| omp / pi | `~/.omp/agent/sessions/**` / `~/.pi/agent/sessions/**` | 就地等长改写转录行首 `title` 行（pad 协议）+ 宿主 app.db `custom_title` |
| claude | `~/.claude/projects/**` | 宿主 app.db `custom_title`（claude 无引擎侧标题通道） |

插件保留用户手动设置的标题。除宿主 `custom_title` 外，Codex 会按宿主的优先级检查原生手动名（只读最新 `state_*.sqlite` 的 `threads.name`）与 `session_index.jsonl`。Codex 自动生成的 `threads.title` 仍可被命名。写入前再次检查，等待模型期间手动改名也会让位。

## 工作方式

1. SDK 0.3.8 起监听回合结束事件 `usage://done`（含 engine/sessionId），按会话合并 1 秒后串行评估。Codex 和 Claude 可能只发结束事件，Pi 和 OMP 的用量更新可能发生在回合中途。仅 SDK 0.3.7 沿用 `usage://updated` 和 8 秒等待。
2. 内嵌 Python 助手通过 `plugin_exec_run` 读取最近最多 6 条用户消息和 3 条助手回答，剥掉注入内容，从 app.db 读取当前标题与同引擎冲突标题。快照超过宿主 64 KiB 输出限制时，先去掉冲突标题，再缩短每条消息。若转录或待更新的会话行尚未落盘，4 秒后补读一次。
3. 按消息内容摘要去重，消息数达到上限后仍可识别新内容。仅问候或无实质内容时跳过。模型按策略返回 `{action: keep|rename, title, reason}`。首次保留派生标题时，有新内容仍可重新评估。选择「只命名一次」后，首次成功写入即停止自动改名。
4. 写入后请求宿主刷新会话目录。Codex 还需等待宿主同步原生索引。

命名时，插件会把最近的对话片段、当前标题、项目目录名提示和用于避免重名的其他会话标题交给所选模型。默认调用本机 `claude`（haiku），也可选择 `codex exec`、`gemini`、`omp` 或 `pi`。这些 CLI 使用各自的登录和服务配置，可能将内容发给远程模型。选择 `deepseek` 时，插件会直接请求 `api.deepseek.com`，默认模型为 `deepseek-chat`，需自行填写 API Key，密钥明文存于本机插件存储。

## 控制

- 点击状态栏 `✨ 自动命名` 打开设置。
- ⌘K：`自动命名：暂停/恢复`、`自动命名：立即命名最近会话`。
- 设置 → 插件 → 自动命名：查看最近命名结果、配置命名后端、测试连接和调整命名策略。
- 配置项：启用开关、后端、模型、DeepSeek API Key、`跟随话题演进重命名`（关闭则只命名无标题会话）。

## 边界与常见排查（避坑指引）

- **Windows 系统环境**：
  - **找不到 python3**：Windows 官方 Python 默认只有 `python.exe` 没有 `python3.exe`。若提示 `auto-title: binary not found on PATH: python3`，请在 Python 安装目录复制 `python.exe` 为 `python3.exe`（或添加别名/软链接）。
  - **Unicode/Emoji GBK 编码崩溃**：Windows 终端默认代码页为 `cp936` (GBK)，当会话文本或标题中包含数学符号（如减号 `−`）、特殊字符或 Emoji 时易触发 `UnicodeEncodeError`（内嵌脚本已内置强制 UTF-8 stdout/stderr 修复）。
- **模型授权与 403 退出**：
  - `claude` 后端默认调用 `haiku` 模型。若使用的自定义中转 API Key 未授权 haiku（例如仅开放 Gemini 或特定模型），会报 `claude exited 1 / 403` 导致命名静默跳过。此时必须在插件设置里将「模型（可选）」指定为已授权的具体模型名称（如 `gemini-3.8-flash-high`、`sonnet` 等）。
- **多会话与工作区自动命名触发**：
  - 仅处理插件已启用时收到的回合事件，不批量追溯旧会话。单独的错误事件不会触发命名。结束事件的用量可以为空，宿主将中断后的部分输出也作为 `done` 提交时，插件会按相同规则评估。
  - 模型失败不循环重试。下一轮可再次触发，也可右键选择「重新命名（自动命名）」或用 `Ctrl+K / ⌘K` 执行「立即命名最近会话」。手动触发跳过内容去重和「只命名一次」限制，仍保留手改标题。
- **支持范围**：
  - 仅桌面端可用（依赖本机 python3 与 CLI）；浏览器端插件自呈现不可用。
  - 目前支持 codex / omp / pi / claude 引擎；kimi/grok/dsh/agy/opencode/qoder 暂未适配。
- **标题刷新时机**：
  - 当前宿主约每 5 秒同步一次 Codex 原生标题。旧版宿主可能需要窗口聚焦、再聊一轮或手动同步。

## 开发

```bash
pnpm install
pnpm validate && pnpm typecheck && pnpm test   # 先构建，再用临时数据库、合成转录和模拟模型离线验证
```

安装时在 CC GUI 的「插件」中选择「从本地目录安装」，选本仓库根目录。改代码后运行 `pnpm build` 并从同一目录重新安装即可热重载。可在「已安装」中禁用或卸载插件。
