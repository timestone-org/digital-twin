/** @fileoverview CanvasNodeLayer 组件在手势中途文档变更时的草稿放弃与重算契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dNode, Twin2dNodeStyle } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

import CanvasNodeLayer from '@/pages/Twin2dEditor/components/CanvasNodeLayer.vue'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'

/** 夹具归一化失败时抛出错误。 */
function throwMissing(): never {
  throw new Error('夹具没通过归一化')
}

const FREE = { ...TWIN_2D_DEFAULT_SNAP, enabled: false } // 禁用吸附的测试配置

// 含两个节点的基础测试文档
const DOC = normalizeTwin2dConfig({
  styles: [{ id: 's1', name: '方块', size: { w: 40, h: 20 }, prims: [] }],
  nodes: [
    { id: 'a', styleId: 's1', x: 100, y: 50 },
    { id: 'b', styleId: 's1', x: 200, y: 50 },
  ],
})

const STYLE: Twin2dNodeStyle = DOC.styles[0] ?? throwMissing() // 测试用节点样式

// 模拟撤销后替换的节点列表引用
const AFTER_UNDO: readonly Twin2dNode[] = DOC.nodes.filter(
  (node) => node.id !== 'b',
)

/** 节点层测试挂载句柄接口。 */
interface Harness {
  wrapper: VueWrapper
  nodes: { value: readonly Twin2dNode[] }
  changes: (readonly Twin2dNode[])[]
}

/** 挂载节点层组件并返回测试句柄。 */
function mountLayer(): Harness {
  const nodes = ref<readonly Twin2dNode[]>(DOC.nodes)
  const changes: (readonly Twin2dNode[])[] = []
  const host = defineComponent({
    /** 初始化节点层宿主组件并绑定指针手势。 */
    setup() {
      const pointer = useCanvasPointer({
        toDesign: (at) => ({ x: at.clientX, y: at.clientY }),
      })
      return () =>
        h('div', [
          h(CanvasNodeLayer, {
            nodes: nodes.value,
            nodeStyles: [STYLE],
            selectedIds: ['a'],
            snap: FREE,
            scale: 1,
            outlineAt: () => null,
            startGesture: pointer.start,
            onChange: (next: readonly Twin2dNode[]) => {
              changes.push(next)
            },
          }),
        ])
    },
  })
  return { wrapper: mount(host), nodes, changes }
}

/**
 * 在指定节点上派发 pointerdown 事件。
 * @param wrapper 组件挂载包装器
 * @param id 节点标识
 */
function down(wrapper: VueWrapper, id: string): void {
  wrapper.get(`[data-test="node"][data-id="${id}"]`).element.dispatchEvent(
    new PointerEvent('pointerdown', {
      clientX: 0,
      clientY: 0,
      bubbles: true,
    }),
  )
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param x 横坐标
 * @param y 纵坐标
 */
function fire(type: 'pointermove' | 'pointerup', x: number, y: number): void {
  window.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, bubbles: true }),
  )
}

/** 验证手势进行中外部文档变更时的草稿处理契约。 */
describe('手势中途文档被换掉', () => {
  /** 验证中途文档更新后松手不提交陈旧草稿。 */
  it('拖到一半撤销，松手不把陈旧草稿写回去', async () => {
    const harness = mountLayer()
    down(harness.wrapper, 'a')
    fire('pointermove', 40, 0)
    await nextTick()
    expect(harness.changes).toHaveLength(0)

    harness.nodes.value = AFTER_UNDO
    await nextTick()
    fire('pointerup', 40, 0)
    await nextTick()

    expect(harness.changes).toHaveLength(0)
  })

  /** 验证文档未变时拖动松手正常提交一次变更。 */
  it('文档没被动过的那一拖照常落一次 commit', async () => {
    const harness = mountLayer()
    down(harness.wrapper, 'a')
    fire('pointermove', 40, 0)
    await nextTick()
    fire('pointerup', 40, 0)
    await nextTick()

    expect(harness.changes).toHaveLength(1)
    expect(harness.changes[0]?.find((node) => node.id === 'a')?.x).toBe(140)
  })

  /** 验证文档更新后继续拖动按新文档重新计算并提交。 */
  it('中途换掉之后又拖了一下，按新文档重算并照常落地', async () => {
    const harness = mountLayer()
    down(harness.wrapper, 'a')
    fire('pointermove', 40, 0)
    await nextTick()

    harness.nodes.value = AFTER_UNDO
    await nextTick()
    fire('pointermove', 60, 0)
    await nextTick()
    fire('pointerup', 60, 0)
    await nextTick()

    expect(harness.changes).toHaveLength(1)
    expect(harness.changes[0]?.map((node) => node.id)).toEqual(['a'])
  })
})
