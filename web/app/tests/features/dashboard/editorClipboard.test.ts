/**
 * @fileoverview 验证编辑器剪贴板的子树构建、联动规则裁剪、双通道读写与粘贴重映射契约。
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { DashboardNodePayload, InteractionRule } from '@dt/contracts'

import {
  __resetClipboard,
  buildClipboardPayload,
  nextPasteOffset,
  pasteNodes,
  readClipboard,
  writeClipboard,
  type ClipboardPayload,
} from '@/features/dashboard/editorClipboard'

/**
 * 构造测试用大屏节点。
 * @param id 节点标识
 * @param parentId 父节点标识
 * @param moduleType 模块类型
 * @param zIndex 同层堆叠序
 */
function node(
  id: string,
  parentId: string | null,
  moduleType = 'text-block',
  zIndex = 0,
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd-1',
    parentId,
    clientKey: null,
    moduleType,
    x: 10,
    y: 20,
    w: 100,
    h: 50,
    zIndex,
    isVisible: true,
    configJson: { title: id },
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:00Z',
    bindings: [],
  }
}

/** 恒不将节点视为区域单例的测试谓词。 */
const NEVER_REGION = (): boolean => false

/**
 * 构造点击触发的显隐联动规则。
 * @param id 规则标识
 * @param from 触发源节点标识
 * @param targets 受控目标节点标识列表
 */
function showRule(
  id: string,
  from: string,
  targets: string[],
): InteractionRule {
  return {
    id,
    source: { nodeId: from, event: 'click' },
    action: { type: 'show', targets },
  }
}

afterEach(__resetClipboard)

/** 验证复制载荷的去重、过滤与父先子后排序。 */
describe('构建 payload', () => {
  /** 验证选中祖先时整棵子树仅保留一个根入口入板。 */
  it('祖先被选中时后代不单独入板，但整棵子树都在', () => {
    const nodes = [node('a', null), node('a1', 'a'), node('a2', 'a')]
    const draft = buildClipboardPayload(nodes, ['a', 'a1'], NEVER_REGION, [])
    expect(draft?.payload.nodes.map((item) => item.ck).sort()).toEqual([
      'a',
      'a1',
      'a2',
    ])
    expect(
      draft?.payload.nodes.filter((item) => item.parentCk === null),
    ).toHaveLength(1)
  })

  /** 验证区域单例被剔除且全部被过滤时返回空。 */
  it('钉位单例不参与复制；全被剔除时给 null', () => {
    const nodes = [node('h', null, 'header')]
    expect(
      buildClipboardPayload(nodes, ['h'], (type) => type === 'header', []),
    ).toBeNull()
  })

  /** 验证载荷中父节点排列在子节点之前。 */
  it('父在子前，粘贴方按序就能建父引用', () => {
    const nodes = [node('a', null), node('a1', 'a'), node('a11', 'a1')]
    const draft = buildClipboardPayload(nodes, ['a'], NEVER_REGION, [])
    const order = draft?.payload.nodes.map((item) => item.ck) ?? []
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('a1'))
    expect(order.indexOf('a1')).toBeLessThan(order.indexOf('a11'))
  })
})

