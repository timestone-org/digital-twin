/**
 * @fileoverview 验证节点/连线样式及端口、槽位、变体子表的纯函数增删改与引用判定契约。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_EDGE_PRESETS,
  normalizeTwin2dConfig,
  twin2dStyleResolver,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import type { Twin2dIdFactory } from '@/pages/Twin2dEditor/scripts/nodeOps'
import {
  addEdgeStyle,
  addNodeStyle,
  addPort,
  addSlot,
  addVariant,
  duplicateEdgeStyle,
  duplicateNodeStyle,
  orderVariants,
  removeEdgeStyle,
  removeNodeStyle,
  removePort,
  removeSlot,
  removeVariant,
  restoreBuiltinEdgeStyle,
  restoreBuiltinNodeStyle,
  twin2dEdgeStyleOf,
  twin2dEdgeStyleOrigin,
  twin2dEntityExists,
  twin2dEdgeStyleUsage,
  twin2dNodeStyleOf,
  twin2dNodeStyleOrigin,
  twin2dNodeStyleUsage,
  updateEdgeStyle,
  updateNodeStyle,
  updateVariant,
  writeEdgeStyle,
  writeNodeStyle,
} from '@/pages/Twin2dEditor/scripts/styleOps'

const BUILTIN_NODE = 'circuit-resistor' // 测试用预置节点样式 ID
const BUILTIN_EDGE = 'steam' // 测试用预置连线样式 ID

/** 创建按调用顺序递增并保留前缀的 ID 工厂。 */
function idSeq(): Twin2dIdFactory {
  let seq = 0
  return (prefix) => {
    seq += 1
    return `${prefix}-${seq}`
  }
}

/** 构造包含自建样式、节点与连线的测试配置。 */
function configOf(): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [{ id: 'custom', name: '自建', size: { w: 40, h: 20 } }],
    edgeStyles: [{ id: 'my-wire', name: '我的线' }],
    nodes: [
      { id: 'n1', styleId: 'custom' },
      { id: 'n2', styleId: BUILTIN_NODE },
      { id: 'n3', styleId: 'custom' },
    ],
    edges: [
      {
        id: 'e1',
        styleId: 'my-wire',
        from: { nodeId: 'n1' },
        to: { nodeId: 'n2' },
      },
      {
        id: 'e2',
        styleId: BUILTIN_EDGE,
        from: { nodeId: 'n2' },
        to: { nodeId: 'n3' },
      },
    ],
  })
}

/**
 * 获取配置中生效的指定节点样式，缺失时抛出错误。
 * @param config 画布配置
 * @param id 节点样式 ID
 */
function styleOf(config: Twin2dConfig, id: string): Twin2dNodeStyle {
  const style = twin2dNodeStyleOf(config, id)
  if (style === null) throw new Error(`样式 ${id} 不在`)
  return style
}

/**
 * 提取配置中所有文档节点样式的 ID 列表。
 * @param config 画布配置
 */
function styleIds(config: Twin2dConfig): string[] {
  return config.styles.map((style) => style.id)
}

/** 验证节点与连线样式来源分类。 */
describe('样式来路', () => {
  /** 验证仅存在于预置库的样式判定为 builtin。 */
  it('预置库里有而文档里没有的是内置', () => {
    expect(twin2dNodeStyleOrigin(configOf(), BUILTIN_NODE)).toBe('builtin')
    expect(twin2dEdgeStyleOrigin(configOf(), BUILTIN_EDGE)).toBe('builtin')
  })

  /** 验证同时存在于预置库与文档的样式判定为 override。 */
  it('两边都有的是覆盖', () => {
    const base = styleOf(configOf(), BUILTIN_NODE)
    const next = writeNodeStyle(configOf(), { ...base, name: '改过的' })

    expect(twin2dNodeStyleOrigin(next, BUILTIN_NODE)).toBe('override')
  })

  /** 验证仅存在于文档的样式判定为 custom。 */
  it('只有文档里有的是自建', () => {
    expect(twin2dNodeStyleOrigin(configOf(), 'custom')).toBe('custom')
    expect(twin2dEdgeStyleOrigin(configOf(), 'my-wire')).toBe('custom')
  })

  /** 验证预置库与文档均不存在的样式判定为 missing。 */
  it('哪儿都没有的是缺席', () => {
    expect(twin2dNodeStyleOrigin(configOf(), '没有这个')).toBe('missing')
    expect(twin2dEdgeStyleOrigin(configOf(), '没有这个')).toBe('missing')
  })
})

