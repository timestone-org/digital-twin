/**
 * @fileoverview 2D 孪生编辑器回归测试，覆盖预置样式冲突保护、Esc 键取消优先级、虚线输入空格保留、配置补丁契约与选区快照截断。
 */
import type { AssistantToolCall } from '@dt/contracts'
import {
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_EDGE_PRESETS,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import { DtInput } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import EdgeStyleInspector from '@/pages/Twin2dEditor/components/inspector/EdgeStyleInspector.vue'
import { createTwin2dSurface } from '@/pages/Twin2dEditor/scripts/aiSurface'
import {
  pasteTwin2dEntities,
  twin2dEntityClip,
  twin2dPasteNotice,
} from '@/pages/Twin2dEditor/scripts/clipboard'
import { createTwin2dCommands } from '@/pages/Twin2dEditor/scripts/editorCommands'
import { createTwin2dSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import {
  exportTwin2dStylePackage,
  importTwin2dStyles,
} from '@/pages/Twin2dEditor/scripts/stylePackage'
import { createTwin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证预置样式 ID 在导入与粘贴流程中的冲突保护策略。 */
describe('BUG-285: 预置样式 ID 冲突在导入与粘贴中均受保护', () => {
  const builtinNode = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get('circuit-resistor')
  const builtinEdge = TWIN_2D_EDGE_PRESETS.find((s) => s.id === 'steam')

  /** 验证样式包导入时重命名与跳过策略保留内置样式且覆盖策略显式更新样式。 */
  it('importTwin2dStyles 默认 rename/skip 不覆盖内置样式，overwrite 显式覆盖', () => {
    if (builtinNode === undefined || builtinEdge === undefined) {
      throw new Error('缺少内置样式夹具')
    }
    const overriddenNode = { ...builtinNode, name: '魔改电阻' }
    const overriddenEdge = { ...builtinEdge, name: '魔改蒸汽' }
    const pkg = exportTwin2dStylePackage([overriddenNode], [overriddenEdge])
    const target = normalizeTwin2dConfig({
      nodes: [
        { id: 'n1', styleId: 'circuit-resistor', x: 0, y: 0 },
        { id: 'n2', styleId: 'circuit-resistor', x: 100, y: 0 },
      ],
      edges: [
        {
          id: 'e1',
          styleId: 'steam',
          from: { nodeId: 'n1' },
          to: { nodeId: 'n2' },
        },
      ],
    })

    let seq = 0
    const renamed = importTwin2dStyles(target, pkg, 'rename', (prefix) => {
      seq += 1
      return `${prefix}-${seq}`
    })
    expect(renamed.styles.renamed).toEqual([
      { from: 'circuit-resistor', to: 'circuit-resistor-1' },
    ])
    expect(renamed.edgeStyles.renamed).toEqual([
      { from: 'steam', to: 'steam-2' },
    ])
    expect(renamed.config.styles.some((s) => s.id === 'circuit-resistor')).toBe(
      false,
    )

    const skipped = importTwin2dStyles(target, pkg, 'skip')
    expect(skipped.styles.skipped).toEqual(['circuit-resistor'])
    expect(skipped.edgeStyles.skipped).toEqual(['steam'])
    expect(skipped.config).toBe(target)

    const overwritten = importTwin2dStyles(target, pkg, 'overwrite')
    expect(overwritten.styles.overwritten).toEqual(['circuit-resistor'])
    expect(overwritten.edgeStyles.overwritten).toEqual(['steam'])
    expect(overwritten.config.styles[0]?.name).toBe('魔改电阻')
  })

  /** 验证粘贴含改写内置样式的实体时沿用目标图内置样式并返回提示。 */
  it('carryStyles 粘贴改写过的内置样式时沿用目标图内置样式并给出差异提示', () => {
    if (builtinNode === undefined) throw new Error('缺少内置样式夹具')
    const source = normalizeTwin2dConfig({
      styles: [{ ...builtinNode, name: '源图魔改电阻' }],
      nodes: [{ id: 'n1', styleId: 'circuit-resistor', x: 10, y: 10 }],
    })
    const clip = twin2dEntityClip(source, 'nodes', ['n1'])
    if (clip === null) throw new Error('未能生成剪贴板载荷')

    const target = normalizeTwin2dConfig({
      nodes: [
        { id: 'n1', styleId: 'circuit-resistor', x: 0, y: 0 },
        { id: 'n2', styleId: 'circuit-resistor', x: 100, y: 0 },
      ],
      edges: [
        {
          id: 'e1',
          styleId: 'steam',
          from: { nodeId: 'n1' },
          to: { nodeId: 'n2' },
        },
      ],
    })
    const pasted = pasteTwin2dEntities({
      config: target,
      clip,
      offset: { x: 20, y: 20 },
    })
    expect(pasted.config.styles).toEqual([])
    expect(pasted.styles.adopted).toEqual(['circuit-resistor'])
    expect(twin2dPasteNotice(pasted, clip, target)).toContain(
      'circuit-resistor',
    )

    if (builtinEdge === undefined) throw new Error('缺少内置连线样式夹具')
    const edgeSource = normalizeTwin2dConfig({
      edgeStyles: [{ ...builtinEdge, name: '源图魔改蒸汽' }],
      nodes: [
        { id: 'n1', styleId: 'circuit-resistor', x: 0, y: 0 },
        { id: 'n2', styleId: 'circuit-resistor', x: 100, y: 0 },
      ],
      edges: [
        {
          id: 'e1',
          styleId: 'steam',
          from: { nodeId: 'n1' },
          to: { nodeId: 'n2' },
        },
      ],
    })
    const edgeClip = twin2dEntityClip(edgeSource, 'edges', ['e1'])
    if (edgeClip === null) throw new Error('未能生成连线剪贴板载荷')
    const pastedEdge = pasteTwin2dEntities({
      config: target,
      clip: edgeClip,
      offset: { x: 10, y: 10 },
    })
    expect(pastedEdge.edgeStyles.adopted).toEqual(['steam'])
    expect(twin2dPasteNotice(pastedEdge, edgeClip, target)).toContain('steam')
  })
})

/** 验证 Esc 键在覆盖层打开、手势进行中与常规选中态下的优先级。 */
describe('BUG-286: Esc 优先取消手势且覆盖层开启时不清空画布选中', () => {
  /** 验证覆盖层打开时忽略 Esc 且有活动手势时优先取消手势而非清空选中。 */
  it('覆盖层打开时忽略 Esc，有活动手势时先取消手势而不清选中', () => {
    const config = normalizeTwin2dConfig({
      nodes: [{ id: 'n1', styleId: 'water-tank', x: 10, y: 10 }],
    })
    const selection = createTwin2dSelection()
    selection.select('nodes', 'n1')

    let overlay = true
    let activeGesture = true
    const cmds = createTwin2dCommands({
      config: () => config,
      selection,
      commit: () => undefined,
      undo: () => undefined,
      redo: () => undefined,
      save: () => undefined,
      selectedPrim: () => '',
      pickPrim: () => undefined,
      isOverlayOpen: () => overlay,
      cancelGesture: () => {
        if (!activeGesture) return false
        activeGesture = false
        return true
      },
    })

    cmds.handlers.escape()
    expect(selection.pick.value?.ids).toEqual(['n1'])
    expect(activeGesture).toBe(true)

    overlay = false
    cmds.handlers.escape()
    expect(activeGesture).toBe(false)
    expect(selection.pick.value?.ids).toEqual(['n1'])

    cmds.handlers.escape()
    expect(selection.pick.value).toBeNull()
  })
})

/** 验证连线样式检查器虚线输入在获焦期间保留末尾空格。 */
describe('BUG-292: EdgeStyleInspector 虚线框获焦期间保留末尾空格', () => {
  /** 验证获焦编辑虚线序列时保留分隔空格并在失焦后规范化显示。 */
  it('把 "6 6" 删成 "6 " 后继续输入 "8" 不会粘成 [68]', async () => {
    const preset = TWIN_2D_EDGE_PRESETS[0]
    if (preset === undefined) throw new Error('缺少连线样式')
    let cfg = normalizeTwin2dConfig({
      edgeStyles: [
        { ...preset, id: 'custom-e', flow: { enabled: true, dash: [6, 6] } },
      ],
    })
    /** 读取测试配置中的首个自定义连线样式。 */
    const getStyle = () => {
      const found = cfg.edgeStyles[0]
      if (found === undefined) throw new Error('缺少样式')
      return found
    }

    const wrapper = mount(EdgeStyleInspector, {
      props: {
        config: cfg,
        edgeStyle: getStyle(),
        onMerge: (next) => {
          cfg = next
          void wrapper.setProps({ config: cfg, edgeStyle: getStyle() })
        },
      },
    })
    await flushPromises()

    const dashInput = wrapper
      .find('[data-test="edge-style-flow"]')
      .findComponent(DtInput)
    expect(dashInput.exists()).toBe(true)

    const nativeInput = wrapper.find('[data-test="edge-style-flow-dash"]')
    expect(nativeInput.exists()).toBe(true)
    await nativeInput.trigger('focusin')
    dashInput.vm.$emit('update:modelValue', '6 ')
    await flushPromises()
    expect(dashInput.props('modelValue')).toBe('6 ')

    dashInput.vm.$emit('update:modelValue', '6 8 ')
    await flushPromises()
    expect(getStyle().flow.dash).toEqual([6, 8])
    expect(dashInput.props('modelValue')).toBe('6 8 ')

    await nativeInput.trigger('focusout')
    await flushPromises()
    expect(dashInput.props('modelValue')).toBe('6 8')
    wrapper.unmount()
  })
})

/** 验证配置补丁工具的参数校验契约与大选区快照体积截断。 */
describe('BUG-303 & BUG-313: twin2d.patch_config 宽松契约与 snapshot 全选上限', () => {
  /** 验证各类补丁结构、非法输入拒绝及大选区快照截断行为。 */
  it('支持 tags/patch/font/nullable/union/数组乱序键与精简 slots，并截断超大选区快照', async () => {
    const config = normalizeTwin2dConfig({
      styles: [
        {
          id: 'custom-node',
          name: '测试节点',
          size: { w: 80, h: 40 },
          prims: [{ id: 'body', kind: 'txt', src: { kind: 'label' } }],
          slots: [],
        },
      ],
      edgeStyles: [
        {
          id: 'custom-edge',
          name: '测试连线',
          startMarker: { kind: 'none' },
          label: {
            text: 'L',
            font: { weight: 700 },
            box: { fill: '#111', radius: 4, pad: [4, 8, 4, 8] },
          },
        },
      ],
      nodes: Array.from({ length: 400 }, (_, i) => ({
        id: `node-${String(i).padStart(4, '0')}`,
        styleId: 'custom-node',
        label: `设备_${i}_${'长标签'.repeat(40)}`,
        x: i * 10,
        y: 10,
      })),
      edges: [
        {
          id: 'e1',
          styleId: 'custom-edge',
          from: { nodeId: 'node-0000', t: 0.5 },
          to: { nodeId: 'node-0001', t: 0.25 },
        },
      ],
      marks: [{ id: 'm1', kind: 'text', text: '标注', x: 10, y: 10 }],
    })
    const doc = createTwin2dDoc({ config, bindings: [] })
    const selection = createTwin2dSelection()
    selection.selectMany(
      'nodes',
      config.nodes.map((n) => n.id),
      false,
    )
    const surface = createTwin2dSurface({
      config: () => doc.config.value,
      bindings: () => doc.bindings.value,
      patchConfig: doc.commit,
      write: () => undefined,
      writeMany: () => undefined,
      drop: () => undefined,
      nodeId: () => 'host',
      nodeLabel: () => '2D',
      moduleType: () => 'twin-2d-view',
      selection,
      read: () => undefined,
      save: () => Promise.resolve({ isSaved: true, message: null }),
      savedVersion: () => 1,
    })

    const snap = surface.snapshot()
    expect(JSON.stringify(snap).length).toBeLessThan(20_000)
    expect(snap).toMatchObject({
      selected_count: 400,
      selected_truncated: true,
    })

    /**
     * 调用配置补丁工具并传入指定参数。
     * @param args 工具调用参数对象
     */
    const run = (args: Record<string, unknown>) =>
      surface.run({
        call_id: 'c1',
        name: 'twin2d.patch_config',
        arguments: args,
      } satisfies AssistantToolCall)

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: {
          tags: { subtype: 'pump' },
          patch: { body: { hidden: true, opacity: 0.5 } },
        },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'marks',
        id: 'm1',
        patch: { font: { size: 16, color: '#ffffff' } },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'edges',
        id: 'e1',
        patch: {
          from: { t: null },
          to: { t: null },
          waypoints: [{ y: 20, x: 10 }],
        },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'edgeStyles',
        id: 'custom-edge',
        patch: {
          startMarker: { kind: 'arrow', size: 12 },
          label: {
            font: { weight: 'bold', color: '#eee' },
            box: { radius: 'pill' },
          },
        },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'edgeStyles',
        id: 'custom-edge',
        patch: { label: { box: null } },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'styles',
        id: 'custom-node',
        patch: { slots: [{ key: 'temp', label: '温度' }] },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: {
          tags: { subtype: null },
          patch: { body: { opacity: 0.8 } },
        },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'marks',
        id: 'm1',
        patch: { font: { color: null } },
      }),
    ).resolves.toMatchObject({ ok: true, changed: true })

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: { tags: 'bad' },
      }),
    ).rejects.toThrow('值类型不符')

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: { tags: { constructor: 'bad' } },
      }),
    ).rejects.toThrow('不是可配置字段')

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: { patch: { body: { constructor: 1 } } },
      }),
    ).rejects.toThrow('不是可配置字段')

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: { patch: { body: { opacity: Number.POSITIVE_INFINITY } } },
      }),
    ).rejects.toThrow('必须是有限数字')

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: { x: Number.POSITIVE_INFINITY },
      }),
    ).rejects.toThrow('必须是有限数字')

    await expect(
      run({
        section: 'nodes',
        id: 'node-0000',
        patch: { x: 'bad' },
      }),
    ).rejects.toThrow('值类型不符')

    await expect(
      run({
        section: 'marks',
        id: 'm1',
        patch: { font: 'bad' },
      }),
    ).rejects.toThrow('值类型不符')

    await expect(
      run({
        section: 'marks',
        id: 'm1',
        patch: { font: { bogus: 1 } },
      }),
    ).rejects.toThrow('不是可配置字段')

    await expect(
      run({
        section: 'marks',
        id: 'm1',
        patch: { font: { size: Number.NaN } },
      }),
    ).rejects.toThrow('必须是有限数字')

    await expect(
      run({
        section: 'marks',
        id: 'm1',
        patch: { font: { size: 'large' } },
      }),
    ).rejects.toThrow('值类型不符')
  })
})
