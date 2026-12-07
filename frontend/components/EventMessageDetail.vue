<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { eventMessageSegments, safeMediaUrl } from "../utils/event-media.js";

const props = defineProps({
  item: { type: Object, required: true },
  segmentIndex: { type: Number, default: null },
  initialSegmentIndex: { type: Number, default: null },
});
const selectedSegmentIndex = computed(() => props.segmentIndex ?? props.initialSegmentIndex);
const segments = computed(() => eventMessageSegments(props.item).filter(segment => selectedSegmentIndex.value === null || segment.index === selectedSegmentIndex.value));
const resources = ref({});
const failedCardImages = ref({});
const previewSegment = ref(null);
const imageRows = computed(() => segments.value.filter(segment => segment.type === "image" && resource(segment).src && resource(segment).status === "ready"));
const previewUrls = computed(() => imageRows.value.map(segment => resource(segment).src));
const previewIndex = computed(() => imageRows.value.findIndex(segment => segment.index === previewSegment.value));
let mounted = false;
let generation = 0;
let queue = [];
let active = 0;
const controllers = new Map();

function mediaLabel(segment) {
  return segment.type === "video" ? "视频" : "图片";
}
function resource(segment) {
  return resources.value[segment.index] || { src: "", poster: "", status: "unavailable", attempt: 0 };
}
function canResolve(segment) {
  return Boolean(props.item?.id && props.item?.source !== "preview" && segment.canResolve);
}
function cancelRequests() {
  generation += 1;
  for (const [controller, timeout] of controllers) {
    clearTimeout(timeout);
    controller.abort();
  }
  controllers.clear();
  queue = [];
  active = 0;
}
function reset() {
  cancelRequests();
  previewSegment.value = null;
  failedCardImages.value = {};
  resources.value = Object.fromEntries(segments.value.filter(segment => ["image", "video"].includes(segment.type)).map(segment => {
    const src = safeMediaUrl(segment.src);
    return [segment.index, { src, poster: safeMediaUrl(segment.poster), status: src ? "ready" : "unavailable", attempt: 0, message: "" }];
  }));
  if (mounted) for (const segment of segments.value) {
    if (["image", "video"].includes(segment.type) && !resource(segment).src && canResolve(segment)) enqueue(segment);
  }
}
function enqueue(segment) {
  const current = resource(segment);
  if (["queued", "loading"].includes(current.status)) return;
  current.status = "queued";
  current.message = "";
  queue.push({ segment, eventId: String(props.item.id), generation });
  pump();
}
function pump() {
  while (active < 3 && queue.length) {
    const job = queue.shift();
    if (job.generation !== generation) continue;
    active += 1;
    resolveMedia(job).finally(() => {
      if (job.generation !== generation) return;
      active -= 1;
      pump();
    });
  }
}
async function resolveMedia(job) {
  const controller = new AbortController();
  const current = resource(job.segment);
  current.status = "loading";
  current.attempt += 1;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);
  controllers.set(controller, timeout);
  try {
    const response = await fetch(`/api/events/${encodeURIComponent(job.eventId)}/media?segment=${job.segment.index}`, {
      credentials: "same-origin", cache: "no-store", signal: controller.signal,
    });
    if (job.generation !== generation) return;
    if (!response.ok) {
      const message = response.status === 401 ? "登录已过期，请重新登录后查看。"
        : response.status === 404 ? "该事件或媒体已过期，请查看新收到的消息。"
          : response.status === 429 ? "媒体请求较多，请稍后重试。"
            : response.status === 503 ? "网关暂不可用，请稍后重试。"
              : response.status === 504 ? "获取媒体超时，请稍后重试。"
                : "暂时无法获取媒体，请稍后重试。";
      throw new Error(message);
    }
    const data = await response.json();
    if (job.generation !== generation) return;
    const src = safeMediaUrl(data?.url);
    if (!src || data?.type !== job.segment.type) throw new Error("网关未返回可预览的媒体链接。");
    current.src = src;
    current.poster = safeMediaUrl(data?.poster) || safeMediaUrl(job.segment.poster);
    current.status = "ready";
    current.message = "";
  } catch (error) {
    if (job.generation !== generation) return;
    current.status = "error";
    current.message = timedOut ? "获取媒体超时，请稍后重试。"
      : error.name === "TypeError" ? "网络连接失败，请稍后重试。"
        : error.name === "SyntaxError" ? "网关返回的媒体信息不可用。"
          : error.message || "暂时无法获取媒体，请稍后重试。";
  } finally {
    clearTimeout(timeout);
    controllers.delete(controller);
  }
}
function failed(segment) {
  const current = resource(segment);
  current.status = "error";
  current.message = segment.type === "video"
    ? "视频暂时无法播放，链接可能已过期或浏览器不支持该格式。"
    : "图片加载失败，链接可能已过期。";
  if (previewSegment.value === segment.index) previewSegment.value = null;
}
function retry(segment) {
  if (canResolve(segment)) enqueue(segment);
  else {
    const current = resource(segment);
    if (!current.src) return;
    current.attempt += 1;
    current.status = "ready";
    current.message = "";
  }
}
watch([() => props.item, selectedSegmentIndex], reset, { immediate: true, flush: "sync" });
onMounted(() => { mounted = true; reset(); });
onBeforeUnmount(cancelRequests);
</script>

