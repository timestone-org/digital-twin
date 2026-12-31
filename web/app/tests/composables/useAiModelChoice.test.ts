/** @fileoverview 验证助手模型选择状态在会话未创建、模型不在册及能力不可用时的更新与回退行为。 */
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import type { AssistantCapability, AssistantModelProfile } from '@dt/contracts'

import {
  keepInRange,
  newModelChoice,
  pickModel,
} from '@/composables/useAiModelChoice'

/**
 * 构造测试模型档位信息。
 * @param id 模型档位标识
 */
function profile(id: string): AssistantModelProfile {
  return {
    id,
    label: id,
    is_ready: true,
    has_vision: false,
    models: [],
    efforts: [],
  }
}

/**
 * 构造测试助手能力信息。
 * @param ids 可用模型档位标识列表
 * @param fallback 默认模型档位标识
 */
function capability(ids: string[], fallback: string): AssistantCapability {
  return {
    is_model_enabled: true,
    skills: [],
    models: ids.map(profile),
    default_model_id: fallback,
    attachment_suffixes: [],
    default_effort: 'medium',
  }
}

/** 验证模型档位范围校验与更新行为。 */
describe('会话行上那一路不在册时', () => {
  /** 验证未建会话时可更新选择且作废选择不会写入。 */
  it('尚未建会话时可更新选择，明确作废的选择不写入', async () => {
    const choice = ref({ profile: 'default', effort: '' })
    const session = ref<string | null>(null)
    expect(
      await pickModel({ profile: 'codex', effort: 'high' }, choice, session),
    ).toBe(true)
    expect(choice.value.profile).toBe('codex')
    expect(
      await pickModel(
        { profile: 'old', effort: '' },
        choice,
        session,
        () => false,
      ),
    ).toBe(false)
    expect(choice.value.profile).toBe('codex')
  })

  /** 验证档位不在册时回退为默认模型与默认思考档。 */
  it('退回部署报的默认', () => {
    const choice = ref({ profile: 'codex', effort: 'high' })
    keepInRange(choice, capability(['p1', 'p2'], 'p2'))
    expect(choice.value).toEqual({ profile: 'p2', effort: 'medium' })
  })

  /** 验证档位在册时保持原选择不变。 */
  it('在册就一格不动', () => {
    const choice = ref({ profile: 'p1', effort: 'high' })
    keepInRange(choice, capability(['p1', 'p2'], 'p2'))
    expect(choice.value).toEqual({ profile: 'p1', effort: 'high' })
  })

  /** 验证尚未选择模型时不修改当前状态。 */
  it('还没选过时不管', () => {
    const choice = newModelChoice()
    keepInRange(choice, capability(['p1'], 'p1'))
    expect(choice.value.profile).toBe('')
  })

  /** 验证能力不可用时保留原有选择。 */
  it('探不到能力时不动它', () => {
    const choice = ref({ profile: 'codex', effort: '' })
    keepInRange(choice, null)
    expect(choice.value.profile).toBe('codex')
  })
})
