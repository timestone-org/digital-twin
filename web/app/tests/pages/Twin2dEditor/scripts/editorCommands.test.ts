/** @fileoverview 2D 孪生编辑器命令处理器与文档/选中态联动契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dPrim } from '@dt/twin2d'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { createTwin2dCommands } from '@/pages/Twin2dEditor/scripts/editorCommands'
import { createTwin2dSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { createTwin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import type { Twin2dEditorSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'

// 含测试样式、节点、连线与标注的基准配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 10 },
  styles: [
    {
      id: 'st',
      prims: [
        { id: 'p1', kind: 'box', children: [{ id: 'p2', kind: 'txt' }] },
        { id: 'p3', kind: 'vec' },
      ],
    },
  ],
  nodes: [
    { id: 'n1', styleId: 'st', x: 100, y: 100 },
    { id: 'n2', styleId: 'st', x: 300, y: 100 },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } }],
  marks: [{ id: 'm1', kind: 'rect', x: 10, y: 20, w: 30, h: 40 }],
})

/** 一台装好的手势，加它写出去的那几份配置。 */
interface Rig {
  selection: Twin2dEditorSelection
  commands: ReturnType<typeof createTwin2dCommands>
  commits: Twin2dConfig[]
  save: ReturnType<typeof vi.fn>
  undo: ReturnType<typeof vi.fn>
  redo: ReturnType<typeof vi.fn>
  /** 图元树上选中的那一枚；页面上是同一只 ref。 */
  selectedPrim: ReturnType<typeof ref<string>>
  /** 最后一次写出去的配置；一次都没写就是初始那份。 */
  now: () => Twin2dConfig
  /** 粘贴之后那句交代。 */
  notify: ReturnType<typeof vi.fn<(text: string) => void>>
}

/**
 * 装一台；`commit` 之后的配置成为下一次动作的输入，与页面上那条链一致。
 * @param initial 起手的配置
 */
function rigOf(initial: Twin2dConfig = CONFIG): Rig {
  const commits: Twin2dConfig[] = []
  const selection = createTwin2dSelection()
  const save = vi.fn()
  const undo = vi.fn()
  const redo = vi.fn()
  const notify = vi.fn<(text: string) => void>()
  /** 返回最新提交的配置；尚未提交时返回初始配置。 */
  const now = (): Twin2dConfig => commits.at(-1) ?? initial
  const selectedPrim = ref('')
  const commands = createTwin2dCommands({
    config: now,
    selection,
    commit: (next) => commits.push(next),
    undo,
    redo,
    save,
    selectedPrim: () => selectedPrim.value,
    pickPrim: (primId) => {
      selectedPrim.value = primId
    },
    notify,
  })
  return {
    selection,
    commands,
    commits,
    save,
    undo,
    redo,
    selectedPrim,
    now,
    notify,
  }
}

/**
 * 返回当前配置中首个节点样式的图元树。
 * @param rig 测试装置实例
 */
function primsOf(rig: Rig): readonly Twin2dPrim[] {
  return rig.now().styles[0]?.prims ?? []
}

/**
 * 按文档序收集图元树中的全部 ID。
 * @param prims 图元列表
 */
function primIdsOf(prims: readonly Twin2dPrim[]): string[] {
  return prims.flatMap((prim) => [
    prim.id,
    ...(prim.kind === 'box' ? primIdsOf(prim.children) : []),
  ])
}

/**
 * 进入「正编着一份节点样式、树上选着一枚」那条轴。
 * @param rig 装好的这一台
 * @param primId 树上选中的那一枚
 */
function editingStyle(rig: Rig, primId: string): void {
  rig.selection.focusStyle('styles', 'st')
  rig.selectedPrim.value = primId
}

beforeEach(() => {
  localStorage.clear()
})

/** 验证保存、撤销与重做命令的直通转发行为。 */
describe('三个直通的落点', () => {
  /** 验证保存、撤销、重做直接调用注入的回调。 */
  it('保存、撤销、重做原样转给页面', () => {
    const rig = rigOf()

    rig.commands.handlers.save()
    rig.commands.handlers.undo()
    rig.commands.handlers.redo()

    expect(rig.save).toHaveBeenCalledTimes(1)
    expect(rig.undo).toHaveBeenCalledTimes(1)
    expect(rig.redo).toHaveBeenCalledTimes(1)
  })
})

