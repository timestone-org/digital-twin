/**
 * @fileoverview 测试 2D 孪生配置诊断入口与引用完整性校验规则。
 */
import { describe, expect, it } from 'vitest'

import { TWIN_2D_ISSUE_CODES, TWIN_2D_ISSUE_LEVELS } from '../src/issueTypes'
import type { Twin2dIssue, Twin2dIssueCode } from '../src/issueTypes'
import { collectTwin2dIssues } from '../src/issues'
import type {
  Twin2dBoxPrim,
  Twin2dCondition,
  Twin2dExpr,
  Twin2dGradient,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dPaint,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
  Twin2dVecPrim,
} from '../src/typesPrim'
import type {
  Twin2dCanvas,
  Twin2dConfig,
  Twin2dEdge,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dSlot,
} from '../src/types'

/** 构造默认测试画布配置。 */
function canvasOf(): Twin2dCanvas {
  return {
    width: 1000,
    height: 800,
    grid: 20,
    showGrid: true,
    background: '',
    backgroundFit: 'cover',
    pattern: 'none',
    patternColor: '',
    patternGap: 24,
    patternWidth: 1,
  }
}

/**
 * 构造合并默认字段后的测试配置文档。
 * @param patch 需覆盖的配置字段
 */
function configOf(patch: Partial<Twin2dConfig>): Twin2dConfig {
  return {
    version: 1,
    canvas: canvasOf(),
    styles: [],
    edgeStyles: [],
    nodes: [],
    edges: [],
    marks: [],
    ...patch,
  }
}

/**
 * 构造图元通用基础字段。
 * @param id 图元 id
 */
function primBase(id: string): Twin2dPrimBase {
  return {
    id,
    at: { kind: 'flow' },
    size: { w: 'auto', h: 'auto' },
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
    transformOrigin: 'center',
    pointerEvents: 'auto',
    keepUpright: false,
  }
}

/**
 * 构造包含子图元的容器图元。
 * @param id 图元 id
 * @param children 子图元列表
 */
function boxPrim(id: string, children: readonly Twin2dPrim[]): Twin2dBoxPrim {
  return {
    ...primBase(id),
    kind: 'box',
    layout: {
      flow: 'row',
      gap: 0,
      align: 'center',
      justify: 'center',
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
    children,
  }
}

/**
 * 构造文本图元。
 * @param id 图元 id
 * @param src 文本来源配置
 */
function txtPrim(id: string, src: Twin2dTxtSrc): Twin2dTxtPrim {
  return {
    ...primBase(id),
    kind: 'txt',
    src,
    font: {},
    lineHeight: null,
    align: 'start',
    baseline: 'auto',
    nowrap: false,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
  }
}

/**
 * 构造图标图元。
 * @param id 图元 id
 * @param src 图标来源配置
 */
function icoPrim(id: string, src: Twin2dIcoSrc): Twin2dIcoPrim {
  return { ...primBase(id), kind: 'ico', src, color: 'currentColor' }
}

/**
 * 构造矢量图元。
 * @param id 图元 id
 * @param fill 填充配置
 * @param gradients 渐变定义列表
 */
function vecPrim(
  id: string,
  fill: Twin2dPaint,
  gradients: readonly Twin2dGradient[],
): Twin2dVecPrim {
  return {
    ...primBase(id),
    kind: 'vec',
    coord: 'unit',
    shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1, rx: 0 },
    fill,
    strokes: [],
    gradients,
    stretch: false,
  }
}

/**
 * 构造线性渐变定义。
 * @param id 渐变 id
 */
function gradientOf(id: string): Twin2dGradient {
  return { kind: 'linear', id, x1: 0, y1: 0, x2: 1, y2: 0, stops: [] }
}

/**
 * 构造槽位定义。
 * @param key 槽位键
 * @param expr 派生槽表达式，实时槽传 null
 */
function slotOf(key: string, expr: Twin2dExpr | null): Twin2dSlot {
  return {
    key,
    label: key,
    kind: expr === null ? 'live' : 'derived',
    dataType: 'number',
    unit: '',
    precision: null,
    format: 'auto',
    enumMap: {},
    placeholder: '—',
    primary: false,
    expr,
  }
}