<template>
  <section class="detail-message" aria-label="消息内容">
    <template v-for="segment in segments" :key="segment.index">
      <p v-if="segment.type === 'text'" class="detail-message-text">{{ segment.text }}</p>
      <figure v-else-if="segment.type === 'image' || segment.type === 'video'" class="detail-message-media" :class="segment.type">
        <template v-if="resource(segment).status === 'ready' && resource(segment).src">
          <button v-if="segment.type === 'image'" type="button" class="detail-image-button" aria-label="查看图片大图" @click="previewSegment = segment.index">
            <img :key="resource(segment).attempt" :src="resource(segment).src" alt="消息中的图片" loading="lazy" referrerpolicy="no-referrer" @error="failed(segment)" />
            <span class="detail-image-zoom">点击放大查看</span>
          </button>
          <video v-else :key="resource(segment).attempt" :src="resource(segment).src" :poster="resource(segment).poster || undefined" controls playsinline preload="metadata" aria-label="消息中的视频" @error="failed(segment)">当前浏览器不支持视频播放。</video>
        </template>
        <div v-else class="detail-media-placeholder" :aria-busy="['loading', 'queued'].includes(resource(segment).status)">
          <strong>{{ mediaLabel(segment) }}</strong>
          <p v-if="['loading', 'queued'].includes(resource(segment).status)">正在安全获取{{ mediaLabel(segment) }}…</p>
          <p v-else>{{ resource(segment).message || `消息未提供可预览的${mediaLabel(segment)}链接。` }}</p>
          <button v-if="resource(segment).status === 'error' && (canResolve(segment) || resource(segment).src)" type="button" class="detail-media-retry" @click="retry(segment)">{{ canResolve(segment) ? '重新获取' : '重试加载' }}</button>
        </div>
        <figcaption>
          <span>{{ mediaLabel(segment) }}</span>
          <a v-if="resource(segment).src && segment.type === 'video'" :href="resource(segment).src" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开原视频 ↗</a>
        </figcaption>
      </figure>
      <article v-else-if="segment.previewType === 'card'" class="detail-message-card" aria-label="分享卡片">
        <template v-if="segment.card?.available">
          <img v-if="segment.card.image && !failedCardImages[segment.index]" class="detail-card-image" :src="segment.card.image" alt="卡片预览图" loading="lazy" referrerpolicy="no-referrer" @error="failedCardImages[segment.index] = true" />
          <div class="detail-card-copy">
            <span class="detail-card-source">{{ segment.card.source || '分享卡片' }}</span>
            <h3>{{ segment.card.title }}</h3>
            <p v-if="segment.card.description && segment.card.description !== segment.card.title">{{ segment.card.description }}</p>
            <a v-if="segment.card.url" :href="segment.card.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开链接<span aria-hidden="true"> ↗</span></a>
          </div>
        </template>
        <div v-else class="detail-media-placeholder">
          <strong>卡片暂不可用</strong>
          <p>暂时无法预览此卡片内容。</p>
        </div>
      </article>
      <span v-else class="detail-message-segment">{{ segment.label || '[消息]' }}</span>
    </template>
    <p v-if="!segments.length" class="detail-message-empty">{{ selectedSegmentIndex === null ? '空消息' : '此内容暂不可用。' }}</p>
    <el-image-viewer v-if="previewIndex >= 0" :url-list="previewUrls" :initial-index="previewIndex" :hide-on-click-modal="true" teleported @close="previewSegment = null" />
  </section>
