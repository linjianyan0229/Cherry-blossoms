<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import AppSelect from "./AppSelect.vue";
import { logCategoryLabel, logLevelLabel } from "../utils/display.js";
import { filterTerminalRows, scrollTerminalToBottom, terminalCopyText, terminalIsAtBottom, terminalRows } from "../utils/terminal.js";

const props = defineProps({
  items: { type: Array, default: () => [] },
  liveStatus: { type: String, default: "disconnected" },
});
const viewport = ref(null);
const query = ref("");
const level = ref("all");
const category = ref("all");
const following = ref(true);
const copying = ref(false);
const feedback = ref("");
let observer;
let disposed = false;
const rows = computed(() => terminalRows(props.items));
const visibleRows = computed(() => filterTerminalRows(rows.value, { query: query.value, level: level.value, category: category.value }));
const levels = computed(() => [...new Set(["info", "success", "warn", "error", "debug", ...rows.value.map(row => row.level)])]);
const categories = computed(() => [...new Set(["event", "api", "protocol", "connection", "auth", "system", ...rows.value.map(row => row.category)])]);
const levelOptions = computed(() => [{ value: "all", label: "所有级别" }, ...levels.value.map(value => ({ value, label: logLevelLabel(value) }))]);
const categoryOptions = computed(() => [{ value: "all", label: "所有分类" }, ...categories.value.map(value => ({ value, label: logCategoryLabel(value) }))]);
const statusLabel = computed(() => ({ connected: "实时同步", connecting: "连接中", reconnecting: "重新连接中", disconnected: "连接已断开", error: "连接异常" })[props.liveStatus] || "等待连接");

async function followLatest() {
  if (!following.value) return;
  await nextTick();
  if (!disposed && following.value) scrollTerminalToBottom(viewport.value);
}

function handleScroll() {
  if (!terminalIsAtBottom(viewport.value)) following.value = false;
}

function setFollowing(event) {
  following.value = event.target.checked;
}

function latest() {
  following.value = true;
  followLatest();
}

function resetFilters() {
  query.value = "";
  level.value = "all";
  category.value = "all";
}

async function copyVisible() {
  if (copying.value || !visibleRows.value.length) return;
  const text = terminalCopyText(visibleRows.value);
  copying.value = true;
  feedback.value = "";
  try {
    if (!globalThis.navigator?.clipboard?.writeText) throw new Error("Clipboard unavailable");
    await globalThis.navigator.clipboard.writeText(text);
    if (!disposed) feedback.value = "可见日志已复制";
  } catch {
    if (!disposed) feedback.value = "复制失败，请选择日志内容后手动复制";
  } finally {
    if (!disposed) copying.value = false;
  }
}

onMounted(() => {
  followLatest();
  if (typeof ResizeObserver !== "undefined" && viewport.value) {
    observer = new ResizeObserver(followLatest);
    observer.observe(viewport.value);
  }
});
onBeforeUnmount(() => { disposed = true; observer?.disconnect(); });
watch(visibleRows, followLatest, { flush: "post" });
watch(following, value => { if (value) followLatest(); });
watch([query, level, category], () => { feedback.value = ""; });
</script>

