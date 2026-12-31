/** @fileoverview 来源列表与管理操作共享的请求状态。 */
import { ref, shallowRef } from 'vue'
import { useConfirm } from '@dt/ui'
import type { KnowledgeSource } from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'

/**
 * 创建来源列表与管理操作共享的状态对象。
 * @param baseId 获取当前知识库标识的函数
 * @param isOpen 判断弹窗是否打开的函数
 */
export function createSourceState(baseId: () => string, isOpen: () => boolean) {
  return {
    baseId,
    isOpen,
    confirm: useConfirm(),
    race: useRacedFetch(),
    sources: shallowRef<KnowledgeSource[]>([]),
    error: ref(''),
    result: ref(''),
    isLoading: ref(false),
    isBusy: ref(false),
    isDisposed: false,
  }
}
/** 知识来源管理状态类型。 */
export type SourceState = ReturnType<typeof createSourceState>

/**
 * 判断状态是否仍归属于当前打开的指定知识库。
 * @param state 共享来源状态
 * @param wanted 预期的知识库标识
 */
export function isCurrent(state: SourceState, wanted: string): boolean {
  return !state.isDisposed && state.baseId() === wanted && state.isOpen()
}

/**
 * 判断当前状态是否允许发起来源写操作。
 * @param state 共享来源状态
 */
export function canWrite(state: SourceState): boolean {
  return (
    state.baseId() !== '' &&
    !state.isDisposed &&
    state.isOpen() &&
    !state.isBusy.value &&
    !state.isLoading.value
  )
}
