/** @fileoverview 模型装载超时监控工具，负责在超时、取消或作用域销毁时统一清理定时器。 */
import { getCurrentScope, onScopeDispose } from 'vue'
const MODEL_TIMEOUT_MS = 90_000 // 单次模型装载超时时间（毫秒）
/**
 * 为单次模型装载挂载超时定时器，并在取消或作用域销毁时释放。
 * @param controller 当前装载任务的中止控制器
 * @param expire 超时触发时执行的回调
 */
export function watchDeadline(controller: AbortController, expire: () => void) {
  const timer = setTimeout(expire, MODEL_TIMEOUT_MS)
  /** 清理超时定时器并解绑中止监听。 */
  const finish = () => {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', finish)
  }
  controller.signal.addEventListener('abort', finish, { once: true })
  if (getCurrentScope()) onScopeDispose(finish)
  return finish
}
