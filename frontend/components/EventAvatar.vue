<script setup>
import { computed, ref } from "vue";
import { eventAvatar } from "../utils/event-media.js";

const props = defineProps({
  item: { type: Object, required: true },
  size: { type: Number, default: 44 },
});
const avatar = computed(() => eventAvatar(props.item));
const failedPrimary = ref("");
const failedSecondary = ref("");
</script>

<template>
  <span
    class="event-avatar"
    :class="{ 'is-group': avatar.isGroup }"
    :style="{ '--event-avatar-size': `${size}px` }"
    role="img"
    :aria-label="avatar.label"
  >
    <span class="event-avatar-main">
      <img
        v-if="avatar.primary && failedPrimary !== avatar.primary"
        :src="avatar.primary"
        alt=""
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="failedPrimary = avatar.primary"
      />
      <span v-else aria-hidden="true">{{ avatar.isGroup ? "群" : "私" }}</span>
    </span>
    <span v-if="avatar.isGroup && avatar.secondary" class="event-avatar-sender" title="发送者头像">
      <img
        v-if="failedSecondary !== avatar.secondary"
        :src="avatar.secondary"
        alt=""
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="failedSecondary = avatar.secondary"
      />
      <span v-else aria-hidden="true">人</span>
    </span>
  </span>
</template>

<style scoped>
.event-avatar {
  display: inline-block;
  position: relative;
  width: var(--event-avatar-size);
  height: var(--event-avatar-size);
  flex: 0 0 var(--event-avatar-size);
}
.event-avatar-main,
.event-avatar-sender {
  display: grid;
  place-items: center;
  overflow: hidden;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  border: 1px solid var(--color-border);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 14px;
  font-weight: 650;
}
.is-group .event-avatar-main {
  border-radius: 14px;
  background: var(--color-info-soft);
  color: var(--color-info);
}
.event-avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.event-avatar-sender {
  position: absolute;
  right: -4px;
  bottom: -4px;
  width: 21px;
  height: 21px;
  border: 2px solid var(--color-surface);
  font-size: 9px;
}
</style>
