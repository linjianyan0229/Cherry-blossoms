import { h } from 'vue'

export const captures = []
export function resetCaptures() { captures.length = 0 }

export default {
  props: { modelValue: null, options: null, disabled: Boolean, ariaLabel: String, filterable: Boolean, compact: Boolean, placement: String },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const entry = { props, choose: value => emit('update:modelValue', value) }
    captures.push(entry)
    return () => h('div', { role: 'combobox', class: ['app-select', { 'app-select--compact': props.compact }], value: props.modelValue, disabled: props.disabled, 'aria-label': props.ariaLabel, onChange: event => { emit('update:modelValue', event.target.value); emit('change', event.target.value) } }, props.options.map(option => h('span', option.label + ' ' + (option.description || ''))))
  },
}