/**
 * 构造测试端口定义。
 * @param id 端口 id
 */
function portOf(id: string): Twin2dPort {
  return {
    id,
    name: id,
    at: { kind: 'perim', t: 0 },
    dir: 'both',
    side: 'auto',
    showName: false,
    marker: null,
  }
}

/**
 * 构造合并默认字段后的节点样式。
 * @param patch 需覆盖的样式字段
 */
function styleWith(patch: Partial<Twin2dNodeStyle>): Twin2dNodeStyle {
  return {
    id: 'st',
    name: '样式',
    category: '',
    accent: '',
    defaultStatus: 'online',
    size: { w: 100, h: 60 },
    prims: [],
    ports: [],
    slots: [],
    outline: { kind: 'rect', r: 0 },
    variants: [],
    ...patch,
  }
}

/**
 * 构造合并默认字段后的节点定义。
 * @param patch 需覆盖的节点字段
 */
function nodeWith(patch: Partial<Twin2dNode>): Twin2dNode {
  return {
    id: 'n1',
    styleId: 'st',
    x: 0,
    y: 0,
    w: 100,
    h: 60,
    rotate: 0,
    flipX: false,
    flipY: false,
    label: '',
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
    ...patch,
  }
}

/**
 * 构造合并默认字段后的连线定义。
 * @param patch 需覆盖的连线字段
 */
function edgeWith(patch: Partial<Twin2dEdge>): Twin2dEdge {
  return {
    id: 'e1',
    styleId: 'es',
    from: { nodeId: 'n1', portId: '', t: null },
    to: { nodeId: 'n2', portId: '', t: null },
    route: 'auto',
    waypoints: [],
    accent: '',
    label: '',
    labelAt: 0.5,
    ...patch,
  }
}

/**
 * 提取问题列表中的诊断码序列。
 * @param issues 诊断问题列表
 */
function codesOf(issues: readonly Twin2dIssue[]): Twin2dIssueCode[] {
  return issues.map((issue) => issue.code)
}

/**
 * 按诊断码过滤问题列表。
 * @param issues 诊断问题列表
 * @param code 目标诊断码
 */
function onlyCode(
  issues: readonly Twin2dIssue[],
  code: Twin2dIssueCode,
): Twin2dIssue[] {
  return issues.filter((issue) => issue.code === code)
}