<template>
  <section class="log-terminal" aria-label="运行日志终端">
    <header class="log-terminal-header">
      <div class="log-terminal-title">
        <span class="terminal-bezel-dots" aria-hidden="true"><i /><i /><i /></span>
        <h2>协议遥测终端</h2>
        <span class="log-terminal-readonly">只读</span>
      </div>
      <span class="log-terminal-status" :class="{ 'is-live': liveStatus === 'connected' }">
        <i aria-hidden="true" />{{ statusLabel }}
      </span>
    </header>

    <div class="log-terminal-toolbar" aria-label="筛选日志">
      <input
        :value="query"
        type="search"
        class="log-terminal-search"
        placeholder="搜索日志正文或原始 JSON 详情…"
        aria-label="搜索日志"
        @input="query = $event.target.value"
      />
      <AppSelect v-model="level" class="log-terminal-level" :options="levelOptions" aria-label="日志级别" />
      <AppSelect v-model="category" class="log-terminal-category" :options="categoryOptions" aria-label="日志分类" />
      <button type="button" class="log-terminal-reset" @click="resetFilters">重置</button>
    </div>

    <p v-if="liveStatus !== 'connected'" class="log-terminal-notice">{{ statusLabel }}，保留最近收到的日志。</p>

    <div
      ref="viewport"
      class="log-terminal-scroll"
      role="log"
      aria-label="运行日志内容，最新日志在下方"
      :aria-live="following ? 'polite' : 'off'"
      aria-relevant="additions text"
      aria-atomic="false"
      tabindex="0"
      @scroll="handleScroll"
    >
      <ol v-if="visibleRows.length" class="log-terminal-list">
        <li
          v-for="row in visibleRows"
          :key="row.key"
          class="log-terminal-row"
          :class="`tone-${row.tone}`"
          :data-log-id="row.key"
          :data-level="row.level"
        >
          <div class="log-terminal-meta">
            <time :datetime="row.datetime">{{ row.time }}</time>
            <span class="log-terminal-level-tag" :class="`is-${row.tone}`">{{ row.level.toUpperCase() }} · {{ row.levelLabel }}</span>
            <span class="log-terminal-category-tag">{{ row.categoryLabel }}</span>
          </div>
          <p class="log-terminal-message">{{ row.message }}</p>
          <pre v-if="row.details" class="log-terminal-details" aria-label="原始日志详情">{{ row.details }}</pre>
        </li>
      </ol>
      <div v-else class="log-terminal-empty">
        <strong>{{ rows.length ? "没有匹配的日志" : "等待运行日志" }}</strong>
        <p>{{ rows.length ? "试试其他关键词、级别或分类。" : "连接 NapCat 后收到的内容会显示在这里。" }}</p>
      </div>
    </div>

    <footer class="log-terminal-footer">
      <span class="log-terminal-count">显示 {{ visibleRows.length }} / {{ rows.length }} 条</span>
      <label class="log-terminal-follow-label">
        <input type="checkbox" class="log-terminal-follow" :checked="following" @change="setFollowing" />
        <span>跟随最新</span>
      </label>
      <div class="log-terminal-actions">
        <button type="button" class="log-terminal-copy" :disabled="copying || !visibleRows.length" @click="copyVisible">
          {{ copying ? "复制中…" : "复制可见日志" }}
        </button>
        <button type="button" class="log-terminal-bottom" @click="latest">到底部</button>
      </div>
      <span class="log-terminal-feedback" role="status" aria-live="polite">
        {{ feedback || (following ? "最新日志在下方" : "已暂停跟随，可继续查看历史日志") }}
      </span>
    </footer>
  </section>
</template>

