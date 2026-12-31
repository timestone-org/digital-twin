/**
 * @fileoverview 测试 2D 孪生配置归一化过程中被丢弃条目与超深图元的诊断报告。
 */
import { describe, expect, it } from 'vitest'

import { TWIN_2D_MAX_PRIM_DEPTH } from '../src/constants'
import { collectTwin2dIssues } from '../src/issues'
import type { Twin2dIssue, Twin2dIssueCode } from '../src/issueTypes'
import { normalizeTwin2dConfig } from '../src/normalize'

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

/**
 * 筛选丢弃类、超深截断与无效 sprite 相关诊断。
 * @param issues 诊断问题列表
 */
function droppedOnly(issues: readonly Twin2dIssue[]): Twin2dIssue[] {
  return issues.filter(
    (issue) =>
      issue.code.startsWith('dropped-') ||
      issue.code === 'prim-too-deep' ||
      issue.code === 'dangling-sprite',
  )
}

/**
 * 构造指定嵌套深度的测试容器图元树。
 * @param depth 嵌套层数
 * @param leaf 最内层子节点列表
 */
function deepBox(
  depth: number,
  leaf: readonly unknown[] = [],
): Record<string, unknown> {
  return {
    id: `b${depth}`,
    kind: 'box',
    children: depth <= 1 ? leaf : [deepBox(depth - 1, leaf)],
  }
}

/** 验证无效或重复节点的丢弃诊断。 */
describe('dropped-node', () => {
  /** 验证缺失 id 与重复 id 输出对应错误消息。 */
  it('缺 id 与重复 id 分得开，各自说清是哪一种', () => {
    const raw = {
      nodes: [{ styleId: 'st' }, { id: 'n1' }, { id: 'n1', x: 10 }],
    }
    expect(onlyCode(collectTwin2dIssues(raw), 'dropped-node')).toEqual([
      {
        level: 'error',
        code: 'dropped-node',
        message: '节点缺少有效 ID，将忽略此节点。',
        at: 'nodes[0]',
      },
      {
        level: 'error',
        code: 'dropped-node',
        message: '节点 ID n1 重复，仅保留首个节点。',
        at: 'nodes[2]',
      },
    ])
  })

  /** 验证节点数组中的非对象条目被报告丢弃。 */
  it('数组里混进来的非对象也算被丢掉的一条', () => {
    const raw = { nodes: ['n1', { id: 'n2' }] }
    expect(
      onlyCode(collectTwin2dIssues(raw), 'dropped-node').map((one) => one.at),
    ).toEqual(['nodes[0]'])
  })

  /** 验证被丢弃节点不再继续检查其内部槽位。 */
  it('被丢掉的节点不再往里扫——整块都没了，报它内部的槽只是噪声', () => {
    const raw = { nodes: [{ slots: [{ label: '无 key' }] }] }
    expect(onlyCode(collectTwin2dIssues(raw), 'dropped-slot')).toEqual([])
  })
})

