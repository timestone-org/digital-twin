/** @fileoverview 每次装载的独立超时，取消、替换和卸载都由同一个信号释放。 */
import { getCurrentScope, onScopeDispose } from 'vue'
const MODEL_TIMEOUT_MS = 90_000
export function watchDeadline(controller: AbortController, expire: () => void) {
  const timer = setTimeout(expire, MODEL_TIMEOUT_MS)
  const finish = () => {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', finish)
  }
  controller.signal.addEventListener('abort', finish, { once: true })
  if (getCurrentScope()) onScopeDispose(finish)
  return finish
}