/** 验证生效样式解析优先级。 */
describe('取当下生效的那一份', () => {
  /** 验证节点样式查询与 twin2dStyleResolver 结果一致。 */
  it('节点样式与包里的解析器同一条口径', () => {
    const config = writeNodeStyle(configOf(), {
      ...styleOf(configOf(), BUILTIN_NODE),
      name: '改过的',
    })
    const resolve = twin2dStyleResolver(config)

    expect(twin2dNodeStyleOf(config, BUILTIN_NODE)).toBe(resolve(BUILTIN_NODE))
    expect(twin2dNodeStyleOf(config, 'custom')).toBe(resolve('custom'))
    expect(twin2dNodeStyleOf(config, '没有这个')).toBeNull()
  })

  /** 验证连线样式优先取文档定义并回退到预置库。 */
  it('连线样式也是文档优先、落不到才回预置库', () => {
    const config = configOf()

    expect(twin2dEdgeStyleOf(config, 'my-wire')?.name).toBe('我的线')
    expect(twin2dEdgeStyleOf(config, BUILTIN_EDGE)?.id).toBe(BUILTIN_EDGE)
    expect(twin2dEdgeStyleOf(config, '没有这个')).toBeNull()
  })
})

/** 验证新建与复制节点和连线样式。 */
describe('新建与复制', () => {
  /** 验证新建节点样式追加至末尾并返回新 ID。 */
  it('新建的节点样式追加在末尾并交出新 id', () => {
    const added = addNodeStyle(configOf(), { name: '新的' }, idSeq())

    expect(added.id).toBe('style-1')
    expect(styleIds(added.config)).toEqual(['custom', 'style-1'])
  })

  /** 验证缺失字段由归一化补全默认属性。 */
  it('缺省交给归一化补，不在这里抄一份', () => {
    const added = addNodeStyle(configOf(), { name: '新的' }, idSeq())
    const style = added.config.styles.at(-1)

    expect(style?.defaultStatus).toBe('online')
    expect(style?.size.w).toBeGreaterThan(0)
    expect(style?.prims).toEqual([])
  })

  /** 验证复制内置节点样式生成新 ID 且其余字段一致。 */
  it('复制内置样式 = 另存为自定义：换个 id，其余逐字相同', () => {
    const source = styleOf(configOf(), BUILTIN_NODE)
    const added = duplicateNodeStyle(configOf(), source, idSeq())
    const copy = added.config.styles.at(-1)

    expect(added.id).toBe(`${BUILTIN_NODE}-1`)
    expect(copy).toEqual({ ...source, id: `${BUILTIN_NODE}-1` })
  })

  /** 验证复制操作不修改预置库中的原样式。 */
  it('复制不动预置库里的那一份', () => {
    const source = styleOf(configOf(), BUILTIN_NODE)
    duplicateNodeStyle(configOf(), source, idSeq())

    expect(TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(BUILTIN_NODE)).toEqual(source)
  })

  /** 验证复制内置连线样式生成新 ID 且其余字段一致。 */
  it('复制内置连线样式也是换个 id、其余逐字相同', () => {
    const source = twin2dEdgeStyleOf(configOf(), BUILTIN_EDGE)
    const copied =
      source === null ? null : duplicateEdgeStyle(configOf(), source, idSeq())

    expect(copied?.id).toBe(`${BUILTIN_EDGE}-1`)
    expect(copied?.config.edgeStyles.at(-1)).toEqual({
      ...source,
      id: `${BUILTIN_EDGE}-1`,
    })
  })

  /** 验证新建与复制结果再次归一化保持幂等。 */
  it('新建与复制之后再归一化不变形', () => {
    const added = addNodeStyle(configOf(), { name: '新的' }, idSeq())
    const source = styleOf(added.config, BUILTIN_NODE)
    const copied = duplicateNodeStyle(added.config, source, idSeq())

    expect(normalizeTwin2dConfig(added.config)).toEqual(added.config)
    expect(normalizeTwin2dConfig(copied.config)).toEqual(copied.config)
  })

  /** 验证新建连线样式追加至末尾。 */
  it('新建的连线样式追加在末尾', () => {
    const added = addEdgeStyle(configOf(), { name: '新线' }, idSeq())

    expect(added.id).toBe('edge-style-1')
    expect(added.config.edgeStyles.map((style) => style.id)).toEqual([
      'my-wire',
      'edge-style-1',
    ])
  })
})

