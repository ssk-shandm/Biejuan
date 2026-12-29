import type { InjectionKey, Ref } from 'vue'
import { inject } from 'vue'

export type ModelSettingsContext = {
  isSaving: Ref<boolean>
  message: Ref<string>
  messageType: Ref<'success' | 'error'>
  showMessage: (text: string, type: 'success' | 'error') => void
  siliconMessage: Ref<string>
  siliconError: Ref<boolean>
  showSiliconMessage: (text: string, error?: boolean) => void
  clearSiliconMessage: () => void
  showApiKey: Ref<boolean>
}

export const MODEL_SETTINGS_CONTEXT: InjectionKey<ModelSettingsContext> = Symbol('model-settings')

export function useModelSettingsContext(): ModelSettingsContext {
  const context = inject(MODEL_SETTINGS_CONTEXT)
  if (!context) throw new Error('Model settings section must be used inside AiModelSettings')
  return context
}