/** 验证删除与全选命令对不同实体类别的作用。 */
describe('删除与全选', () => {
  /** 验证删除选中节点时级联移除关联连线。 */
  it('删掉选中的那一批节点，挂在上头的连线跟着走', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.remove()

    expect(rig.now().nodes.map((node) => node.id)).toEqual(['n2'])
    expect(rig.now().edges).toHaveLength(0)
  })

  /** 验证选中标注时仅删除标注。 */
  it('选中的是标注就删标注', () => {
    const rig = rigOf()
    rig.selection.select('marks', 'm1')

    rig.commands.handlers.remove()

    expect(rig.now().marks).toHaveLength(0)
  })

  /** 验证选中连线时仅删除连线而不影响节点。 */
  it('选中的是连线就只删那条线', () => {
    const rig = rigOf()
    rig.selection.select('edges', 'e1')

    rig.commands.handlers.remove()

    expect(rig.now().edges).toHaveLength(0)
    expect(rig.now().nodes).toHaveLength(2)
  })

  /** 验证空选中状态下全选默认选中全部节点。 */
  it('一个都没选时全选落到节点上', () => {
    const rig = rigOf()

    rig.commands.handlers.selectAll()

    expect(rig.selection.idsOf('nodes')).toEqual(['n1', 'n2'])
  })

  /** 验证已选中标注时全选作用于标注类别。 */
  it('已经停在标注那条轴上时全选选的是标注', () => {
    const rig = rigOf()
    rig.selection.select('marks', 'm1')

    rig.commands.handlers.selectAll()

    expect(rig.selection.idsOf('marks')).toEqual(['m1'])
  })
})

/** 验证方向键微调命令对各实体的平移与撤销合并行为。 */
describe('方向键微调', () => {
  /** 验证多选节点时整体平移。 */
  it('选中的节点整体平移', () => {
    const rig = rigOf()
    rig.selection.selectMany('nodes', ['n1', 'n2'], false)

    rig.commands.handlers.nudge({ x: 10, y: -10 }, false)

    expect(rig.now().nodes.map((node) => node.x)).toEqual([110, 310])
    expect(rig.now().nodes[0]?.y).toBe(90)
  })

  /** 验证微调标注时同步平移其坐标。 */
  it('标注那条轴两端一起挪', () => {
    const rig = rigOf()
    rig.selection.select('marks', 'm1')

    rig.commands.handlers.nudge({ x: 5, y: 5 }, false)

    expect(rig.now().marks[0]?.x).toBe(15)
    expect(rig.now().marks[0]?.y).toBe(25)
  })

  /** 验证连续自动重复微调会合并为单个撤销帧。 */
  it('按住不放的那一串并成一帧，松开再按另起一帧', () => {
    const doc = createTwin2dDoc({ config: CONFIG, bindings: [] })
    const selection = createTwin2dSelection()
    const commands = createTwin2dCommands({
      config: () => doc.config.value,
      selection,
      commit: doc.commit,
      commitMerged: doc.commitMerged,
      endMerge: doc.endMerge,
      undo: doc.undo,
      redo: doc.redo,
      save: () => undefined,
      selectedPrim: () => '',
      pickPrim: () => undefined,
    })
    selection.select('nodes', 'n1')

    commands.handlers.nudge({ x: 10, y: 0 }, false)
    commands.handlers.nudge({ x: 10, y: 0 }, false)
    for (let step = 0; step < 20; step += 1) {
      commands.handlers.nudge({ x: 10, y: 0 }, true)
    }
    expect(doc.config.value.nodes[0]?.x).toBe(320)

    doc.undo()
    expect(doc.config.value.nodes[0]?.x).toBe(110)
    doc.undo()
    expect(doc.config.value.nodes[0]?.x).toBe(100)
  })

  /** 验证选中连线时微调命令不会产生位移或新撤销帧。 */
  it('连线那条轴一步不动，也不白记一帧', () => {
    const rig = rigOf()
    rig.selection.select('edges', 'e1')

    rig.commands.handlers.nudge({ x: 10, y: 0 }, false)

    expect(rig.commits).toEqual([CONFIG])
  })
})