/** 验证样式字段更新与覆盖写入行为。 */
describe('改字段', () => {
  /** 验证更新文档已有样式时就地替换而不新增。 */
  it('文档里已有的就地换掉，不新增条目', () => {
    const config = configOf()
    const next = updateNodeStyle(config, styleOf(config, 'custom'), {
      name: '改过的',
    })

    expect(styleIds(next)).toEqual(['custom'])
    expect(next.styles.at(0)?.name).toBe('改过的')
  })

  /** 验证更新内置样式时在文档中写入同 ID 覆盖条目。 */
  it('改内置样式 = 在文档里落一份同 id 的覆盖', () => {
    const config = configOf()
    const next = updateNodeStyle(config, styleOf(config, BUILTIN_NODE), {
      accent: 'var(--state-warning)',
    })

    expect(styleIds(next)).toEqual(['custom', BUILTIN_NODE])
    expect(twin2dNodeStyleOrigin(next, BUILTIN_NODE)).toBe('override')
    expect(twin2dNodeStyleOf(next, BUILTIN_NODE)?.accent).toBe(
      'var(--state-warning)',
    )
  })

  /** 验证字段更新保留用户输入的尾随空格。 */
  it('改值不过归一化，用户敲的空格留得住', () => {
    const config = configOf()
    const next = updateNodeStyle(config, styleOf(config, 'custom'), {
      name: '一号 ',
    })

    expect(next.styles.at(0)?.name).toBe('一号 ')
  })

  /** 验证更新内置连线样式时写入同 ID 覆盖条目。 */
  it('连线样式改字段也落同 id 的覆盖', () => {
    const config = configOf()
    const base = twin2dEdgeStyleOf(config, BUILTIN_EDGE)
    const next =
      base === null ? config : updateEdgeStyle(config, base, { name: '改过的' })

    expect(next.edgeStyles.map((style) => style.id)).toEqual([
      'my-wire',
      BUILTIN_EDGE,
    ])
    expect(twin2dEdgeStyleOf(next, BUILTIN_EDGE)?.name).toBe('改过的')
  })

  /** 验证整份写入按 ID 决定替换或追加。 */
  it('整份写回认同 id：有就换掉，没有才追加', () => {
    const config = configOf()
    const mine = twin2dEdgeStyleOf(config, 'my-wire')
    const swapped =
      mine === null ? config : writeEdgeStyle(config, { ...mine, name: '换过' })
    const appended =
      mine === null
        ? config
        : writeEdgeStyle(config, { ...mine, id: '另一条', name: '另一条' })

    expect(swapped.edgeStyles.map((style) => style.id)).toEqual(['my-wire'])
    expect(swapped.edgeStyles.at(0)?.name).toBe('换过')
    expect(appended.edgeStyles.map((style) => style.id)).toEqual([
      'my-wire',
      '另一条',
    ])
  })
})

