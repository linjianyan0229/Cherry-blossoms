import { onScopeDispose, ref } from 'vue'
import { createThemeController } from '../utils/theme.js'

let controller

export function initializeTheme() {
  controller ??= createThemeController(globalThis.window)
  controller.start()
  return controller
}

export function useTheme() {
  const state = initializeTheme()
  const preference = ref(state.preference)
  const theme = ref(state.theme)
  const unsubscribe = state.subscribe(value => {
    preference.value = value.preference
    theme.value = value.theme
  })
  onScopeDispose(unsubscribe)
  return { preference, theme, setPreference: state.setPreference }
}

if (import.meta.hot) import.meta.hot.dispose(() => controller?.stop())