/** 验证无效或悬空连线的丢弃诊断。 */
describe('dropped-edge', () => {
  /** 验证端点指向未知节点时按起止顺序报告。 */
  it('端点指到不存在的节点时点名那个节点，起点先于终点', () => {
    const raw = {
      nodes: [{ id: 'n1', styleId: 'st' }],
      styles: [{ id: 'st' }],
      edges: [
        { id: 'e1', from: { nodeId: 'n-gone' }, to: { nodeId: 'n1' } },
        { id: 'e2', from: { nodeId: 'n1' }, to: { nodeId: 'n-also-gone' } },
      ],
    }
    expect(onlyCode(collectTwin2dIssues(raw), 'dropped-edge')).toEqual([
      {
        level: 'error',
        code: 'dropped-edge',
        message: '起点指向的节点 n-gone 不存在于当前文档中，将忽略此连线。',
        at: 'edges[0]',
      },
      {
        level: 'error',
        code: 'dropped-edge',
        message:
          '终点指向的节点 n-also-gone 不存在于当前文档中，将忽略此连线。',
        at: 'edges[1]',
      },
    ])
  })

  /** 验证缺少端点、缺少 id 及非对象连线各自报错。 */
  it('端点整个没写、连线缺 id、非对象三种各有各的说法', () => {
    const raw = {
      nodes: [{ id: 'n1', styleId: 'st' }],
      styles: [{ id: 'st' }],
      edges: [
        { id: 'e1', to: { nodeId: 'n1' } },
        { from: { nodeId: 'n1' }, to: { nodeId: 'n1' } },
        7,
      ],
    }
    expect(
      onlyCode(collectTwin2dIssues(raw), 'dropped-edge').map(
        (one) => one.message,
      ),
    ).toEqual([
      '起点未指定目标节点，将忽略此连线。',
      '连线缺少有效 ID，将忽略此连线。',
      '连线配置必须为对象，将忽略此连线。',
    ])
  })

  /** 验证重复 id 的后续连线被报告丢弃。 */
  it('同 id 的第二条连线被丢掉', () => {
    const raw = {
      nodes: [{ id: 'n1', styleId: 'st' }],
      styles: [{ id: 'st' }],
      edges: [
        { id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n1' } },
        { id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n1' } },
      ],
    }
    expect(onlyCode(collectTwin2dIssues(raw), 'dropped-edge')).toEqual([
      {
        level: 'error',
        code: 'dropped-edge',
        message: '连线 ID e1 重复，仅保留首条连线。',
        at: 'edges[1]',
      },
    ])
  })
})

/** 验证无效标注的丢弃诊断。 */
describe('dropped-mark', () => {
  /** 验证缺失 id、非法类型与重复 id 各自输出对应消息。 */
  it('缺 id、kind 认不出与重复 id 三种分得开', () => {
    const raw = {
      marks: [
        { kind: 'box' },
        { id: 'm1', kind: 'blob' },
        { id: 'm2', kind: 'text' },
        { id: 'm2', kind: 'line' },
        null,
      ],
    }
    expect(
      onlyCode(collectTwin2dIssues(raw), 'dropped-mark').map((one) => ({
        at: one.at,
        message: one.message,
      })),
    ).toEqual([
      { at: 'marks[0]', message: '标注缺少有效 ID，将忽略此标注。' },
      {
        at: 'marks[1]',
        message: '标注类型不在支持范围内（rect / line / text），将忽略此标注。',
      },
      {
        at: 'marks[3]',
        message: '标注 ID m2 重复，仅保留首条标注。',
      },
      { at: 'marks[4]', message: '标注缺少有效 ID，将忽略此标注。' },
    ])
  })
})

/** 验证无效图元的丢弃诊断。 */
describe('dropped-prim', () => {
  /** 验证图元缺 id、非法类型与同层重名各自报错并带路径。 */
  it('缺 id、kind 认不出与同层重复三种分得开，路径带 children', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          prims: [
            {
              id: '__root',
              kind: 'box',
              children: [{ kind: 'txt' }, { id: 'a', kind: 'blob' }],
            },
            { id: '__root', kind: 'box' },
          ],
        },
      ],
    }
    expect(onlyCode(collectTwin2dIssues(raw), 'dropped-prim')).toEqual([
      {
        level: 'error',
        code: 'dropped-prim',
        message: '同层图元 ID __root 重复，仅保留首个图元及其子树。',
        at: 'styles[0].prims[1]',
      },
      {
        level: 'error',
        code: 'dropped-prim',
        message: '图元缺少有效 ID，将忽略此图元及其子树。',
        at: 'styles[0].prims[0].children[0]',
      },
      {
        level: 'error',
        code: 'dropped-prim',
        message:
          '图元类型不在支持范围内（box / vec / ico / txt），将忽略此图元及其子树。',
        at: 'styles[0].prims[0].children[1]',
      },
    ])
  })

  /** 验证节点追加图元中的无效项被报告并指向 layers 路径。 */
  it('节点追加的图元层也扫，路径落在 layers 上', () => {
    const raw = { nodes: [{ id: 'n1', styleId: 'st', layers: [{}] }] }
    expect(
      onlyCode(collectTwin2dIssues(raw), 'dropped-prim').map((one) => one.at),
    ).toEqual(['nodes[0].layers[0]'])
  })

  /** 验证被丢弃样式不再继续扫描内部图元。 */
  it('被丢掉的样式不再往里扫', () => {
    const raw = { styles: [{ prims: [{ kind: 'box' }] }] }
    expect(onlyCode(collectTwin2dIssues(raw), 'dropped-prim')).toEqual([])
  })
})