/** 验证画布实体复制、剪切与粘贴命令。 */
describe('复制、剪切与粘贴', () => {
  /** 验证再制节点后选中切换至新副本。 */
  it('再制一批节点，选中转到副本上', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.duplicate()

    expect(rig.now().nodes).toHaveLength(3)
    expect(rig.selection.idsOf('nodes')).not.toContain('n1')
  })

  /** 验证复制并粘贴会新增节点并选中副本。 */
  it('复制之后粘一份，节点数加一', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    expect(rig.now().nodes).toHaveLength(3)
    expect(rig.selection.idsOf('nodes')).toHaveLength(1)
  })

  /** 验证剪切先打包再删除且随后可完整粘贴回来。 */
  it('剪切先打包再删，粘回来还是那一个', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.cut()
    expect(rig.now().nodes).toHaveLength(1)

    rig.commands.handlers.paste()
    expect(rig.now().nodes).toHaveLength(2)
  })

  /** 验证剪贴板为空时粘贴不产生提交。 */
  it('剪贴板空着时粘贴一步不动', () => {
    const rig = rigOf()

    rig.commands.handlers.paste()

    expect(rig.commits).toHaveLength(0)
  })

  /** 验证未选中任何实体时复制不写入剪贴板。 */
  it('一条都没选中时复制不写剪贴板', () => {
    const rig = rigOf()

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    expect(rig.commits).toHaveLength(0)
  })

  /** 验证未选中任何实体时剪切不产生提交。 */
  it('一条都没选中时剪切一步不动', () => {
    const rig = rigOf()

    rig.commands.handlers.cut()

    expect(rig.commits).toHaveLength(0)
  })
})

/** 验证 Esc 命令清除画布选中状态。 */
describe('Esc', () => {
  /** 验证触发 Esc 后清空画布选中。 */
  it('Esc 清掉画布那条选中', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.escape()

    expect(rig.selection.pick.value).toBeNull()
  })
})

/** 验证粘贴后的样式冲突或丢失提示通知。 */
describe('粘贴之后的交代', () => {
  /** 验证沿用目标图同 ID 样式时会触发提示通知。 */
  it('沿用了本图同 id 的样式时说一声', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')
    rig.commands.handlers.copy()
    rig.commits.push({
      ...CONFIG,
      styles: CONFIG.styles.map((style) => ({ ...style, name: '本图那份' })),
    })

    rig.commands.handlers.paste()

    expect(rig.notify).toHaveBeenCalledWith(expect.stringContaining('st'))
  })

  /** 验证原样粘贴回同一配置时不触发提示通知。 */
  it('原样粘回同一张图时一声不吭', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')
    rig.commands.handlers.copy()

    rig.commands.handlers.paste()

    expect(rig.notify).not.toHaveBeenCalled()
  })
})

/** 验证配置未加载时所有命令均安全跳过。 */
describe('配置还没读出来', () => {
  /** 验证配置为 null 时各命令不产生提交或选中变化。 */
  it('每一支都一步不动', () => {
    const commits: Twin2dConfig[] = []
    const selection = createTwin2dSelection()
    const commands = createTwin2dCommands({
      config: () => null,
      selection,
      commit: (next) => commits.push(next),
      undo: vi.fn(),
      redo: vi.fn(),
      save: vi.fn(),
      selectedPrim: () => 'p1',
      pickPrim: vi.fn(),
    })

    commands.handlers.copy()
    commands.handlers.cut()
    commands.handlers.paste()
    commands.handlers.duplicate()
    commands.handlers.remove()
    commands.handlers.selectAll()
    commands.handlers.nudge({ x: 1, y: 1 }, false)

    expect(commits).toHaveLength(0)
    expect(selection.pick.value).toBeNull()
  })
})

