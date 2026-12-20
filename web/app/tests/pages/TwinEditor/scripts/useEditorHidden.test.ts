/** @fileoverview 编辑器临时显隐状态切换、作用域重置与原配置隔离的测试。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { describe, expect, it } from 'vitest'

import {
  useEditorHidden,
  type TwinEditorHidden,
} from '@/pages/TwinEditor/scripts/useEditorHidden'

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1' }, { id: 'a2' }],
})

/**
 * 挂载使用编辑器临时显隐组合式函数的测试组件。
 * @param config 初始孪生配置
 */
function mountHidden(config: TwinConfig | null = CONFIG) {
  const scope = ref('d1/n1')
  const holder: { api: TwinEditorHidden | null } = { api: null }
  const host = defineComponent({
    /** 初始化测试宿主组件。 */
    setup() {
      holder.api = useEditorHidden(
        () => config,
        () => scope.value,
      )
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  const hidden = holder.api
  if (hidden === null) throw new Error('组合式函数没装上')
  return { wrapper, scope, hidden }
}

/**
 * 提取配置中可见锚点的标识列表。
 * @param config 待筛选的孪生配置
 */
function visibleIds(config: TwinConfig | null): string[] {
  return (config?.anchors ?? [])
    .filter((item) => item.visibility.visible)
    .map((item) => item.id)
}

/** 测试编辑器临时显隐状态行为。 */
describe('useEditorHidden', () => {
  /** 验证初始状态下所有实体默认可见。 */
  it('没关过眼睛时全都显示', () => {
    const { hidden } = mountHidden()

    expect(visibleIds(hidden.config.value)).toEqual(['a1', 'a2'])
  })

  /** 验证切换单个实体显隐仅影响目标实体。 */
  it('关一个眼睛只藏那一个', () => {
    const { hidden } = mountHidden()

    hidden.toggle({ kind: 'anchors', id: 'a1' })

    expect(visibleIds(hidden.config.value)).toEqual(['a2'])
  })

  /** 验证再次切换同一实体可恢复显示。 */
  it('再点一次又显示出来', () => {
    const { hidden } = mountHidden()

    hidden.toggle({ kind: 'anchors', id: 'a1' })
    hidden.toggle({ kind: 'anchors', id: 'a1' })

    expect(visibleIds(hidden.config.value)).toEqual(['a1', 'a2'])
  })

  /** 验证切换孪生作用域时清空临时隐藏状态。 */
  it('换一段孪生就把隐藏态清空', async () => {
    const { hidden, scope, wrapper } = mountHidden()
    hidden.toggle({ kind: 'anchors', id: 'a1' })

    scope.value = 'd1/n2'
    await wrapper.vm.$nextTick()

    expect(visibleIds(hidden.config.value)).toEqual(['a1', 'a2'])
  })

  /** 验证配置为空时返回 null。 */
  it('文档还没读出来时给 null，不造一份空配置', () => {
    const { hidden } = mountHidden(null)

    expect(hidden.config.value).toBeNull()
  })

  /** 验证临时显隐切换不修改原始配置对象。 */
  it('原配置一字不动', () => {
    const { hidden } = mountHidden()

    hidden.toggle({ kind: 'anchors', id: 'a1' })

    expect(CONFIG.anchors.every((item) => item.visibility.visible)).toBe(true)
  })
})