/** 验证超深图元树的截断诊断。 */
describe('prim-too-deep', () => {
  /** 验证超过深度上限时仅报告触发截断的那一层。 */
  it('超过深度上限的那一层报出来，且只报那一层', () => {
    const raw = {
      styles: [{ id: 'st', prims: [deepBox(TWIN_2D_MAX_PRIM_DEPTH + 2)] }],
    }
    const children = '.children[0]'.repeat(TWIN_2D_MAX_PRIM_DEPTH)
    expect(onlyCode(collectTwin2dIssues(raw), 'prim-too-deep')).toEqual([
      {
        level: 'error',
        code: 'prim-too-deep',
        message: `图元树深度超过 ${TWIN_2D_MAX_PRIM_DEPTH} 层，超限层及其子树将被移除。`,
        at: `styles[0].prims[0]${children}`,
      },
    ])
  })

  /** 验证恰好等于深度上限的图元树不报错。 */
  it('正好到深度上限的树不报', () => {
    const raw = {
      styles: [{ id: 'st', prims: [deepBox(TWIN_2D_MAX_PRIM_DEPTH)] }],
    }
    expect(collectTwin2dIssues(raw)).toEqual([])
  })

  /** 验证超深层内无效图元仅报告超深截断。 */
  it('超深那一层里的图元再脏也只报截断，不叠一条 dropped-prim', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          prims: [deepBox(TWIN_2D_MAX_PRIM_DEPTH, [{ kind: 'box' }])],
        },
      ],
    }
    const children = '.children[0]'.repeat(TWIN_2D_MAX_PRIM_DEPTH)
    expect(collectTwin2dIssues(raw)).toEqual([
      {
        level: 'error',
        code: 'prim-too-deep',
        message: `图元树深度超过 ${TWIN_2D_MAX_PRIM_DEPTH} 层，超限层及其子树将被移除。`,
        at: `styles[0].prims[0]${children}`,
      },
    ])
  })
})

/** 验证无效或缺失 sprite 图标引用的诊断。 */
describe('dangling-sprite', () => {
  /** 验证未知及缺失 sprite id 各自输出对应错误。 */
  it('名单外的 sprite id 报出来，没写 id 的另有一句', () => {
    const raw = {
      nodes: [
        {
          id: 'n1',
          styleId: 'st',
          layers: [
            { id: 'i0', kind: 'ico', src: { kind: 'sprite', id: 'ico-nope' } },
            { id: 'i1', kind: 'ico', src: { kind: 'sprite' } },
          ],
        },
      ],
      styles: [{ id: 'st' }],
    }
    expect(onlyCode(collectTwin2dIssues(raw), 'dangling-sprite')).toEqual([
      {
        level: 'error',
        code: 'dangling-sprite',
        message: '内置图标集中未找到 ico-nope，无法显示该图标。',
        at: 'nodes[0].layers[0].src.id',
      },
      {
        level: 'error',
        code: 'dangling-sprite',
        message: '图标缺少 sprite ID，无法显示。',
        at: 'nodes[0].layers[1].src.id',
      },
    ])
  })

  /** 验证合法 sprite 与其他图标类型不触发错误。 */
  it('名单里的 sprite、其它图标来源、没写 src 的图标与非图标都不报', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          prims: [
            { id: 'i0', kind: 'ico', src: { kind: 'sprite', id: 'ico-hx' } },
            { id: 'i1', kind: 'ico', src: { kind: 'name', name: 'gauge' } },
            { id: 'i2', kind: 'ico' },
            { id: 't0', kind: 'txt' },
          ],
        },
      ],
    }
    expect(collectTwin2dIssues(raw)).toEqual([])
  })
})