<style scoped>
.log-terminal {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  color: var(--color-terminal-text);
  background: var(--color-terminal-bg);
  border: 1px solid var(--color-terminal-border);
  border-radius: var(--radius-lg);
  box-shadow: 0 10px 32px var(--color-shadow);
  font-size: 12px;
}
.log-terminal-header,
.log-terminal-toolbar,
.log-terminal-notice,
.log-terminal-footer {
  flex-shrink: 0;
}
.log-terminal-header,
.log-terminal-title,
.log-terminal-status,
.log-terminal-footer,
.log-terminal-actions,
.log-terminal-follow-label {
  display: flex;
  align-items: center;
}
.log-terminal-header {
  background: var(--color-surface);
  justify-content: space-between;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--color-terminal-border);
}
.log-terminal-title {
  gap: 10px;
  min-width: 0;
}
.terminal-bezel-dots {
  display: inline-flex;
  gap: 5px;
  margin-right: 2px;
}
.terminal-bezel-dots i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-border-strong);
}
.terminal-bezel-dots i:first-child {
  background: var(--color-accent-border);
}
.log-terminal-title h2 {
  margin: 0;
  color: var(--color-text);
  font-size: 14px;
  font-weight: 700;
}
.log-terminal-readonly {
  padding: 2px 8px;
  color: var(--color-terminal-muted);
  border: 1px solid var(--color-terminal-border);
  border-radius: 999px;
  background: var(--color-terminal-bg);
  font-size: 10px;
  font-weight: 600;
}
.log-terminal-status {
  gap: 7px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-terminal-border);
  background: var(--color-terminal-control);
  color: var(--color-terminal-muted);
  white-space: nowrap;
  font-size: 11px;
  font-weight: 500;
}
.log-terminal-status i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-terminal-muted);
}
.log-terminal-status.is-live {
  border-color: var(--color-success-border);
  background: var(--color-success-soft);
  color: var(--color-terminal-success);
}
.log-terminal-status.is-live i {
  background: var(--color-terminal-success);
  box-shadow: 0 0 0 3px var(--color-success-ring);
}
.log-terminal-toolbar {
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-terminal-border);
  display: grid;
  grid-template-columns: minmax(12rem, 1fr) repeat(2, minmax(7.5rem, 9.5rem)) auto;
  align-items: center;
  gap: 10px;
  padding: 11px 18px;
}
.log-terminal-search,
.log-terminal button {
  box-sizing: border-box;
  min-width: 0;
  font: inherit;
  border: 1px solid var(--color-terminal-border);
  border-radius: 10px;
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.log-terminal-search {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  color: var(--color-terminal-text);
  background: var(--color-terminal-control);
  color-scheme: inherit;
  outline: none;
}
.log-terminal-search:focus {
  border-color: var(--color-focus);
  box-shadow: 0 0 0 3px var(--color-accent-soft);
}
.log-terminal-toolbar input::placeholder {
  color: var(--color-terminal-muted);
}
.log-terminal button {
  height: 34px;
  padding: 0 12px;
  color: var(--color-terminal-text);
  background: var(--color-terminal-control);
  cursor: pointer;
  font-weight: 500;
}
.log-terminal button:hover:not(:disabled) {
  border-color: var(--color-accent-border);
  background: var(--color-terminal-control-hover);
  color: var(--color-accent);
}
.log-terminal button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.log-terminal :is(button, .log-terminal-search, .log-terminal-follow, .log-terminal-scroll):focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}
.log-terminal-notice {
  margin: 0;
  padding: 8px 18px;
  background: var(--color-warning-soft);
  border-bottom: 1px solid var(--color-warning-border);
  color: var(--color-terminal-warning);
  font-size: 11px;
  font-weight: 500;
}
.log-terminal-scroll {
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  overflow-anchor: none;
  padding: 8px 18px;
  scrollbar-color: var(--color-terminal-muted) var(--color-terminal-bg);
  scrollbar-width: thin;
}
.log-terminal-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 8px;
}
.log-terminal-row {
  min-width: 0;
  padding: 11px 14px;
  border: 1px solid var(--color-terminal-border);
  border-left: 3px solid var(--color-terminal-info);
  border-radius: 10px;
  background: var(--color-terminal-control);
  font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
  line-height: 1.65;
  animation: rowArrival 200ms var(--ease-spring) both;
}
.log-terminal-row.tone-success { border-left-color: var(--color-terminal-success); }
.log-terminal-row.tone-warning { border-left-color: var(--color-terminal-warning); }
.log-terminal-row.tone-error { border-left-color: var(--color-terminal-danger); }
.log-terminal-row.tone-debug { border-left-color: var(--color-terminal-debug); }
.log-terminal-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  color: var(--color-terminal-muted);
  font-size: 11px;
}
.log-terminal-level-tag {
  font-weight: 700;
}
.log-terminal-level-tag.is-info { color: var(--color-terminal-info); }
.log-terminal-level-tag.is-success { color: var(--color-terminal-success); }
.log-terminal-level-tag.is-warning { color: var(--color-terminal-warning); }
.log-terminal-level-tag.is-error { color: var(--color-terminal-danger); }
.log-terminal-level-tag.is-debug { color: var(--color-terminal-debug); }
.log-terminal-category-tag {
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--color-terminal-bg);
  border: 1px solid var(--color-terminal-border);
  color: var(--color-terminal-details);
  overflow-wrap: anywhere;
}
.log-terminal-message,
.log-terminal-details {
  margin: 7px 0 0;
  max-width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  tab-size: 2;
  font: inherit;
}
.log-terminal-message {
  color: var(--color-terminal-text);
}
.log-terminal-details {
  padding: 8px 12px;
  border-radius: 8px;
  border-left: 2px solid var(--color-terminal-border);
  background: var(--color-terminal-bg);
  color: var(--color-terminal-details);
  font-size: 11px;
}
.log-terminal-empty {
  display: flex;
  min-height: 100%;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 8px;
  padding: 24px 12px;
  text-align: center;
  color: var(--color-terminal-muted);
}
.log-terminal-empty strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-terminal-text);
}
.log-terminal-empty p {
  margin: 0;
  line-height: 1.7;
}
.log-terminal-footer {
  background: var(--color-surface);
  gap: 10px 16px;
  flex-wrap: wrap;
  padding: 11px 18px;
  border-top: 1px solid var(--color-terminal-border);
  color: var(--color-terminal-muted);
  font-size: 11px;
}
.log-terminal-count {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--color-text-secondary);
}
.log-terminal-follow-label {
  gap: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.log-terminal-follow {
  accent-color: var(--color-accent);
  margin: 0;
}
.log-terminal-actions {
  gap: 8px;
  margin-left: auto;
}
.log-terminal-feedback {
  flex-basis: 100%;
  min-height: 1.4em;
  overflow-wrap: anywhere;
  color: var(--color-terminal-muted);
}
@media (max-width: 800px) {
  .log-terminal { min-height: 440px; height: min(74dvh, 560px); }
  .log-terminal-header { padding: 10px 12px; }
  .log-terminal-toolbar { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 7px; padding: 9px 12px; }
  .log-terminal-search { grid-column: 1 / -1; }
  .log-terminal-notice { padding: 7px 12px; }
  .log-terminal-scroll { padding: 8px 12px; min-height: 220px; }
  .log-terminal-footer { padding: 9px 12px; gap: 7px 10px; }
  .log-terminal-actions { margin-left: 0; }
}
@media (max-height: 450px) {
  .log-terminal { min-height: 300px; height: 340px; }
  .log-terminal-header, .log-terminal-toolbar, .log-terminal-footer { padding: 7px 12px; }
  .log-terminal-scroll { padding: 6px 12px; min-height: 150px; }
}
</style>