/** 验证删除样式与恢复内置样式行为。 */
describe('删样式与恢复内置', () => {
  /** 验证恢复内置会移除文档中的对应覆盖项。 */
  it('恢复内置就是把那条覆盖删掉，样式表里不再有那个 id', () => {
    const config = configOf()
    const covered = updateNodeStyle(config, styleOf(config, BUILTIN_NODE), {
      name: '改过的',
    })
    const restored = restoreBuiltinNodeStyle(covered, BUILTIN_NODE)

    expect(styleIds(covered)).toContain(BUILTIN_NODE)
    expect(styleIds(restored)).not.toContain(BUILTIN_NODE)
    expect(styleIds(restored)).toEqual(['custom'])
  })

  /** 验证恢复内置后仍可解析到预置库中的样式。 */
  it('恢复内置不把预置数据写进文档，节点仍解析得到样式', () => {
    const config = configOf()
    const covered = updateNodeStyle(config, styleOf(config, BUILTIN_NODE), {
      name: '改过的',
    })
    const restored = restoreBuiltinNodeStyle(covered, BUILTIN_NODE)

    expect(twin2dNodeStyleOf(restored, BUILTIN_NODE)).toEqual(
      TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(BUILTIN_NODE),
    )
  })

  /** 验证对自建样式恢复内置返回原配置引用。 */
  it('对自建样式点恢复内置一步都不动', () => {
    const config = configOf()

    expect(restoreBuiltinNodeStyle(config, 'custom')).toBe(config)
    expect(restoreBuiltinEdgeStyle(config, 'my-wire')).toBe(config)
  })

  /** 验证无覆盖项时恢复内置返回原配置引用。 */
  it('没有覆盖时恢复内置也原样返回入参那个引用', () => {
    const config = configOf()

    expect(restoreBuiltinNodeStyle(config, BUILTIN_NODE)).toBe(config)
    expect(restoreBuiltinEdgeStyle(config, BUILTIN_EDGE)).toBe(config)
  })

  /** 验证连线样式恢复内置会删除对应覆盖项。 */
  it('连线样式的恢复内置同样是删覆盖', () => {
    const config = configOf()
    const base = twin2dEdgeStyleOf(config, BUILTIN_EDGE)
    const covered =
      base === null ? config : updateEdgeStyle(config, base, { name: '改过的' })
    const restored = restoreBuiltinEdgeStyle(covered, BUILTIN_EDGE)

    expect(restored.edgeStyles.map((style) => style.id)).toEqual(['my-wire'])
  })

  /** 验证删除自建节点样式时报告悬空节点 ID。 */
  it('删自建样式要报出会因此悬空的那些节点', () => {
    const removal = removeNodeStyle(configOf(), 'custom')

    expect(styleIds(removal.config)).toEqual([])
    expect(removal.dangling).toEqual(['n1', 'n3'])
  })

  /** 验证删除节点样式覆盖项时不产生悬空节点。 */
  it('删的是内置覆盖时一个实体都不悬空', () => {
    const config = configOf()
    const covered = updateNodeStyle(config, styleOf(config, BUILTIN_NODE), {
      name: '改过的',
    })
    const removal = removeNodeStyle(covered, BUILTIN_NODE)

    expect(removal.dangling).toEqual([])
    expect(twin2dNodeStyleOf(removal.config, BUILTIN_NODE)).not.toBeNull()
  })

  /** 验证删除不存在的样式时返回原配置引用。 */
  it('删不存在的样式原样返回入参那个引用', () => {
    const config = configOf()

    expect(removeNodeStyle(config, '没有这个').config).toBe(config)
    expect(removeEdgeStyle(config, '没有这个').config).toBe(config)
  })

  /** 验证删除自建连线样式时报告悬空连线 ID。 */
  it('删连线样式报出会悬空的那些连线', () => {
    const removal = removeEdgeStyle(configOf(), 'my-wire')

    expect(removal.dangling).toEqual(['e1'])
  })

  /** 验证删除连线样式覆盖项时不产生悬空连线。 */
  it('删的是连线样式的内置覆盖时一条线都不悬空', () => {
    const config = configOf()
    const base = twin2dEdgeStyleOf(config, BUILTIN_EDGE)
    const covered =
      base === null ? config : updateEdgeStyle(config, base, { name: '改过的' })
    const removal = removeEdgeStyle(covered, BUILTIN_EDGE)

    expect(removal.dangling).toEqual([])
    expect(twin2dEdgeStyleOf(removal.config, BUILTIN_EDGE)).not.toBeNull()
  })
})