/** 验证联动规则随复制节点集的保留、裁剪与丢弃计数。 */
describe('联动规则跟着选中集走', () => {
  const nodes = [node('a', null), node('b', null), node('out', null)]

  /** 验证源与目标均在复制集内的规则完整保留。 */
  it('源与目标都在复制集内的规则跟着走', () => {
    const draft = buildClipboardPayload(nodes, ['a', 'b'], NEVER_REGION, [
      showRule('r-1', 'a', ['b']),
    ])
    expect(draft?.payload.rules).toEqual([
      {
        sourceCk: 'a',
        event: 'click',
        action: { type: 'show', targets: ['b'] },
      },
    ])
    expect(draft?.droppedRules).toBe(0)
  })

  /** 验证源节点不在复制集内的规则不计入丢弃。 */
  it('源不在复制集内的规则不是这次复制的事，不算丢弃', () => {
    const draft = buildClipboardPayload(nodes, ['a'], NEVER_REGION, [
      showRule('r-1', 'out', ['a']),
    ])
    expect(draft?.payload.rules).toEqual([])
    expect(draft?.droppedRules).toBe(0)
  })

  /** 验证目标全部落在复制集外的规则被丢弃并计数。 */
  it('目标全落在复制集外的规则整条丢弃并计数', () => {
    const draft = buildClipboardPayload(nodes, ['a'], NEVER_REGION, [
      showRule('r-1', 'a', ['out']),
    ])
    expect(draft?.payload.rules).toEqual([])
    expect(draft?.droppedRules).toBe(1)
  })

  /** 验证部分目标在复制集内时裁剪保留有效目标。 */
  it('只有部分目标在复制集内时裁剪着带走，不整条丢', () => {
    const draft = buildClipboardPayload(nodes, ['a', 'b'], NEVER_REGION, [
      showRule('r-1', 'a', ['b', 'out']),
    ])
    expect(draft?.payload.rules[0]?.action).toEqual({
      type: 'show',
      targets: ['b'],
    })
    expect(draft?.droppedRules).toBe(0)
  })

  /** 验证跨屏跳转规则的目标句柄原样保留。 */
  it('跨屏跳转的目标是大屏句柄不是节点，原样带走', () => {
    const draft = buildClipboardPayload(nodes, ['a'], NEVER_REGION, [
      {
        id: 'r-1',
        source: { nodeId: 'a', event: 'click' },
        action: { type: 'navigate', target: 'other-dashboard' },
      },
    ])
    expect(draft?.payload.rules[0]?.action).toEqual({
      type: 'navigate',
      target: 'other-dashboard',
    })
  })

  /** 验证弹窗打开规则按内容节点是否随行决定保留或丢弃。 */
  it('弹窗内容节点没一起复制时整条丢，一起复制时跟着走', () => {
    /**
     * 构造打开弹窗的测试联动规则。
     * @param id 规则标识
     * @param target 弹窗内容节点标识
     */
    const openModal = (id: string, target: string): InteractionRule => ({
      id,
      source: { nodeId: 'a', event: 'click' },
      action: { type: 'openModal', target, title: '详情' },
    })
    const alone = buildClipboardPayload(nodes, ['a'], NEVER_REGION, [
      openModal('r-1', 'out'),
    ])
    expect(alone?.payload.rules).toEqual([])
    expect(alone?.droppedRules).toBe(1)

    const together = buildClipboardPayload(nodes, ['a', 'b'], NEVER_REGION, [
      openModal('r-1', 'b'),
    ])
    expect(together?.payload.rules[0]?.action).toEqual({
      type: 'openModal',
      target: 'b',
      title: '详情',
    })
  })

  /** 验证互斥组按有效目标裁剪并在组清空时丢弃整条规则。 */
  it('互斥组里目标全出局的那组丢掉，组全没了整条丢', () => {
    const draft = buildClipboardPayload(nodes, ['a', 'b'], NEVER_REGION, [
      {
        id: 'r-1',
        source: { nodeId: 'a', event: 'select' },
        action: {
          type: 'setActive',
          groups: [
            { value: 'x', targets: ['b'] },
            { value: 'y', targets: ['out'] },
          ],
        },
      },
      {
        id: 'r-2',
        source: { nodeId: 'a', event: 'select' },
        action: {
          type: 'setActive',
          groups: [{ value: 'z', targets: ['out'] }],
        },
      },
    ])
    expect(draft?.payload.rules).toHaveLength(1)
    expect(draft?.payload.rules[0]?.action).toEqual({
      type: 'setActive',
      groups: [{ value: 'x', targets: ['b'] }],
    })
    expect(draft?.droppedRules).toBe(1)
  })
})

/** 验证剪贴板读写同步、粘贴偏移重置与脏数据防御。 */
describe('读写通道', () => {
  /** 验证写入后可读回并在重新复制时重置粘贴偏移。 */
  it('写入后可读回，且复制会把粘贴偏移归零', () => {
    const draft = buildClipboardPayload(
      [node('a', null)],
      ['a'],
      NEVER_REGION,
      [],
    )
    expect(draft).not.toBeNull()
    if (draft === null) return
    writeClipboard(draft.payload)
    expect(nextPasteOffset()).toBe(16)
    expect(nextPasteOffset()).toBe(32)
    writeClipboard(draft.payload)
    expect(nextPasteOffset()).toBe(16)
    expect(readClipboard()?.nodes).toHaveLength(1)
  })

  /** 验证较新的跨标签页剪贴板数据会覆盖当前内存并重置偏移。 */
  it('别的标签页后来复制的那份更新，就换成它并把偏移归零', () => {
    const mine = buildClipboardPayload(
      [node('a', null)],
      ['a'],
      NEVER_REGION,
      [],
    )
    if (mine === null) return
    writeClipboard(mine.payload)
    expect(nextPasteOffset()).toBe(16)
    const newer: ClipboardPayload = {
      ...mine.payload,
      stampMs: mine.payload.stampMs + 1,
      nodes: [...mine.payload.nodes, ...mine.payload.nodes],
    }
    localStorage.setItem('dt.editor.clipboard', JSON.stringify(newer))
    expect(readClipboard()?.nodes).toHaveLength(2)
    expect(nextPasteOffset()).toBe(16)
  })

  /** 验证较旧的本地存储数据不会覆盖较新的内存剪贴板。 */
  it('localStorage 里那份更旧时不换，内存里的仍然算数', () => {
    const mine = buildClipboardPayload(
      [node('a', null)],
      ['a'],
      NEVER_REGION,
      [],
    )
    if (mine === null) return
    writeClipboard(mine.payload)
    localStorage.setItem(
      'dt.editor.clipboard',
      JSON.stringify({
        ...mine.payload,
        stampMs: mine.payload.stampMs - 1,
        nodes: [...mine.payload.nodes, ...mine.payload.nodes],
      }),
    )
    expect(readClipboard()?.nodes).toHaveLength(1)
  })

  /** 验证非法本地存储内容读取为空而非抛错。 */
  it('localStorage 里的脏数据读出来是 null 而不是崩', () => {
    localStorage.setItem('dt.editor.clipboard', '{"version":9,"nodes":[]}')
    expect(readClipboard()).toBeNull()
    localStorage.setItem('dt.editor.clipboard', 'not-json')
    expect(readClipboard()).toBeNull()
  })
})

