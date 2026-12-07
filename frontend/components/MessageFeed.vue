<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getReceivedMessages, scrollMessageFeedToBottom } from "../utils/messages.js";
import AppSelect from "./AppSelect.vue";

const props = defineProps({
  items: { type: Array, default: () => [] },
  selfId: { type: [String, Number], default: "" },
});
const emit = defineEmits(["preview"]);
const viewport = ref(null);
let resizeObserver;
const rows = computed(() => getReceivedMessages(props.items, props.selfId));
const query = ref("");
const conversationType = ref("");
const conversationOptions = [
  { value: "", label: "全部消息" },
  { value: "private", label: "私聊" },
  { value: "group", label: "群聊" },
];
const filtering = computed(() => Boolean(query.value.trim() || conversationType.value));
const visibleRows = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase();
  return rows.value.filter(row => (!conversationType.value || row.kind === conversationType.value)
    && (!keyword || [row.text, row.sender, row.senderId, row.groupId].some(value => value.toLocaleLowerCase().includes(keyword))));
});
function clearFilters() { query.value = ""; conversationType.value = ""; }
const hasAccount = computed(() => props.selfId !== null && props.selfId !== undefined && String(props.selfId).trim() !== "");

async function scrollToLatest() {
  await nextTick();
  scrollMessageFeedToBottom(viewport.value);
}

onMounted(() => {
  scrollToLatest();
  if (typeof ResizeObserver !== "undefined" && viewport.value) {
    resizeObserver = new ResizeObserver(scrollToLatest);
    resizeObserver.observe(viewport.value);
  }
});
onBeforeUnmount(() => resizeObserver?.disconnect());
watch(rows, scrollToLatest, { flush: "post" });
watch([query, conversationType], scrollToLatest, { flush: "post" });
watch(() => props.selfId, clearFilters);
</script>

<template>
  <section class="message-feed" aria-label="收到的消息">
    <div class="message-feed-heading">
      <div>
        <h2>实时消息流</h2>
        <p>当前账号真实接收的私聊与群聊 · 最新在底部</p>
      </div>
      <span class="message-feed-count" role="status">{{ filtering ? `${visibleRows.length} / ${rows.length}` : rows.length }} 条</span>
    </div>
    <div class="message-feed-toolbar" role="search" aria-label="查找收到的消息">
      <input
        :value="query"
        type="search"
        class="message-feed-search"
        aria-label="搜索消息、昵称或号码"
        placeholder="搜索正文、昵称、QQ 号或群号…"
        autocomplete="off"
        @input="query = $event.target.value"
        @keydown.esc="query = ''"
      />
      <AppSelect v-model="conversationType" class="message-feed-filter" :options="conversationOptions" aria-label="消息会话类型" />
      <button v-if="filtering" type="button" class="message-feed-reset" aria-label="清除消息筛选" @click="clearFilters">重置</button>
    </div>
    <div
      ref="viewport"
      class="message-feed-scroll"
      role="log"
      aria-label="当前账号收到的群聊和私聊消息"
      aria-live="polite"
      aria-relevant="additions text"
      aria-atomic="false"
      tabindex="0"
    >
      <ol v-if="visibleRows.length" class="message-feed-list">
        <li
          v-for="row in visibleRows"
          :key="row.key"
          class="message-feed-item"
          :class="row.kind === 'private' ? 'is-private' : 'is-group'"
        >
          <div class="message-feed-meta">
            <span class="message-feed-kind" :class="row.kind">{{ row.kindLabel }}</span>
            <strong class="message-feed-sender">{{ row.sender }}</strong>
            <span v-if="row.senderId && row.senderId !== row.sender" class="message-feed-sender-id">QQ {{ row.senderId }}</span>
            <span v-if="row.kind === 'group'" class="message-feed-context">群 {{ row.groupId || "未知" }}</span>
            <time class="message-feed-time" :datetime="row.datetime">{{ row.time }}</time>
          </div>
          <p class="message-feed-body">{{ row.text }}</p>
          <div v-if="row.previews.length" class="message-feed-previews">
            <button
              v-for="segment in row.previews"
              :key="segment.index"
              type="button"
              class="message-feed-preview"
              :class="`is-${segment.type}`"
              @click="emit('preview', { item: row.item, segmentIndex: segment.index })"
            >{{ segment.type === "image" ? "预览图片" : segment.type === "video" ? "预览视频" : "预览卡片" }}</button>
          </div>
        </li>
      </ol>
      <div v-else class="message-feed-empty">
        <strong>{{ filtering ? "没有匹配的消息" : hasAccount ? "还没有收到消息" : "等待当前机器人账号" }}</strong>
        <p>{{ filtering ? "换个关键词，或重置筛选查看全部消息。" : hasAccount ? "该账号收到的群聊和私聊消息会实时显示在这里。" : "连接机器人后，将显示该账号收到的群聊和私聊消息。" }}</p>
      </div>
    </div>
  </section>
</template>
