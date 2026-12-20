/** @fileoverview 实时测试弹窗状态创建与错误分类工具。 */

import { ref } from 'vue'
import type {
  AcUnitLiveReading,
  ModelRecommendResult,
  RoomLiveReadings,
} from '@dt/contracts'

import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'
import type { ReadingDraft } from '@/features/hvac/liveTest'

/** 实时测试错误分类。 */
export type LiveProblemKind = 'unavailable' | 'unknownUnits' | 'other'

/** 实时测试错误描述对象。 */
export interface LiveProblem {
  kind: LiveProblemKind
  message: string
}

/** 创建实时测试弹窗的响应式状态集合。 */
export function createLiveState() {
  return {
    loadingReadings: ref(false),
    recommending: ref(false),
    comparisonUnits: ref<string[]>([]),
    readings: ref<RoomLiveReadings | null>(null),
    readingsProblem: ref<LiveProblem | null>(null),
    recommendProblem: ref<LiveProblem | null>(null),
    result: ref<ModelRecommendResult | null>(null),
    draft: ref<ReadingDraft>({}),
    manualAt: ref<string | null>(null),
    manualUnits: ref<AcUnitLiveReading[]>([]),
    manualError: ref(''),
    appliedReadings: ref('{}'),
    idleMinutes: ref<number | undefined>(undefined),
    isTuning: ref(false),
    resultBlind: ref(false),
    resultEdited: ref(false),
    appliedIdle: ref<number | undefined>(undefined),
    openedTrainedAt: ref<string | null>(null),
  }
}

/** 实时测试弹窗状态对象类型。 */
export type LiveState = ReturnType<typeof createLiveState>

/**
 * 将捕获的异常归类为界面可识别的错误类别。
 * @param caught 捕获的异常对象
 * @param code 匹配的业务错误码
 * @param kind 匹配成功时的错误类别
 */
export function classifyProblem(
  caught: unknown,
  code: number,
  kind: LiveProblemKind,
): LiveProblem {
  const message = describeError(caught)
  if (caught instanceof BizError && caught.code === code) {
    return { kind, message }
  }
  return { kind: 'other', message }
}