/** 验证粘贴操作对节点标识、子树结构、联动规则和绑定的重映射行为。 */
describe('粘贴', () => {
  /** 验证粘贴时重新分配标识、保持子树关系并仅偏移根节点。 */
  it('全部重发 id、子树结构保住、根落到目标层并加偏移', () => {
    const source = [node('a', null), node('a1', 'a', 'text-block', 3)]
    const draft = buildClipboardPayload(source, ['a'], NEVER_REGION, [])
    expect(draft).not.toBeNull()
    if (draft === null) return
    const result = pasteNodes({
      nodes: source,
      payload: draft.payload,
      dashboardId: 'd-1',
      targetParentId: null,
      offset: 16,
      zIndexStart: 7,
    })
    expect(result.nodes).toHaveLength(4)
    const pastedRootId = result.pastedIds[0]
    const pastedRoot = result.nodes.find((item) => item.id === pastedRootId)
    expect(pastedRoot).toBeDefined()
    expect(pastedRoot?.id).not.toBe('a')
    expect(pastedRoot?.x).toBe(26)
    expect(pastedRoot?.zIndex).toBe(7)
    const pastedChild = result.nodes.find(
      (item) => item.parentId === pastedRootId,
    )
    expect(pastedChild).toBeDefined()
    expect(pastedChild?.id).not.toBe('a1')
    expect(pastedChild?.x).toBe(10)
  })

  /** 验证跨屏粘贴时更新所属大屏并重映射联动规则与规则标识。 */
  it('粘到另一张大屏时节点认新大屏，规则按新 id 重映射并重发规则 id', () => {
    const source = [node('a', null), node('b', null)]
    const draft = buildClipboardPayload(source, ['a', 'b'], NEVER_REGION, [
      showRule('r-1', 'a', ['b']),
    ])
    if (draft === null) return
    const result = pasteNodes({
      nodes: [],
      payload: draft.payload,
      dashboardId: 'd-2',
      targetParentId: null,
      offset: 16,
      zIndexStart: 0,
    })
    expect(result.nodes.every((item) => item.dashboardId === 'd-2')).toBe(true)
    expect(result.rules).toHaveLength(1)
    const rule = result.rules[0]
    expect(rule?.id).not.toBe('r-1')
    expect(rule?.source.nodeId).toBe(result.pastedIds[0])
    expect(rule?.action).toEqual({
      type: 'show',
      targets: [result.pastedIds[1]],
    })
  })

  /** 验证粘贴时为绑定重新分配标识并挂载到新节点。 */
  it('绑定也重发 id 并挂到新节点上', () => {
    const source: DashboardNodePayload[] = [
      {
        ...node('a', null),
        bindings: [
          {
            id: 'b-1',
            nodeId: 'a',
            fieldKey: 'value',
            sourceKind: 'static',
            nodeKey: null,
            staticValueJson: 42,
            computeJson: null,
            detailJson: null,
            transformJson: null,
            createdAt: '2026-08-14T00:00:00Z',
            updatedAt: '2026-08-14T00:00:00Z',
          },
        ],
      },
    ]
    const draft = buildClipboardPayload(source, ['a'], NEVER_REGION, [])
    expect(draft).not.toBeNull()
    if (draft === null) return
    const result = pasteNodes({
      nodes: source,
      payload: draft.payload,
      dashboardId: 'd-1',
      targetParentId: null,
      offset: 16,
      zIndexStart: 1,
    })
    const pasted = result.nodes.find((item) => item.id === result.pastedIds[0])
    expect(pasted?.bindings).toHaveLength(1)
    expect(pasted?.bindings[0]?.id).not.toBe('b-1')
    expect(pasted?.bindings[0]?.nodeId).toBe(pasted?.id)
    expect(pasted?.bindings[0]?.staticValueJson).toBe(42)
  })
})
