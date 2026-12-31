/** @fileoverview 将实时通道生命周期与当前登录会话状态绑定。 */
import { watch } from 'vue'

import {
  closeRealtimeChannel,
  recoverRealtimeChannelOnTokenChange,
} from '@/composables/useRealtimeChannel'
import { hasPublicTicket } from '@/runtime/realtimeCredential'
import { useAuthStore } from '@/stores/auth'

/** 监听登录用户与令牌变化以关闭或恢复实时通道。 */
export function useRealtimeSessionBinding(): void {
  const auth = useAuthStore()
  watch(
    () => auth.user?.id,
    (_id, previous) => {
      if (previous !== undefined && !hasPublicTicket()) closeRealtimeChannel()
    },
  )
  watch(
    () => auth.accessToken,
    (token) => {
      if (!hasPublicTicket()) recoverRealtimeChannelOnTokenChange(token)
    },
  )
}
