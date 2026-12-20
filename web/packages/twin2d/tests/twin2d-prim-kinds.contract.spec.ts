/**
 * @fileoverview 验证图元类型集合与 Twin2dPrimView.vue 渲染分支的一一对应及各类型可挂载契约。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { TWIN_2D_PRIM_KINDS } from '../src/kinds'
import Twin2dPrimView from '../src/render/Twin2dPrimView.vue'
import type { Twin2dPrimKind } from '../src/kinds'
import type { Twin2dPaintCtx } from '../src/paintCommon'
import type { Twin2dNode } from '../src/types'
import type {
  Twin2dPrim as Twin2dPrimType,
  Twin2dPrimBase,
} from '../src/typesPrim'
import type { Twin2dVariantCtx } from '../src/variants'

// Twin2dPrimView.vue 组件源码内容
const SOURCE = readFileSync(
  join(
    process.cwd(),
    'packages',
    'twin2d',
    'src',
    'render',
    'Twin2dPrimView.vue',
  ),
  'utf8',
)

// 匹配图元类型渲染分支的正则表达式
const KIND_BRANCH = /\bprim\.kind === '([a-z-]+)'/g

// 测试用基准节点数据
const NODE: Twin2dNode = {
  id: 'n1',
  styleId: 's1',
  x: 0,
  y: 0,
  w: 200,
  h: 120,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '一号换热站',
  labelPos: 'bottom',
  status: '',
  accent: '',
  badge: '',
  badgeColor: '',
  badgeShape: 'round',
  tags: {},
  slots: [],
  layers: [],
  patch: {},
  ports: [],
}

const CTX: Twin2dPaintCtx = { node: NODE, boxW: 200, boxH: 120, idPrefix: 'a1' } // 测试绘制上下文

// 测试变体求值上下文
const VARIANT: Twin2dVariantCtx = {
  states: new Set(),
  status: null,
  tags: new Map(),
  slots: new Map(),
  fields: new Map(),
}

// 各类图元共用的基础属性默认值
const BASE: Omit<Twin2dPrimBase, 'id'> = {
  at: { kind: 'flow' },
  size: { w: 40, h: 40 },
  minWidth: null,
  maxWidth: null,
  z: 0,
  opacity: 1,
  hidden: false,
  when: null,
  anim: null,
  transition: null,
  rotate: 0,
  scale: 1,
  transformOrigin: '50% 50%',
  pointerEvents: 'auto',
  keepUpright: false,
}

// 覆盖每种图元类型的最小测试样本表
const SAMPLES: Record<Twin2dPrimKind, Twin2dPrimType> = {
  box: {
    ...BASE,
    id: 'shell',
    kind: 'box',
    layout: {
      flow: 'row',
      gap: 0,
      align: 'center',
      justify: 'start',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    fills: [],
    border: {
      width: 0,
      style: 'none',
      color: '',
      sides: { top: true, right: true, bottom: true, left: true },
    },
    radius: 0,
    shadows: [],
    backdropBlur: 0,
    clip: false,
    cursor: 'default',
    children: [],
  },
  vec: {
    ...BASE,
    id: 'outline',
    kind: 'vec',
    coord: 'px',
    shape: { kind: 'rect', x: 0, y: 0, w: 10, h: 10, rx: 0 },
    fill: { kind: 'none' },
    strokes: [],
    gradients: [],
    stretch: false,
  },
  ico: {
    ...BASE,
    id: 'glyph',
    kind: 'ico',
    src: { kind: 'sprite', id: 'ico-hx' },
    color: 'currentColor',
  },
  txt: {
    ...BASE,
    id: 'label',
    kind: 'txt',
    src: { kind: 'lit', text: '读数' },
    font: {},
    lineHeight: null,
    align: 'start',
    baseline: 'auto',
    nowrap: false,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
  },
}

/** 提取渲染组件源码中出现的所有图元类型分支标识。 */
function branchedKinds(): string[] {
  return [...SOURCE.matchAll(KIND_BRANCH)].map((match) => match[1] ?? '')
}

/** 验证图元类型集合与渲染组件分支的一一对应关系。 */
describe('TWIN_2D_PRIM_KINDS ↔ Twin2dPrimView.vue 的分支', () => {
  /** 验证每种图元类型均存在对应渲染分支。 */
  it.each([...TWIN_2D_PRIM_KINDS])('%s 有自己的渲染分支', (kind) => {
    expect(branchedKinds()).toContain(kind)
  })

  /** 验证渲染组件中不存在图元类型集合以外的多余分支。 */
  it('没有多余分支——四档之外一条都没有', () => {
    expect([...new Set(branchedKinds())].sort()).toEqual(
      [...TWIN_2D_PRIM_KINDS].sort(),
    )
  })

  /** 验证每种图元类型分支只判断一次。 */
  it('每一档只判一次', () => {
    const kinds = branchedKinds()

    expect(kinds).toHaveLength(new Set(kinds).size)
  })
})

/** 验证各类图元样本挂载后均产出有效 DOM 元素。 */
describe('每一档挂载出来都真画了东西', () => {
  /** 验证指定图元类型样本渲染出宿主元素。 */
  it.each([...TWIN_2D_PRIM_KINDS])('%s 渲染出宿主元素', (kind) => {
    const wrapper = mount(Twin2dPrimView, {
      props: { prim: SAMPLES[kind], ctx: CTX, variant: VARIANT },
    })

    expect(wrapper.find('*').exists()).toBe(true)
  })

  /** 验证测试样本表完整覆盖全部图元类型。 */
  it('样本表逐档齐备，一档不落', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...TWIN_2D_PRIM_KINDS].sort())
  })
})
