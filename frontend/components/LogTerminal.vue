<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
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
      <div class="log-terminal-title"><h2>运行日志</h2><span class="log-terminal-readonly">只读</span></div>
      <span class="log-terminal-status" :class="{ 'is-live': liveStatus === 'connected' }"><i aria-hidden="true" />{{ statusLabel }}</span>
    </header>
    <div class="log-terminal-toolbar" aria-label="筛选日志">
      <input :value="query" type="search" class="log-terminal-search" placeholder="搜索日志或原始内容" aria-label="搜索日志" @input="query = $event.target.value" />
      <select :value="level" class="log-terminal-level" aria-label="日志级别" @change="level = $event.target.value">
        <option value="all">所有级别</option><option v-for="value in levels" :key="value" :value="value">{{ logLevelLabel(value) }}</option>
      </select>
      <select :value="category" class="log-terminal-category" aria-label="日志分类" @change="category = $event.target.value">
        <option value="all">所有分类</option><option v-for="value in categories" :key="value" :value="value">{{ logCategoryLabel(value) }}</option>
      </select>
      <button type="button" class="log-terminal-reset" @click="resetFilters">重置</button>
    </div>
    <p v-if="liveStatus !== 'connected'" class="log-terminal-notice">{{ statusLabel }}，保留最近收到的日志。</p>
    <div ref="viewport" class="log-terminal-scroll" role="log" aria-label="运行日志内容，最新日志在下方" :aria-live="following ? 'polite' : 'off'" aria-relevant="additions text" aria-atomic="false" tabindex="0" @scroll="handleScroll">
      <ol v-if="visibleRows.length" class="log-terminal-list">
        <li v-for="row in visibleRows" :key="row.key" class="log-terminal-row" :data-log-id="row.key" :data-level="row.level">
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
      <label class="log-terminal-follow-label"><input type="checkbox" class="log-terminal-follow" :checked="following" @change="setFollowing" />跟随最新</label>
      <div class="log-terminal-actions">
        <button type="button" class="log-terminal-copy" :disabled="copying || !visibleRows.length" @click="copyVisible">{{ copying ? "复制中…" : "复制可见日志" }}</button>
        <button type="button" class="log-terminal-bottom" @click="latest">到底部</button>
      </div>
      <span class="log-terminal-feedback" role="status" aria-live="polite">{{ feedback || (following ? "最新日志在下方" : "已暂停跟随，可继续查看历史日志") }}</span>
    </footer>
  </section>
</template>