/** 验证样式编辑模式下的图元复制、剪切与粘贴命令。 */
describe('图元这条轴', () => {
  /** 验证复制粘贴单个图元会新增且 ID 不冲突。 */
  it('复制一枚再粘一份，树上多一枚且 id 不撞', () => {
    const rig = rigOf()
    editingStyle(rig, 'p3')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    const ids = primIdsOf(primsOf(rig))
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
    expect(ids.slice(0, 3)).toEqual(['p1', 'p2', 'p3'])
  })

  /** 验证粘贴容器图元时子树内所有节点均重新发号。 */
  it('子树里每一枚都重新发号，一个原 id 都不留', () => {
    const rig = rigOf()
    editingStyle(rig, 'p1')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    const ids = primIdsOf(primsOf(rig))
    expect(ids).toHaveLength(5)
    expect(new Set(ids).size).toBe(5)
    expect(ids.slice(3)).not.toContain('p2')
  })

  /** 验证粘贴图元后选中切换至新副本。 */
  it('粘完把选中转到副本上，接着就能改它', () => {
    const rig = rigOf()
    editingStyle(rig, 'p3')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    const ids = primIdsOf(primsOf(rig))
    expect(rig.selectedPrim.value).toBe(ids.at(-1))
    expect(rig.selectedPrim.value).not.toBe('p3')
  })

  /** 验证剪切图元会将其移除并清空图元选中。 */
  it('剪切把那一枚从树上摘走，选中跟着清掉', () => {
    const rig = rigOf()
    editingStyle(rig, 'p3')

    rig.commands.handlers.cut()

    expect(primIdsOf(primsOf(rig))).toEqual(['p1', 'p2'])
    expect(rig.selectedPrim.value).toBe('')
  })

  /** 验证剪切后的图元可粘贴回树上。 */
  it('剪切之后粘得回来', () => {
    const rig = rigOf()
    editingStyle(rig, 'p3')
    rig.commands.handlers.cut()

    rig.commands.handlers.paste()

    expect(primIdsOf(primsOf(rig))).toHaveLength(3)
  })

  /** 验证退出样式编辑后图元载荷不会粘贴进画布。 */
  it('图元载荷粘不进画布：退出样式编辑之后按粘贴一步不动', () => {
    const rig = rigOf()
    editingStyle(rig, 'p3')
    rig.commands.handlers.copy()
    rig.selection.clearStyleFocus()
    const before = rig.commits.length

    rig.commands.handlers.paste()

    expect(rig.commits).toHaveLength(before)
  })

  /** 验证未进入样式编辑时复制粘贴作用于画布选中实体。 */
  it('没在编样式时复制的是画布上选中的那一批', () => {
    const rig = rigOf()
    rig.selectedPrim.value = 'p3'
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    expect(rig.now().nodes).toHaveLength(3)
    expect(primIdsOf(primsOf(rig))).toEqual(['p1', 'p2', 'p3'])
  })

  /** 验证样式编辑下未选图元时回退到操作画布选中实体。 */
  it('树上一枚都没选时复制的也是画布上那一批', () => {
    const rig = rigOf()
    editingStyle(rig, '')
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    expect(rig.now().nodes).toHaveLength(3)
  })

  /** 验证编辑连线样式时不走图元剪贴板分支。 */
  it('编的是连线样式时不算图元这条轴', () => {
    const rig = rigOf()
    rig.selection.focusStyle('edgeStyles', 'flow')
    rig.selectedPrim.value = 'p3'
    rig.selection.select('nodes', 'n1')

    rig.commands.handlers.copy()
    rig.commands.handlers.paste()

    expect(rig.now().nodes).toHaveLength(3)
  })

  /** 验证目标样式已不存在时图元复制与剪切不产生提交。 */
  it('编的那份样式已经不在了就一步不动', () => {
    const rig = rigOf()
    rig.selection.focusStyle('styles', 'ghost')
    rig.selectedPrim.value = 'p3'

    rig.commands.handlers.copy()
    rig.commands.handlers.cut()

    expect(rig.commits).toHaveLength(0)
  })

  /** 验证专用图元粘贴命令在剪贴板为画布实体时不回退粘贴节点。 */
  it('pastePrim 在剪贴板为实体载荷时不向主画布粘贴节点', () => {
    const rig = rigOf()
    rig.selection.select('nodes', 'n1')
    rig.commands.handlers.copy()

    const pasted = rig.commands.pastePrim('st')

    expect(pasted).toBe(false)
    expect(rig.commits).toHaveLength(0)
    expect(rig.now().nodes).toHaveLength(2)
    expect(rig.selection.idsOf('nodes')).toEqual(['n1'])
  })

  /** 验证专用图元复制命令在未选中图元时不以画布实体覆盖剪贴板。 */
  it('copyPrim 未选中图元时不覆盖已有图元剪贴板', () => {
    const rig = rigOf()
    rig.selectedPrim.value = 'p3'
    expect(rig.commands.copyPrim('st')).toBe(true)

    rig.selection.select('nodes', 'n1')
    rig.selectedPrim.value = ''
    expect(rig.commands.copyPrim('st')).toBe(false)

    expect(rig.commands.pastePrim('st')).toBe(true)
    expect(primIdsOf(primsOf(rig))).toHaveLength(4)
    expect(rig.now().nodes).toHaveLength(2)
  })

  /** 验证传入显式样式标识时图元复制粘贴不依赖 styleFocus 状态。 */
  it('显式指定样式标识时 copyPrim 与 pastePrim 不依赖 styleFocus', () => {
    const rig = rigOf()
    expect(rig.selection.styleFocus.value).toBeNull()
    rig.selectedPrim.value = 'p3'

    expect(rig.commands.copyPrim('st')).toBe(true)
    expect(rig.commands.pastePrim('st')).toBe(true)

    const ids = primIdsOf(primsOf(rig))
    expect(ids).toHaveLength(4)
    expect(rig.selectedPrim.value).toBe(ids.at(-1))
    expect(rig.commands.copyPrim('')).toBe(false)
  })
})
