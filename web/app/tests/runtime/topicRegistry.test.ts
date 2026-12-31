/** @fileoverview 服务端撤回主题时先删除订阅再通知组件。 */
import { expect, it, vi } from 'vitest'
import { createTopicRegistry } from '@/runtime/topicRegistry'

/** 验证撤回主题时会先移除订阅再调用不可用回调。 */
it('notifies subscribers after removing the revoked topic', () => {
  const registry = createTopicRegistry()
  const unavailable = vi.fn(() => {
    expect(registry.topics()).toEqual([])
  })
  const handler = Object.assign(() => undefined, { onUnavailable: unavailable })
  registry.add('collect:source', handler)
  registry.forget('collect:source')
  expect(unavailable).toHaveBeenCalledOnce()
  expect(registry.listeners('collect:source')).toEqual([])
})

/** 验证服务端错误帧会转发给订阅者且不移除订阅。 */
it('forwards server error frames to topic subscribers without removing them', () => {
  const registry = createTopicRegistry()
  const onError = vi.fn()
  const handler = Object.assign(() => undefined, { onError })
  registry.add('dashboard:d1', handler)
  const frame = {
    type: 'error' as const,
    req_id: 'r-1',
    code: 42005,
    message: '无权限',
  }
  registry.notifyError('dashboard:d1', frame)
  expect(onError).toHaveBeenCalledWith(frame)
  expect(registry.listeners('dashboard:d1')).toEqual([handler])
})