</template>

<style scoped>
.detail-message {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
  margin: 18px 0;
  min-width: 0;
}
.detail-message-text {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 14px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-width: 100%;
}
.detail-message-segment {
  display: inline-flex;
  padding: 5px 10px;
  border: 1px solid var(--color-accent-border);
  border-radius: 8px;
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 12px;
  font-weight: 500;
  overflow-wrap: anywhere;
  max-width: 100%;
  box-sizing: border-box;
}
.detail-message-media {
  margin: 0;
  width: 100%;
  min-width: 0;
}
.detail-image-button {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  overflow: hidden;
  background: var(--color-surface-muted);
  cursor: zoom-in;
  transition: transform var(--dur-base) var(--ease-spring), box-shadow var(--dur-base) ease;
}
.detail-image-button:hover {
  transform: translateY(-1px);
  box-shadow: 0 12px 28px var(--color-shadow);
}
.detail-image-button:focus-visible,
.detail-media-retry:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 3px;
}
.detail-image-button img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 420px;
  object-fit: contain;
}
.detail-image-zoom {
  position: absolute;
  right: 10px;
  bottom: 10px;
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--color-media-label-bg);
  color: var(--color-media-label-text);
  font-size: 11px;
}
.detail-message-media video {
  display: block;
  width: 100%;
  max-height: 420px;
  border-radius: 14px;
  background: var(--color-media-bg);
}
.detail-message-media figcaption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 8px;
  color: var(--color-text-muted);
  font-size: 11px;
}
.detail-message-media figcaption a {
  color: var(--color-accent);
  font-weight: 600;
  text-decoration: none;
}
.detail-message-media figcaption a:hover {
  text-decoration: underline;
}
.detail-media-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 16px;
  min-height: 112px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 14px;
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  text-align: center;
}
.detail-media-placeholder strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}
.detail-media-placeholder p {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
}
.detail-media-retry {
  border: 1px solid var(--color-accent-border);
  background: var(--color-surface);
  color: var(--color-accent);
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.detail-media-retry:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.detail-message-empty {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 13px;
}
.detail-message-card {
  width: 100%;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: 16px;
  box-sizing: border-box;
  background: var(--color-surface-raised);
  box-shadow: 0 8px 24px var(--color-shadow);
}
.detail-card-image {
  display: block;
  width: 100%;
  max-height: 280px;
  object-fit: contain;
  background: var(--color-surface-muted);
}
.detail-card-copy {
  padding: 18px;
  overflow-wrap: anywhere;
}
.detail-card-source {
  display: inline-block;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: 10px;
  font-weight: 600;
}
.detail-card-copy h3 {
  margin: 10px 0 0;
  color: var(--color-text);
  font-size: 15px;
  line-height: 1.6;
  font-weight: 700;
}
.detail-card-copy p {
  margin: 8px 0 0;
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.8;
  white-space: pre-wrap;
}
.detail-card-copy a {
  display: inline-flex;
  align-items: center;
  margin-top: 14px;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.detail-card-copy a:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.detail-message-card > .detail-media-placeholder {
  border: 0;
  border-radius: 0;
}
@media (max-width: 760px) {
  .detail-image-button img,
  .detail-message-media video {
    max-height: 55vh;
  }
}
</style>