/** 验证样式引用关系查询。 */
describe('谁在引用', () => {
  /** 验证按样式 ID 准确返回引用的节点和连线 ID 列表。 */
  it('按样式 id 数出节点与连线', () => {
    const config = configOf()

    expect(twin2dNodeStyleUsage(config, 'custom')).toEqual(['n1', 'n3'])
    expect(twin2dNodeStyleUsage(config, BUILTIN_NODE)).toEqual(['n2'])
    expect(twin2dEdgeStyleUsage(config, BUILTIN_EDGE)).toEqual(['e2'])
    expect(twin2dNodeStyleUsage(config, '没有这个')).toEqual([])
  })
})

/** 验证样式端口子表的新增与删除。 */
describe('端口', () => {
  /** 验证未指定端口 ID 时由工厂生成新 ID。 */
  it('不点名 id 就现造一个', () => {
    const config = configOf()
    const added = addPort(config, styleOf(config, 'custom'), {}, idSeq())

    expect(added.id).toBe('port-1')
    expect(added.config.styles.at(0)?.ports.map((port) => port.id)).toEqual([
      'port-1',
    ])
  })

  /** 验证指定端口 ID 时原样采用。 */
  it('点名的 id 就用点名的那个', () => {
    const config = configOf()
    const added = addPort(
      config,
      styleOf(config, 'custom'),
      { id: 'GND', name: 'GND' },
      idSeq(),
    )

    expect(added.id).toBe('GND')
  })

  /** 验证指定重复端口 ID 时拒绝新增并返回原配置引用。 */
  it('点名的 id 撞了就加不进去，配置原样返回', () => {
    const config = configOf()
    const once = addPort(
      config,
      styleOf(config, 'custom'),
      { id: 'A' },
      idSeq(),
    )
    const twice = addPort(
      once.config,
      styleOf(once.config, 'custom'),
      { id: 'A' },
      idSeq(),
    )

    expect(twice.id).toBeNull()
    expect(twice.config).toBe(once.config)
  })

  /** 验证给内置样式新增端口会在文档中写入覆盖项。 */
  it('给内置样式加端口会落一份覆盖', () => {
    const config = configOf()
    const added = addPort(
      config,
      styleOf(config, BUILTIN_NODE),
      { id: 'extra' },
      idSeq(),
    )

    expect(twin2dNodeStyleOrigin(added.config, BUILTIN_NODE)).toBe('override')
    expect(
      twin2dNodeStyleOf(added.config, BUILTIN_NODE)?.ports.at(-1)?.id,
    ).toBe('extra')
  })

  /** 验证删除端口有效且缺失端口时返回原配置引用。 */
  it('删端口；删不存在的原样返回入参那份配置', () => {
    const config = configOf()
    const added = addPort(
      config,
      styleOf(config, 'custom'),
      { id: 'A' },
      idSeq(),
    )
    const style = styleOf(added.config, 'custom')

    expect(removePort(added.config, style, 'A').styles.at(0)?.ports).toEqual([])
    expect(removePort(added.config, style, '没有这个')).toBe(added.config)
  })

  /** 验证新增端口结果再次归一化保持幂等。 */
  it('加端口之后再归一化不变形', () => {
    const config = configOf()
    const added = addPort(
      config,
      styleOf(config, 'custom'),
      { id: 'A' },
      idSeq(),
    )

    expect(normalizeTwin2dConfig(added.config)).toEqual(added.config)
  })
})

