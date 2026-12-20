/** @fileoverview 助手输入区状态容器，维护草稿文本与待发送附件列表。 */
import { ref, type Ref } from 'vue'

import type { PendingAttachment } from '@/features/ai/attachment'

/** 助手输入区草稿与待发附件状态接口。 */
export interface ComposeState {
  draft: Ref<string>
  attachments: Ref<PendingAttachment[]>
  setDraft: (text: string) => void
  setAttachments: (list: PendingAttachment[]) => void
}

/** 创建一份助手输入区状态。 */
export function newComposeState(): ComposeState {
  const draft = ref('')
  const attachments = ref<PendingAttachment[]>([])
  return {
    draft,
    attachments,
    setDraft: (text) => {
      draft.value = text
    },
    setAttachments: (list) => {
      attachments.value = list
    },
  }
}
