<script setup>
import { computed } from "vue";
import AppSelect from "./AppSelect.vue";
import { useTheme } from "../composables/useTheme.js";

const { preference, theme, setPreference } = useTheme();

const options = [
  { value: "light", label: "浅色", description: "明亮清晰的日间外观", icon: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" },
  { value: "dark", label: "深色", description: "柔和舒适的深色外观", icon: "M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z" },
  { value: "system", label: "跟随系统", description: "随设备外观自动切换", icon: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 21h8M12 17v4" },
];
const selected = computed(() => options.find(option => option.value === preference.value) || options[2]);
const currentAppearance = computed(() => theme.value === "dark" ? "深色" : "浅色");
const accessibleLabel = computed(() => `颜色主题，当前${selected.value.label}${preference.value === "system" ? `（${currentAppearance.value}）` : ""}`);
const menuOptions = computed(() => options.map(option => ({ ...option, description: option.description + (option.value === "system" ? " · 当前" + currentAppearance.value : "") })));
</script>

<template>
  <AppSelect class="theme-switcher" :model-value="preference" :options="menuOptions" :aria-label="accessibleLabel" :title="accessibleLabel" placement="bottom-end" compact @update:model-value="setPreference" />
</template>