/** 验证样式槽位子表的新增与删除。 */
describe('槽位', () => {
  /** 验证新增槽位按顺序追加至末尾。 */
  it('新槽追加在末尾：文档序就是绑定行的行序', () => {
    const config = configOf()
    const first = addSlot(
      config,
      styleOf(config, 'custom'),
      { key: 'power' },
      idSeq(),
    )
    const second = addSlot(
      first.config,
      styleOf(first.config, 'custom'),
      { key: 'flow' },
      idSeq(),
    )

    expect(second.config.styles.at(0)?.slots.map((slot) => slot.key)).toEqual([
      'power',
      'flow',
    ])
  })

  /** 验证未指定槽键时自动生成新键。 */
  it('不点名槽键就现造一个', () => {
    const config = configOf()
    const added = addSlot(config, styleOf(config, 'custom'), {}, idSeq())

    expect(added.id).toBe('slot-1')
  })

  /** 验证槽键重复时拒绝新增并返回原配置引用。 */
  it('槽键撞了就加不进去，配置原样返回', () => {
    const config = configOf()
    const once = addSlot(
      config,
      styleOf(config, 'custom'),
      { key: 'power' },
      idSeq(),
    )
    const twice = addSlot(
      once.config,
      styleOf(once.config, 'custom'),
      { key: 'power' },
      idSeq(),
    )

    expect(twice.id).toBeNull()
    expect(twice.config).toBe(once.config)
  })

  /** 验证删除槽位有效且缺失槽键时返回原配置引用。 */
  it('删槽位；删不存在的原样返回入参那份配置', () => {
    const config = configOf()
    const added = addSlot(
      config,
      styleOf(config, 'custom'),
      { key: 'power' },
      idSeq(),
    )
    const style = styleOf(added.config, 'custom')

    expect(
      removeSlot(added.config, style, 'power').styles.at(0)?.slots,
    ).toEqual([])
    expect(removeSlot(added.config, style, '没有这个')).toBe(added.config)
  })
})

/** 验证样式变体子表的增删改与排序。 */
describe('变体', () => {
  const WHEN = { kind: 'state', state: 'hover' } as const

  /** 验证缺少合法触发条件时拒绝新增并返回原配置引用。 */
  it('条件认不出就加不进去，配置原样返回', () => {
    const config = configOf()
    const added = addVariant(config, styleOf(config, 'custom'), {}, idSeq())

    expect(added.id).toBeNull()
    expect(added.config).toBe(config)
  })

  /** 验证新变体按文档顺序追加至末尾。 */
  it('新变体追加在末尾：文档序就是覆盖序', () => {
    const config = configOf()
    const first = addVariant(
      config,
      styleOf(config, 'custom'),
      { when: WHEN },
      idSeq(),
    )
    const second = addVariant(
      first.config,
      styleOf(first.config, 'custom'),
      { when: WHEN },
      idSeq(),
    )

    expect(
      second.config.styles.at(0)?.variants.map((variant) => variant.id),
    ).toEqual(['variant-1', 'variant-2'])
  })

  /** 验证按 ID 更新变体且缺失时返回原配置引用。 */
  it('改变体按 id 寻址，不在就原样返回入参那份配置', () => {
    const config = configOf()
    const added = addVariant(
      config,
      styleOf(config, 'custom'),
      { when: WHEN },
      idSeq(),
    )
    const variant = added.config.styles.at(0)?.variants.at(0)
    const style = styleOf(added.config, 'custom')
    const lifted =
      variant === undefined
        ? added.config
        : updateVariant(added.config, style, {
            ...variant,
            rootPatch: { lift: 3 },
          })
    const missing =
      variant === undefined
        ? added.config
        : updateVariant(added.config, style, { ...variant, id: '没有这个' })

    expect(lifted.styles.at(0)?.variants.at(0)?.rootPatch).toEqual({ lift: 3 })
    expect(missing).toBe(added.config)
  })

  /** 验证删除变体有效且缺失时返回原配置引用。 */
  it('删变体；删不存在的原样返回入参那份配置', () => {
    const config = configOf()
    const added = addVariant(
      config,
      styleOf(config, 'custom'),
      { when: WHEN },
      idSeq(),
    )
    const style = styleOf(added.config, 'custom')

    expect(
      removeVariant(added.config, style, 'variant-1').styles.at(0)?.variants,
    ).toEqual([])
    expect(removeVariant(added.config, style, '没有这个')).toBe(added.config)
  })

  /** 验证变体排序可调整顺序且在边界时返回原配置引用。 */
  it('调次序就是调覆盖序；已经到顶再上移原样返回入参那份配置', () => {
    const config = configOf()
    const first = addVariant(
      config,
      styleOf(config, 'custom'),
      { when: WHEN },
      idSeq(),
    )
    const second = addVariant(
      first.config,
      styleOf(first.config, 'custom'),
      { when: WHEN },
      idSeq(),
    )
    const style = styleOf(second.config, 'custom')
    const moved = orderVariants(second.config, style, 'variant-1', 'front')

    expect(moved.styles.at(0)?.variants.map((variant) => variant.id)).toEqual([
      'variant-2',
      'variant-1',
    ])
    expect(orderVariants(second.config, style, 'variant-2', 'front')).toBe(
      second.config,
    )
  })
})

