<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getReceivedMessages, scrollMessageFeedToBottom } from "../utils/messages.js";

const props = defineProps({
  items: { type: Array, default: () => [] },
  selfId: { type: [String, Number], default: "" },
});
const emit = defineEmits(["preview"]);
const viewport = ref(null);
let resizeObserver;
const rows = computed(() => getReceivedMessages(props.items, props.selfId));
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
</script>

<template>
  <section class="message-feed" aria-label="收到的消息">
    <div class="message-feed-heading">
      <div>
        <h2>消息日志</h2>
        <p>群聊与私聊 · 最新消息在下方</p>
      </div>
      <span class="message-feed-count">{{ rows.length }} 条</span>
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
      <ol v-if="rows.length" class="message-feed-list">
        <li v-for="row in rows" :key="row.key" class="message-feed-item">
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
        <strong>{{ hasAccount ? "还没有收到消息" : "等待当前机器人账号" }}</strong>
        <p>{{ hasAccount ? "该账号收到的群聊和私聊消息会实时显示在这里。" : "连接机器人后，将显示该账号收到的群聊和私聊消息。" }}</p>
      </div>
    </div>
  </section>
</template>
