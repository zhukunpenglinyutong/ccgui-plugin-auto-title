import "./styles.css";

import type { PluginActivate } from "./ccgui-plugin";
import { copy } from "./i18n";
import { Namer } from "./naming";
import { makeSettingsSection, makeStatusChip } from "./ui";

/**
 * 入口：注册 usage 事件订阅（命名触发）、状态栏 chip（暂停开关）、
 * 设置页 section（后端状态 + 会话管理）、两条 ⌘K 命令。
 */
const activate: PluginActivate = (ctx) => {
  const t = copy(ctx.host.locale);
  const namer = new Namer(ctx);
  // Codex / Claude 可以只发 done，Pi / OMP 的 usage 则可能在工具调用前到达。
  // 支持范围里仅 SDK 0.3.7 没有 done，保留它原有的 8 秒静默等待。
  if (!ctx.host.isWeb) {
    const legacy = ctx.host.sdkVersion === "0.3.7";
    ctx.events.on(legacy ? "usage://updated" : "usage://done", (data) =>
      namer.onUsage(data, legacy ? 8_000 : 1_000),
    );
  }

  ctx.ui.registerStatusBarItem({
    component: makeStatusChip(ctx, namer, t),
  });

  ctx.ui.registerSettingsSection({
    label: () => t.settingsLabel,
    component: makeSettingsSection(ctx, namer, t),
  });

  ctx.ui.registerCommand({
    key: "toggle-pause",
    title: () => (namer.paused ? t.cmdToggleResume : t.cmdTogglePause),
    keywords: () => ["auto-title", "命名", "title"],
    run: () => void namer.setPaused(!namer.paused),
  });

  ctx.ui.registerCommand({
    key: "name-recent",
    title: () => t.cmdNameRecent,
    keywords: () => ["auto-title", "命名", "rename"],
    run: () => {
      if (namer.lastActive) namer.enqueue(namer.lastActive.engine, namer.lastActive.sid, true);
    },
  });

  // 侧栏会话右键菜单：force 重新命名（绕过快照去重和只命名一次的限制；
  // 固定与用户手改标题的会话仍在 nameSession 内部让位）。
  ctx.ui.registerSessionMenuItem({
    key: "rename",
    label: () => t.menuRename,
    run: ({ engine, sessionId }) => namer.enqueue(engine, sessionId, true),
  });

  return () => namer.dispose();
};

export default activate;
