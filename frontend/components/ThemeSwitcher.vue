<script setup>
import { computed, ref } from "vue";
import { useTheme } from "../composables/useTheme.js";

const { preference, theme, setPreference } = useTheme();
const menuOpen = ref(false);
const options = [
  { value: "light", label: "浅色", description: "明亮清晰的日间外观", icon: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" },
  { value: "dark", label: "深色", description: "柔和舒适的深色外观", icon: "M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z" },
  { value: "system", label: "跟随系统", description: "随设备外观自动切换", icon: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 21h8M12 17v4" },
];
const selected = computed(() => options.find(option => option.value === preference.value) || options[2]);
const currentAppearance = computed(() => theme.value === "dark" ? "深色" : "浅色");
const accessibleLabel = computed(() => `颜色主题，当前${selected.value.label}${preference.value === "system" ? `（${currentAppearance.value}）` : ""}`);
</script>

<template>
  <el-dropdown
    class="theme-dropdown"
    trigger="click"
    placement="bottom-end"
    popper-class="theme-menu-popper"
    :show-arrow="false"
    :show-timeout="0"
    :hide-timeout="0"
    :persistent="false"
    :hide-on-click="true"
    @command="setPreference"
    @visible-change="menuOpen = $event"
  >
    <button
      type="button"
      class="theme-switcher"
      :class="{ 'is-open': menuOpen }"
      :aria-label="accessibleLabel"
      :aria-expanded="menuOpen"
      aria-haspopup="menu"
      :title="accessibleLabel"
    >
      <svg class="theme-switcher-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="selected.icon" /></svg>
      <span class="theme-switcher-label">{{ selected.label }}</span>
      <svg class="theme-switcher-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    <template #dropdown>
      <el-dropdown-menu class="theme-menu" aria-label="颜色主题">
        <el-dropdown-item
          v-for="option in options"
          :key="option.value"
          class="theme-option"
          :class="{ 'is-selected': preference === option.value }"
          :command="option.value"
          :text-value="option.label"
          :data-theme-option="option.value"
          :aria-current="preference === option.value ? 'true' : undefined"
        >
          <span class="theme-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path :d="option.icon" /></svg></span>
          <span class="theme-option-copy">
            <span class="theme-option-title">{{ option.label }}</span>
            <span class="theme-option-description">{{ option.description }}<template v-if="option.value === 'system'"> · 当前{{ currentAppearance }}</template></span>
          </span>
          <svg v-if="preference === option.value" class="theme-option-check" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-label="当前选择"><path d="m4.5 10 3.5 3.5 7.5-7.5" /></svg>
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<style scoped>
.theme-dropdown { display: inline-flex; flex-shrink: 0; max-width: 100%; }
.theme-switcher { display: inline-flex; align-items: center; justify-content: center; gap: 7px; flex-shrink: 0; min-width: 112px; height: 35px; padding: 0 10px; border: 1px solid var(--color-border); border-radius: 8px; background: var(--color-surface); color: var(--color-text-secondary); cursor: pointer; font: 11px var(--el-font-family); transition: background-color .16s, border-color .16s, color .16s; }
.theme-switcher:hover { background: var(--color-surface-hover); border-color: var(--color-border-strong); color: var(--color-text); }
.theme-switcher.is-open { background: var(--color-accent-soft); border-color: var(--color-accent-border); color: var(--color-accent); }
.theme-switcher:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.theme-switcher-icon { width: 15px; height: 15px; flex-shrink: 0; pointer-events: none; }
.theme-switcher-label { flex: 1; white-space: nowrap; }
.theme-switcher-chevron { width: 12px; height: 12px; flex-shrink: 0; color: var(--color-text-muted); transition: transform .16s; }
.is-open .theme-switcher-chevron { transform: rotate(180deg); }
:global(.theme-menu-popper.el-popper) { width: 244px; max-width: calc(100vw - 24px); padding: 4px; border: 1px solid var(--color-border); border-radius: 14px; background: var(--color-surface-raised); color: var(--color-text); box-shadow: 0 12px 32px var(--color-shadow); }
:global(.theme-menu-popper .theme-menu) { padding: 2px; border-radius: 10px; background: var(--color-transparent); }
:global(.theme-menu-popper .theme-option) { display: flex; align-items: center; gap: 10px; min-height: 57px; margin: 2px 0; padding: 9px 10px; border-radius: 9px; color: var(--color-text-secondary); line-height: 1.45; white-space: normal; }
:global(.theme-menu-popper .theme-option:not(.is-disabled):hover),
:global(.theme-menu-popper .theme-option:not(.is-disabled):focus) { background: var(--color-surface-hover); color: var(--color-text); }
:global(.theme-menu-popper .theme-option.is-selected),
:global(.theme-menu-popper .theme-option.is-selected:not(.is-disabled):focus),
:global(.theme-menu-popper .theme-option.is-selected:not(.is-disabled):hover) { background: var(--color-accent-soft); }
:global(.theme-menu-popper .theme-option:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: -2px; }
.theme-option-icon { display: grid; place-items: center; flex: 0 0 30px; width: 30px; height: 30px; border-radius: 8px; background: var(--color-surface-muted); color: var(--color-text-secondary); }
.theme-option-icon svg { width: 17px; height: 17px; }
.theme-option-copy { display: flex; flex: 1; flex-direction: column; gap: 3px; min-width: 0; }
.theme-option-title { font-size: 12px; font-weight: 600; color: var(--color-text); }
.theme-option-description { color: var(--color-text-muted); font-size: 10px; overflow-wrap: anywhere; }
.is-selected .theme-option-icon,
.is-selected .theme-option-title { color: var(--color-accent); }
.theme-option-check { flex: 0 0 16px; width: 16px; height: 16px; color: var(--color-accent); }
@media (max-width: 480px) {
  .theme-switcher { min-width: 32px; width: 32px; height: 32px; padding: 0; border-radius: 50%; }
  .theme-switcher-label, .theme-switcher-chevron { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .theme-switcher, .theme-switcher-chevron { transition: none; }
}
</style>
