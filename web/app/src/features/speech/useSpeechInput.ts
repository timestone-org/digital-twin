/**
 * @fileoverview 语音输入组合式函数，绑定当前作用域生命周期，卸载时自动取消会话并释放资源。
 */
import { getCurrentScope, onScopeDispose, ref, type Ref } from 'vue'

import { useAuthStore } from '@/stores/auth'
import {
  cancelSession,
  createSession,
  startSession,
  stopSession,
  type SpeechStatus,
} from './speechSession'

export type { SpeechStatus } from './speechSession'

/** 语音输入对外状态与操作接口。 */
export interface SpeechInput {
  status: Ref<SpeechStatus>
  /** 当前累计的整段转写文本。 */
  transcript: Ref<string>
  /** 失败原因提示；空串表示无错误。 */
  error: Ref<string>
  start: () => Promise<void>
  /** 结束本次录音并等待终稿。 */
  stop: () => void
  /** 取消当前会话并清空转写。 */
  cancel: () => void
}

/** 创建单句语音输入实例，同一时刻仅允许一路录音并在作用域销毁时自动取消。 */
export function useSpeechInput(): SpeechInput {
  const session = createSession(ref<SpeechStatus>('idle'), ref(''), ref(''))
  /** 取消当前语音会话并释放资源。 */
  const cancel = (): void => cancelSession(session)
  if (getCurrentScope() !== undefined) onScopeDispose(cancel)
  return {
    status: session.status,
    transcript: session.transcript,
    error: session.error,
    start: () => startSession(session, useAuthStore().accessToken),
    stop: () => stopSession(session),
    cancel,
  }
}