/** 验证样式与变体更新的结构共享语义。 */
describe('只动点名的那一条', () => {
  /** 构造包含成对样式及子表项的测试配置。 */
  function pairsConfig(): Twin2dConfig {
    return normalizeTwin2dConfig({
      styles: [
        { id: 's1', name: '一号' },
        {
          id: 's2',
          name: '二号',
          ports: [{ id: 'p1' }, { id: 'p2' }],
          slots: [{ key: 'k1' }, { key: 'k2' }],
          variants: [
            { id: 'v1', when: { kind: 'state', state: 'hover' } },
            { id: 'v2', when: { kind: 'state', state: 'selected' } },
          ],
        },
      ],
      edgeStyles: [
        { id: 'w1', name: '一号线' },
        { id: 'w2', name: '二号线' },
      ],
    })
  }

  /** 验证更新单个样式时保留同表其余条目引用。 */
  it('样式表里别的条目连引用都不换', () => {
    const config = pairsConfig()
    const style = styleOf(config, 's2')
    const edge = twin2dEdgeStyleOf(config, 'w2')
    const next = writeNodeStyle(config, { ...style, name: '换过' })
    const nextEdge =
      edge === null ? config : writeEdgeStyle(config, { ...edge, name: '换过' })

    expect(next.styles.at(0)).toBe(config.styles.at(0))
    expect(next.styles.at(1)?.name).toBe('换过')
    expect(nextEdge.edgeStyles.at(0)).toBe(config.edgeStyles.at(0))
    expect(nextEdge.edgeStyles.at(1)?.name).toBe('换过')
  })

  /** 验证更新单个变体时保留同表其余条目引用。 */
  it('变体表里别的条目也连引用都不换', () => {
    const config = pairsConfig()
    const style = styleOf(config, 's2')
    const variant = style.variants.at(1)
    const withVariant =
      variant === undefined
        ? config
        : updateVariant(config, style, { ...variant, rootPatch: { lift: 2 } })

    expect(styleOf(withVariant, 's2').variants.at(0)).toBe(style.variants.at(0))
    expect(styleOf(withVariant, 's2').variants.at(1)?.rootPatch).toEqual({
      lift: 2,
    })
  })
})

/** 验证实体存在性判定规则。 */
describe('悬空判定', () => {
  /** 验证节点与连线样式存在性同时检索文档与预置库。 */
  it('两条样式轴连预置库一起认，文档里没有也算在', () => {
    const config = normalizeTwin2dConfig({})
    const builtin = TWIN_2D_BUILTIN_NODE_STYLES[0]?.id ?? ''
    const edge = TWIN_2D_EDGE_PRESETS[0]?.id ?? ''

    expect(twin2dEntityExists(config, 'styles', builtin)).toBe(true)
    expect(twin2dEntityExists(config, 'edgeStyles', edge)).toBe(true)
    expect(twin2dEntityExists(config, 'styles', 'no-such-style')).toBe(false)
    expect(twin2dEntityExists(config, 'edgeStyles', 'no-such-style')).toBe(
      false,
    )
  })

  /** 验证画布实体存在性仅检索当前文档集合。 */
  it('画布三类只认文档里那些', () => {
    const config = normalizeTwin2dConfig({
      nodes: [{ id: 'n1', styleId: 'x' }],
    })

    expect(twin2dEntityExists(config, 'nodes', 'n1')).toBe(true)
    expect(twin2dEntityExists(config, 'nodes', 'n2')).toBe(false)
    expect(twin2dEntityExists(config, 'marks', 'n1')).toBe(false)
  })
})
