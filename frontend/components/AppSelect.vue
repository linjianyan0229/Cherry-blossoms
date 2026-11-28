<script setup>
import { computed } from "vue";
import { ElOption, ElSelect } from "element-plus";
import "element-plus/es/components/select/style/css";

defineOptions({ inheritAttrs: false });
const props = defineProps({
  modelValue: { type: [String, Number, Boolean], default: "" },
  options: { type: Array, default: () => [] },
  disabled: Boolean,
  filterable: Boolean,
  compact: Boolean,
  ariaLabel: { type: String, required: true },
  placeholder: { type: String, default: "请选择" },
  placement: { type: String, default: "bottom-start" },
});
const emit = defineEmits(["update:modelValue", "change", "visible-change"]);
const selected = computed(() => props.options.find(option => option.value === props.modelValue));
const rich = computed(() => props.options.some(option => option.description));
</script>

<template>
  <el-select
    v-bind="$attrs"
    class="app-select"
    :class="{ 'app-select--compact': compact }"
    :model-value="modelValue"
    :empty-values="[null, undefined]"
    :disabled="disabled"
    :filterable="filterable"
    :aria-label="ariaLabel"
    :placeholder="placeholder"
    :placement="placement"
    :fit-input-width="!compact"
    :popper-class="['app-select-popper', { 'app-select-popper--rich': rich }]"
    :offset="6"
    :show-arrow="false"
    :teleported="true"
    :persistent="false"
    no-data-text="暂无可选项"
    no-match-text="没有匹配的选项"
    @update:model-value="emit('update:modelValue', $event)"
    @change="emit('change', $event)"
    @visible-change="emit('visible-change', $event)"
  >
    <template v-if="selected?.icon" #prefix>
      <svg class="app-select-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="selected.icon" /></svg>
    </template>
    <el-option v-for="option in options" :key="option.value" :value="option.value" :label="option.label" :disabled="option.disabled">
      <span v-if="option.icon" class="app-select-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path :d="option.icon" /></svg></span>
      <span class="app-select-option-copy"><span class="app-select-option-label">{{ option.label }}</span><span v-if="option.description" class="app-select-option-description">{{ option.description }}</span></span>
      <svg class="app-select-option-check" :class="{ 'is-selected': modelValue === option.value }" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 10 3.5 3.5 7.5-7.5" /></svg>
    </el-option>
  </el-select>
</template>