/** 验证 collectTwin2dIssues 对引用完整性与边界问题的检测。 */
describe('collectTwin2dIssues', () => {
  /** 验证引用完整的配置不产生诊断问题。 */
  it('样式、端口、槽、补丁、渐变都对得上的配置一条问题都没有', () => {
    const style = styleWith({
      id: 'st',
      prims: [
        boxPrim('__root', [
          txtPrim('__reading', { kind: 'slot', slot: 'temp' }),
        ]),
      ],
      ports: [portOf('p1')],
      slots: [slotOf('temp', null)],
    })
    const config = configOf({
      styles: [style],
      nodes: [
        nodeWith({ id: 'n1', patch: { __root: { z: 2 } } }),
        nodeWith({ id: 'n2' }),
      ],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p1', t: null },
          to: { nodeId: 'n2', portId: 'p1', t: null },
          waypoints: [{ x: 10, y: 10 }],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
  })

  /** 验证未知节点样式被报告为悬空样式。 */
  it('节点引到一个既不在文档也不在预置库里的样式时报出来', () => {
    const config = configOf({ nodes: [nodeWith({ styleId: 'st-gone' })] })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'error',
        code: 'dangling-style',
        message: '未找到节点样式 st-gone，节点无法显示或绑定读数。',
        at: 'nodes[0].styleId',
      },
    ])
  })

  /** 验证预置库中存在的样式不报悬空。 */
  it('样式只在预置库里时不算悬空——预置库靠参数注入', () => {
    const config = configOf({ nodes: [nodeWith({ styleId: 'preset-tank' })] })
    expect(
      collectTwin2dIssues(config, { knownStyleIds: new Set(['preset-tank']) }),
    ).toEqual([])
  })

  /** 验证连线起终点引用不存在端口时分别报告。 */
  it('连线两端各自指到不存在的端口时分别报出来', () => {
    const config = configOf({
      styles: [styleWith({ ports: [portOf('p1')] })],
      nodes: [nodeWith({ id: 'n1' }), nodeWith({ id: 'n2' })],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p-gone', t: null },
          to: { nodeId: 'n2', portId: 'p-also-gone', t: null },
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'error',
        code: 'dangling-port',
        message: '节点 n1 不存在端口 p-gone，该端点将自动朝向另一节点的中心。',
        at: 'edges[0].from.portId',
      },
      {
        level: 'error',
        code: 'dangling-port',
        message:
          '节点 n2 不存在端口 p-also-gone，该端点将自动朝向另一节点的中心。',
        at: 'edges[0].to.portId',
      },
    ])
  })

  /** 验证节点自有追加端口被视作有效端口。 */
  it('端口在节点自己追加的 ports 里也算数', () => {
    const config = configOf({
      styles: [styleWith({ ports: [] })],
      nodes: [nodeWith({ id: 'n1', ports: [portOf('p-extra')] })],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p-extra', t: null },
          to: { nodeId: 'n1', portId: '', t: null },
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
  })

  /** 验证样式缺失时不再重复报告端口悬空问题。 */
  it('样式本身就找不到时不再叠一条端口问题', () => {
    const config = configOf({
      nodes: [nodeWith({ id: 'n1', styleId: 'st-gone' })],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p1', t: null },
          to: { nodeId: 'n1', portId: '', t: null },
        }),
      ],
    })
    expect(codesOf(collectTwin2dIssues(config))).toEqual(['dangling-style'])
  })

  /** 验证文本图元引用不存在槽位时报告告警。 */
  it('文本图元引到样式里没有的槽时报出来', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [txtPrim('__reading', { kind: 'slot', slot: 'temp' })],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'warn',
        code: 'dangling-slot',
        message: '未找到槽位 temp，相应读数将显示为占位符。',
        at: 'styles[0].prims[0].src.slot',
      },
    ])
  })

  /** 验证空槽键不视为悬空槽位引用。 */
  it('槽键为空表示这一处还没选槽，不算悬空', () => {
    const config = configOf({
      styles: [
        styleWith({ prims: [txtPrim('t', { kind: 'slot', slot: '' })] }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
  })

  /** 验证非槽位来源图元不触发槽位校验。 */
  it('文本的其它三档来源与非文本图元都不引槽', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [
            txtPrim('t1', { kind: 'label' }),
            txtPrim('t2', { kind: 'lit', text: '水泵' }),
            txtPrim('t3', { kind: 'id' }),
            icoPrim('i1', { kind: 'none' }),
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
  })

  /** 验证嵌套子图元中的悬空槽位可被定位。 */
  it('子图元里的悬空槽也扫得到，路径带 children', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [
            boxPrim('__root', [txtPrim('__r', { kind: 'slot', slot: 'gone' })]),
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)[0]?.at).toBe(
      'styles[0].prims[0].children[0].src.slot',
    )
  })

  /** 验证变体条件中各类含槽条件均可被检测。 */
  it('变体条件里的 slot / has / not 三档都扫槽引用', () => {
    const nested: Twin2dCondition = {
      kind: 'not',
      of: { kind: 'slot', slot: 'c', op: 'gt', value: 1, value2: null },
    }
    const config = configOf({
      styles: [
        styleWith({
          variants: [
            {
              id: 'v0',
              when: {
                kind: 'slot',
                slot: 'a',
                op: 'gt',
                value: 1,
                value2: null,
              },
              patch: {},
              rootPatch: {},
            },
            {
              id: 'v1',
              when: { kind: 'has', slots: ['b'], mode: 'any' },
              patch: {},
              rootPatch: {},
            },
            { id: 'v2', when: nested, patch: {}, rootPatch: {} },
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config).map((issue) => issue.at)).toEqual([
      'styles[0].variants[0].when.slot',
      'styles[0].variants[1].when.slots[0]',
      'styles[0].variants[2].when.of.slot',
    ])
  })

  /** 验证图元条件与补丁中的槽位引用均被扫描。 */
  it('图元的显示条件、变体补丁与节点补丁里的槽引用一处不漏', () => {
    const when: Twin2dCondition = {
      kind: 'slot',
      slot: 'a',
      op: 'gt',
      value: 1,
      value2: null,
    }
    const config = configOf({
      styles: [
        styleWith({
          prims: [{ ...txtPrim('t', { kind: 'label' }), when }],
          variants: [
            {
              id: 'v0',
              when: { kind: 'state', state: 'hover' },
              patch: { t: { when, src: { kind: 'slot', slot: 'b' } } },
              rootPatch: {},
            },
          ],
        }),
      ],
      nodes: [nodeWith({ patch: { t: { src: { kind: 'slot', slot: 'c' } } } })],
    })

    expect(collectTwin2dIssues(config).map((issue) => issue.at)).toEqual([
      'styles[0].prims[0].when.slot',
      'styles[0].variants[0].patch.t.when.slot',
      'styles[0].variants[0].patch.t.src.slot',
      'nodes[0].patch.t.src.slot',
    ])
  })

  /** 验证不含槽引用的变体条件不产生诊断问题。 */
  it('不引槽的三档变体条件不报任何问题', () => {
    const config = configOf({
      styles: [
        styleWith({
          variants: [
            {
              id: 'v0',
              when: { kind: 'state', state: 'hover' },
              patch: {},
              rootPatch: {},
            },
            {
              id: 'v1',
              when: { kind: 'status', in: ['alarm'] },
              patch: {},
              rootPatch: {},
            },
            {
              id: 'v2',
              when: { kind: 'tag', key: 'sub', in: ['a'] },
              patch: {},
              rootPatch: {},
            },
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
  })

  /** 验证派生槽复合表达式各分支的悬空槽位均可定位。 */
  it('派生槽算式的六档递归都扫得到悬空槽', () => {
    const expr: Twin2dExpr = {
      kind: 'first',
      of: [
        { kind: 'slot', slot: 'a' },
        {
          kind: 'ratio',
          num: { kind: 'slot', slot: 'b' },
          den: { kind: 'lit', value: 1 },
          scale: 1,
        },
        { kind: 'scale', of: { kind: 'slot', slot: 'c' }, by: 2 },
        { kind: 'sum', of: [{ kind: 'slot', slot: 'd' }] },
        { kind: 'join', of: [{ kind: 'slot', slot: 'e' }], sep: ' ' },
      ],
    }
    const config = configOf({
      styles: [styleWith({ slots: [slotOf('eff', expr)] })],
    })
    expect(collectTwin2dIssues(config).map((issue) => issue.at)).toEqual([
      'styles[0].slots[0].expr.of[0].slot',
      'styles[0].slots[0].expr.of[1].num.slot',
      'styles[0].slots[0].expr.of[2].of.slot',
      'styles[0].slots[0].expr.of[3].of[0].slot',
      'styles[0].slots[0].expr.of[4].of[0].slot',
    ])
  })

  /** 验证节点追加图元可引用节点或样式槽位且报告未知槽位。 */
  it('节点追加的图元引到节点自己追加的槽不算悬空，引到别的才报', () => {
    const config = configOf({
      styles: [styleWith({ slots: [slotOf('temp', null)] })],
      nodes: [
        nodeWith({
          slots: [slotOf('extra', null)],
          layers: [
            txtPrim('l0', { kind: 'slot', slot: 'extra' }),
            txtPrim('l1', { kind: 'slot', slot: 'temp' }),
            txtPrim('l2', { kind: 'slot', slot: 'gone' }),
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'warn',
        code: 'dangling-slot',
        message: '未找到槽位 gone，相应读数将显示为占位符。',
        at: 'nodes[0].layers[2].src.slot',
      },
    ])
  })

  /** 验证节点追加派生槽被扫描且缺失样式节点被跳过。 */
  it('节点追加的派生槽算式也扫，样式取不到时整个节点跳过', () => {
    const withStyle = configOf({
      styles: [styleWith({})],
      nodes: [
        nodeWith({ slots: [slotOf('d', { kind: 'slot', slot: 'gone' })] }),
      ],
    })
    expect(collectTwin2dIssues(withStyle).map((issue) => issue.at)).toEqual([
      'nodes[0].slots[0].expr.slot',
    ])
    const noStyle = configOf({
      nodes: [
        nodeWith({
          styleId: 'st-gone',
          slots: [slotOf('d', { kind: 'slot', slot: 'gone' })],
        }),
      ],
    })
    expect(onlyCode(collectTwin2dIssues(noStyle), 'dangling-slot')).toEqual([])
  })

  /** 验证节点覆盖补丁指向不存在图元时报告告警。 */
  it('覆盖补丁的键在图元树里找不到时报出来', () => {
    const config = configOf({
      styles: [styleWith({ prims: [boxPrim('__root', [])] })],
      nodes: [nodeWith({ patch: { __root: { z: 1 }, __gone: { z: 2 } } })],
    })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'warn',
        code: 'dangling-prim',
        message: '图元树中不存在 __gone，相关属性覆盖无法生效。',
        at: 'nodes[0].patch.__gone',
      },
    ])
  })

  /** 验证节点补丁可引用追加图元且样式缺失时不校验补丁。 */
  it('补丁指到节点自己追加的图元也算数；样式取不到时不判补丁', () => {
    const config = configOf({
      styles: [styleWith({})],
      nodes: [
        nodeWith({
          layers: [boxPrim('__extra', [])],
          patch: { __extra: { z: 1 } },
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
    const noStyle = configOf({
      nodes: [nodeWith({ styleId: 'st-gone', patch: { __gone: { z: 1 } } })],
    })
    expect(onlyCode(collectTwin2dIssues(noStyle), 'dangling-prim')).toEqual([])
  })

  /** 验证变体补丁引用不存在图元时使用独立诊断码报告。 */
  it('变体补丁的键在图元树里找不到时报出来，与节点级覆盖那条分得开', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [boxPrim('frame', [])],
          variants: [
            {
              id: 'hover',
              when: { kind: 'state', state: 'hover' },
              patch: { frame: { z: 30 }, __gone: { z: 30 } },
              rootPatch: {},
            },
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'warn',
        code: 'dangling-variant-prim',
        message: '图元树中不存在 __gone，变体 hover 的对应属性覆盖无法生效。',
        at: 'styles[0].variants[0].patch.__gone',
      },
    ])
  })

  /** 验证变体补丁可匹配使用该样式节点追加的图元。 */
  it('⚠ 补丁指到用这个样式的节点自己追加的图元也算数——变体是并过 layers 之后才应用的', () => {
    const config = configOf({
      styles: [
        styleWith({
          variants: [
            {
              id: 'hover',
              when: { kind: 'state', state: 'hover' },
              patch: { __extra: { z: 30 } },
              rootPatch: {},
            },
          ],
        }),
      ],
      nodes: [nodeWith({ layers: [boxPrim('__extra', [])] })],
    })
    expect(
      onlyCode(collectTwin2dIssues(config), 'dangling-variant-prim'),
    ).toEqual([])
    const otherStyle = configOf({
      styles: [
        styleWith({
          variants: [
            {
              id: 'hover',
              when: { kind: 'state', state: 'hover' },
              patch: { __extra: { z: 30 } },
              rootPatch: {},
            },
          ],
        }),
      ],
      nodes: [
        nodeWith({ styleId: 'st-other', layers: [boxPrim('__extra', [])] }),
      ],
    })
    expect(
      onlyCode(collectTwin2dIssues(otherStyle), 'dangling-variant-prim').map(
        (issue) => issue.at,
      ),
    ).toEqual(['styles[0].variants[0].patch.__extra'])
  })

  /** 验证矢量图元引用未定义渐变时报告错误。 */
  it('矢量图元引到本图元里没有的渐变 id 时报出来', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [
            vecPrim('v0', { kind: 'gradient', id: 'g-gone' }, [
              gradientOf('g1'),
            ]),
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'error',
        code: 'dangling-gradient',
        message: '当前图元未定义渐变 g-gone，对应填充无法生效。',
        at: 'styles[0].prims[0].fill.id',
      },
    ])
  })

  /** 验证有效渐变及非渐变填充不产生错误。 */
  it('渐变 id 对得上、或根本不走渐变档的矢量图元都不报', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [
            vecPrim('v0', { kind: 'gradient', id: 'g1' }, [gradientOf('g1')]),
            vecPrim('v1', { kind: 'color', color: '#fff' }, []),
            vecPrim('v2', { kind: 'none' }, []),
          ],
        }),
      ],
    })
    expect(collectTwin2dIssues(config)).toEqual([])
  })

  /** 验证图标图元引用未登记图标名时报告错误。 */
  it('ico 图元按名字引了一枚图标库里没有的图标时报出来', () => {
    const config = configOf({
      styles: [
        styleWith({
          prims: [icoPrim('i0', { kind: 'name', name: 'no-such-icon' })],
        }),
      ],
      nodes: [
        nodeWith({
          layers: [icoPrim('i1', { kind: 'name', name: 'also-missing' })],
        }),
      ],
    })

    expect(collectTwin2dIssues(config)).toEqual([
      {
        level: 'error',
        code: 'dangling-icon-name',
        message: '图标库中未找到 no-such-icon，该图标无法显示。',
        at: 'styles[0].prims[0].src.name',
      },
      {
        level: 'error',
        code: 'dangling-icon-name',
        message: '图标库中未找到 also-missing，该图标无法显示。',
        at: 'nodes[0].layers[0].src.name',
      },
    ])
  })

  /** 验证已登记的图标名不触发错误。 */
  it('登记过的图标名不报', () => {
    const config = configOf({
      styles: [
        styleWith({ prims: [icoPrim('i0', { kind: 'name', name: 'plus' })] }),
      ],
    })

    expect(codesOf(collectTwin2dIssues(config))).not.toContain(
      'dangling-icon-name',
    )
  })

  /** 验证超出画布边界的连线拐点会被报告且边界点不报错。 */
  it('四个方向出界的拐点各报一条，落在边线上不算出界', () => {
    const config = configOf({
      styles: [styleWith({})],
      nodes: [nodeWith({ id: 'n1' }), nodeWith({ id: 'n2' })],
      edges: [
        edgeWith({
          waypoints: [
            { x: -1, y: 10 },
            { x: 10, y: -1 },
            { x: 1001, y: 10 },
            { x: 10, y: 801 },
            { x: 0, y: 800 },
            { x: 1000, y: 0 },
          ],
        }),
      ],
    })
    const issues = collectTwin2dIssues(config)
    expect(issues.map((issue) => issue.at)).toEqual([
      'edges[0].waypoints[0]',
      'edges[0].waypoints[1]',
      'edges[0].waypoints[2]',
      'edges[0].waypoints[3]',
    ])
    expect(issues[0]).toEqual({
      level: 'warn',
      code: 'waypoint-out-of-canvas',
      message: '拐点 (-1, 10) 超出 1000×800 的画布范围，部分连线将不可见。',
      at: 'edges[0].waypoints[0]',
    })
  })

  /** 验证注入的预置样式解析函数支持完整引用校验。 */
  it('注入的取样式函数让预置样式里的端口、槽与图元 id 都查得到', () => {
    const preset = styleWith({
      id: 'preset',
      prims: [txtPrim('__r', { kind: 'slot', slot: 'temp' })],
      ports: [portOf('p1')],
      slots: [slotOf('temp', null)],
    })
    const config = configOf({
      nodes: [
        nodeWith({ id: 'n1', styleId: 'preset', patch: { __r: { z: 1 } } }),
      ],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p1', t: null },
          to: { nodeId: 'n1', portId: '', t: null },
        }),
      ],
    })
    const options = {
      knownStyleIds: new Set(['preset']),
      styleOf: () => preset,
    }
    expect(collectTwin2dIssues(config, options)).toEqual([])
  })

  /** 验证样式解析函数返回 null 时跳过端口、槽与补丁校验。 */
  it('取样式函数返回 null 时端口 / 槽 / 补丁三样都不判，不硬报一堆假问题', () => {
    const config = configOf({
      nodes: [
        nodeWith({
          id: 'n1',
          styleId: 'preset',
          layers: [txtPrim('__r', { kind: 'slot', slot: 'gone' })],
          patch: { __gone: { z: 1 } },
        }),
      ],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p1', t: null },
          to: { nodeId: 'n1', portId: '', t: null },
        }),
      ],
    })
    expect(
      collectTwin2dIssues(config, {
        knownStyleIds: new Set(['preset']),
        styleOf: () => null,
      }),
    ).toEqual([])
  })

  /** 验证原始 JSON 配置可直接进行悬空引用检测。 */
  it('吃的是原始 JSON：手写的一份脏文档也判得出悬空端口', () => {
    const raw = {
      styles: [{ id: 'st', ports: [{ id: 'p1' }] }],
      nodes: [{ id: 'n1', styleId: 'st' }],
      edges: [
        {
          id: 'e1',
          from: { nodeId: 'n1', portId: 'p-gone' },
          to: { nodeId: 'n1' },
        },
      ],
    }
    expect(collectTwin2dIssues(raw)).toEqual([
      {
        level: 'error',
        code: 'dangling-port',
        message: '节点 n1 不存在端口 p-gone，该端点将自动朝向另一节点的中心。',
        at: 'edges[0].from.portId',
      },
    ])
  })

  /** 验证非对象输入安全返回空问题列表。 */
  it('整份文档不是对象时一条都不报，不是抛错', () => {
    expect(collectTwin2dIssues(null)).toEqual([])
    expect(collectTwin2dIssues('twin2d')).toEqual([])
  })

  /** 验证文档内同名样式优先于注入的预置样式。 */
  it('同 id 时以文档里的样式为准，注入的预置样式让位', () => {
    const preset = styleWith({ id: 'st', ports: [portOf('p-preset')] })
    const config = configOf({
      styles: [styleWith({ id: 'st', ports: [portOf('p-doc')] })],
      nodes: [nodeWith({ id: 'n1' })],
      edges: [
        edgeWith({
          from: { nodeId: 'n1', portId: 'p-preset', t: null },
          to: { nodeId: 'n1', portId: 'p-doc', t: null },
        }),
      ],
    })
    expect(collectTwin2dIssues(config, { styleOf: () => preset })).toEqual([
      {
        level: 'error',
        code: 'dangling-port',
        message:
          '节点 n1 不存在端口 p-preset，该端点将自动朝向另一节点的中心。',
        at: 'edges[0].from.portId',
      },
    ])
  })
})

/** 验证诊断码与诊断级别词汇表的一致性与唯一性。 */
describe('诊断词汇表', () => {
  /** 验证所有产出问题均使用已登记诊断码与级别且无重复。 */
  it('两族产出的 code 与 level 都落在名单里，名单本身没有重复', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          prims: [
            { id: 't', kind: 'txt', src: { kind: 'slot', slot: 'gone' } },
          ],
          slots: [{ label: '没 key' }],
        },
      ],
      nodes: [{ id: 'n1', styleId: 'st-gone' }],
    }
    const issues = collectTwin2dIssues(raw)
    expect(codesOf(issues)).toEqual([
      'dangling-style',
      'dangling-slot',
      'dropped-slot',
    ])
    expect(issues.every((one) => TWIN_2D_ISSUE_CODES.includes(one.code))).toBe(
      true,
    )
    expect(
      issues.every((one) => TWIN_2D_ISSUE_LEVELS.includes(one.level)),
    ).toBe(true)
    expect(new Set(TWIN_2D_ISSUE_CODES).size).toBe(TWIN_2D_ISSUE_CODES.length)
  })
})