/** 验证无效或重复槽位与端口的丢弃诊断。 */
describe('dropped-slot 与 dropped-port', () => {
  /** 验证样式中缺失标识或重复标识的槽位和端口被报告。 */
  it('样式里缺 key / 重复 key 的槽位与缺 id / 重复 id 的端口都报出来', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          slots: [{ label: '没 key' }, { key: 's1' }, { key: 's1' }],
          ports: [{ name: '没 id' }, { id: 'p1' }, { id: 'p1' }],
        },
      ],
    }
    const issues = collectTwin2dIssues(raw)
    expect(onlyCode(issues, 'dropped-slot')).toEqual([
      {
        level: 'error',
        code: 'dropped-slot',
        message: '槽位缺少有效标识，将忽略此槽位。',
        at: 'styles[0].slots[0]',
      },
      {
        level: 'error',
        code: 'dropped-slot',
        message: '槽位标识 s1 重复，仅保留首个槽位。',
        at: 'styles[0].slots[2]',
      },
    ])
    expect(onlyCode(issues, 'dropped-port')).toEqual([
      {
        level: 'error',
        code: 'dropped-port',
        message: '端口缺少有效 ID，将忽略此端口。',
        at: 'styles[0].ports[0]',
      },
      {
        level: 'error',
        code: 'dropped-port',
        message: '端口 ID p1 重复，仅保留首个端口。',
        at: 'styles[0].ports[2]',
      },
    ])
  })

  /** 验证节点追加的无效槽位与端口被定位到 nodes 路径。 */
  it('节点自己追加的槽位与端口同样扫，路径落在 nodes 上', () => {
    const raw = {
      styles: [{ id: 'st' }],
      nodes: [{ id: 'n1', styleId: 'st', slots: [{}], ports: [{}] }],
    }
    expect(collectTwin2dIssues(raw).map((one) => one.at)).toEqual([
      'nodes[0].slots[0]',
      'nodes[0].ports[0]',
    ])
  })
})

/** 验证无效或重复变体的丢弃诊断。 */
describe('dropped-variant', () => {
  /** 验证变体缺 id、非法条件与重复 id 各自输出对应消息。 */
  it('缺 id、条件不合法与重复 id 三种分得开', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          variants: [
            { when: { kind: 'state', state: 'hover' } },
            { id: 'v1', when: { kind: 'nope' } },
            { id: 'v2', when: { kind: 'state', state: 'hover' } },
            { id: 'v2', when: { kind: 'state', state: 'active' } },
          ],
        },
      ],
    }
    expect(
      onlyCode(collectTwin2dIssues(raw), 'dropped-variant').map((one) => ({
        at: one.at,
        message: one.message,
      })),
    ).toEqual([
      {
        at: 'styles[0].variants[0]',
        message: '变体缺少有效 ID，将忽略此变体。',
      },
      {
        at: 'styles[0].variants[1]',
        message: '变体触发条件无效，将忽略此变体。',
      },
      {
        at: 'styles[0].variants[3]',
        message: '变体 ID v2 重复，仅保留首个变体。',
      },
    ])
  })
})

/** 验证丢弃类诊断仅针对未归一化原始配置触发。 */
describe('丢弃那一族只在原始文档上有意义', () => {
  /** 验证归一化后的配置不再触发丢弃类诊断。 */
  it('把归一化输出再喂一遍，丢弃那一族一条都不剩', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          prims: [{ kind: 'box' }, deepBox(TWIN_2D_MAX_PRIM_DEPTH + 2)],
          slots: [{ label: '没 key' }],
          ports: [{ name: '没 id' }],
          variants: [{ id: 'v1', when: { kind: 'nope' } }],
        },
      ],
      nodes: [
        { styleId: 'st' },
        {
          id: 'n1',
          styleId: 'st',
          layers: [
            { id: 'i0', kind: 'ico', src: { kind: 'sprite', id: 'ico-nope' } },
          ],
        },
      ],
      edges: [{ id: 'e1', from: { nodeId: 'n-gone' }, to: { nodeId: 'n1' } }],
      marks: [{ id: 'm1', kind: 'blob' }],
    }
    const codes = droppedOnly(collectTwin2dIssues(raw)).map((one) => one.code)
    expect(codes).toEqual([
      'dropped-node',
      'dropped-edge',
      'dropped-mark',
      'dropped-prim',
      'prim-too-deep',
      'dropped-slot',
      'dropped-port',
      'dropped-variant',
      'dangling-sprite',
    ])
    const cleaned = normalizeTwin2dConfig(raw)
    expect(droppedOnly(collectTwin2dIssues(cleaned))).toEqual([])
  })
})