<style scoped>
.log-terminal { display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; overflow: hidden; color: var(--color-terminal-text); background: var(--color-terminal-bg); border: 1px solid var(--color-terminal-border); border-radius: 12px; font-size: 12px; }
.log-terminal-header, .log-terminal-toolbar, .log-terminal-notice, .log-terminal-footer { flex-shrink: 0; }
.log-terminal-header, .log-terminal-title, .log-terminal-status, .log-terminal-footer, .log-terminal-actions, .log-terminal-follow-label { display: flex; align-items: center; }
.log-terminal-header { justify-content: space-between; gap: 12px; padding: 15px 18px; border-bottom: 1px solid var(--color-terminal-border); }
.log-terminal-title { gap: 10px; min-width: 0; }
.log-terminal-title h2 { margin: 0; color: var(--color-terminal-text); font-size: 15px; font-weight: 600; }
.log-terminal-readonly { padding: 2px 6px; color: var(--color-terminal-muted); border: 1px solid var(--color-terminal-border); border-radius: 4px; font-size: 10px; }
.log-terminal-status { gap: 6px; color: var(--color-terminal-muted); white-space: nowrap; font-size: 11px; }
.log-terminal-status i { width: 6px; height: 6px; border-radius: 50%; background: var(--color-terminal-muted); }
.log-terminal-status.is-live { color: var(--color-terminal-success); }
.log-terminal-status.is-live i { background: var(--color-terminal-success); }
.log-terminal-toolbar { display: grid; grid-template-columns: minmax(12rem, 1fr) repeat(2, minmax(7rem, 9rem)) auto; align-items: center; gap: 8px; padding: 12px 18px; }
.log-terminal-toolbar input, .log-terminal-toolbar select, .log-terminal button { box-sizing: border-box; min-width: 0; font: inherit; border: 1px solid var(--color-terminal-border); border-radius: 5px; }
.log-terminal-toolbar input, .log-terminal-toolbar select { width: 100%; height: 33px; padding: 0 9px; color: var(--color-terminal-text); background: var(--color-terminal-control); color-scheme: inherit; }
.log-terminal-toolbar input::placeholder { color: var(--color-terminal-muted); }
.log-terminal button { padding: 7px 10px; color: var(--color-terminal-text); background: var(--color-terminal-control); cursor: pointer; line-height: 1.35; }
.log-terminal button:hover:not(:disabled) { color: var(--color-terminal-text); background: var(--color-terminal-control-hover); }
.log-terminal button:disabled { opacity: .45; cursor: not-allowed; }
.log-terminal :is(button, input, select, .log-terminal-scroll):focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.log-terminal-notice { margin: 0; padding: 0 18px 10px; color: var(--color-terminal-warning); font-size: 11px; }
.log-terminal-scroll { box-sizing: border-box; flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; overflow-anchor: none; padding: 0 18px; scrollbar-color: var(--color-terminal-muted) var(--color-terminal-bg); scrollbar-width: thin; }
.log-terminal-list { margin: 0; padding: 0; list-style: none; }
.log-terminal-row { min-width: 0; padding: 12px 0; border-bottom: 1px solid var(--color-terminal-border); font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace; line-height: 1.65; }
.log-terminal-row:last-child { border-bottom: 0; }
.log-terminal-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--color-terminal-muted); font-size: 10px; }
.log-terminal-level-tag.is-info { color: var(--color-terminal-info); }
.log-terminal-level-tag.is-success { color: var(--color-terminal-success); }
.log-terminal-level-tag.is-warning { color: var(--color-terminal-warning); }
.log-terminal-level-tag.is-error { color: var(--color-terminal-danger); }
.log-terminal-level-tag.is-debug { color: var(--color-terminal-debug); }
.log-terminal-category-tag { color: var(--color-terminal-details); overflow-wrap: anywhere; }
.log-terminal-message, .log-terminal-details { margin: 6px 0 0; max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; tab-size: 2; font: inherit; }
.log-terminal-message { color: var(--color-terminal-text); }
.log-terminal-details { padding-left: 12px; border-left: 2px solid var(--color-terminal-border); color: var(--color-terminal-details); font-size: 11px; }
.log-terminal-empty { display: flex; min-height: 100%; flex-direction: column; justify-content: center; align-items: center; gap: 8px; text-align: center; color: var(--color-terminal-muted); }
.log-terminal-empty strong { font-weight: 500; color: var(--color-terminal-text); }
.log-terminal-empty p { margin: 0; line-height: 1.7; }
.log-terminal-footer { gap: 10px 16px; flex-wrap: wrap; padding: 12px 18px; border-top: 1px solid var(--color-terminal-border); color: var(--color-terminal-muted); font-size: 11px; }
.log-terminal-count { white-space: nowrap; }
.log-terminal-follow-label { gap: 6px; cursor: pointer; white-space: nowrap; }
.log-terminal-follow { accent-color: var(--color-focus); margin: 0; }
.log-terminal-actions { gap: 7px; margin-left: auto; }
.log-terminal-feedback { flex-basis: 100%; min-height: 1.4em; overflow-wrap: anywhere; color: var(--color-terminal-muted); }
@media (max-width: 800px) {
  .log-terminal-header { padding: 13px 12px; }
  .log-terminal-toolbar { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px; padding: 10px 12px; }
  .log-terminal-search { grid-column: 1 / -1; }
  .log-terminal-notice { padding: 0 12px 10px; }
  .log-terminal-scroll { padding: 0 12px; }
  .log-terminal-footer { padding: 10px 12px; gap: 10px 12px; }
  .log-terminal-actions { margin-left: 0; }
}
@media (max-height: 450px) {
  .log-terminal-header, .log-terminal-toolbar, .log-terminal-footer { padding: 8px 12px; }
  .log-terminal-scroll { padding: 0 12px; }
}
</style>
