export type AssistantState = 'idle' | 'thinking' | 'responding' | 'error'
export type WorkEvent = 'task' | 'approval' | 'notification'
export interface MaisyOptions {
  onOpen?: () => void
  quiet?: boolean
  sound?: boolean
  label?: string
  decorative?: boolean
}
export interface MaisyControl {
  setState(state: AssistantState): void
  notify(event: WorkEvent, message?: string): void
  setQuiet(value: boolean): void
  setSound(value: boolean): void
  destroy(): void
}
export function mountMaisy(host: HTMLElement, options?: MaisyOptions): MaisyControl
