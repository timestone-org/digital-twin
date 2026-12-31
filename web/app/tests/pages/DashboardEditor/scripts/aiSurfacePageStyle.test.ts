/**
 * @fileoverview 验证助手读写整屏卡片外观缺省工具对节点覆盖报告、非法键拒收与不可撤销提示的处理。
 */
import { computed, defineComponent, h, ref, type Ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type {
  AssistantToolCall,
  CardChrome,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'

import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/aiSurface'
import type { AiSurface } from '@/features/ai/surfaces'

// 展示板测试模块清单
const MANIFEST: ModuleManifest = {
  type: 'panel-demo',
  displayName: '展示板',
  category: '数据',
  defaultSize: { width: 200, height: 100 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造带指定配置的测试节点。
 * @param id 节点标识
 * @param config 节点配置对象
 */
function node(
  id: string,
  config: Record<string, unknown>,
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: MANIFEST.type,
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: config,
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 构造助手工具调用载荷。
 * @param name 工具名称
 * @param args 工具参数对象
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/** 整屏外观助手工具测试环境。 */
interface Harness {
  surface: AiSurface
  card: Ref<Record<string, unknown>>
  written: CardChrome[]
}

/**
 * 挂载宿主组件并初始化整屏外观工具测试环境。
 * @param page 初始整屏卡片外观配置
 */
function setup(page: Record<string, unknown> = {}): Harness {
  let surface!: AiSurface
  const card = ref<Record<string, unknown>>(page)
  const written: CardChrome[] = []
  /** 返回测试用展示板模块清单。 */
  const getManifest = (): ModuleManifest => MANIFEST
  const host = defineComponent({
    /** 初始化宿主组件并创建整屏外观助手能力面。 */
    setup() {
      const editor = useDashboardEditor(getManifest)
      editor.reset([
        node('own', { __cardStyle: { radius: 2 } }),
        node('plain', {}),
      ])
      surface = createEditorSurface({
        editor,
        actions: createEditorActions({
          editor,
          dashboardId: () => 'd1',
          getManifest,
          design: () => ({ width: 1920, height: 1080 }),
        }),
        arrange: createArrangeActions({
          editor,
          getManifest,
          design: () => ({ width: 1920, height: 1080 }),
          steps: () => ({ x: 8, y: 8 }),
          dashboardId: () => 'd1',
          chrome: {
            rules: computed(() => []),
            setInteractions: vi.fn(),
            setSnap: vi.fn(),
            setGrid: vi.fn(),
          },
          notify: vi.fn(),
        }),
        chrome: {
          card: computed(() => card.value),
          rules: computed(() => []),
          setCard: (next) => {
            written.push(next)
            card.value = { ...next }
          },
          setInteractions: vi.fn(),
        },
        stageEl: () => null,
        readSample: () => undefined,
        save: () => Promise.resolve({ isSaved: true, message: null }),
        savedVersion: () => 1,
        getManifest,
      })
      return () => h('div')
    },
  })
  mount(host)
  return { surface, card, written }
}

/**
 * 执行指定的助手工具并返回结果对象。
 * @param surface 助手能力面实例
 * @param name 工具名称
 * @param args 工具参数对象
 */
async function run(
  surface: AiSurface,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const got = await surface.run(call(name, args))
  return got as Record<string, unknown>
}

/** 验证读取整屏卡片外观缺省工具。 */
describe('读整屏外观', () => {
  /** 验证读取结果报告覆盖对应外观键的节点列表。 */
  it('报出自己盖了这批键的那些节点', async () => {
    const { surface } = setup({ radius: 12, bg: '#000' })
    const got = await run(surface, 'dashboard.read_page_style', {})
    expect(got.page_card_style).toEqual({ radius: 12, bg: '#000' })
    expect(got.overridden_by).toEqual([
      { node_id: 'own', label: '展示板', keys: ['radius'] },
    ])
  })

  /** 验证读取结果单独列出未知配置键。 */
  it('词汇表外的键单拎出来报，不混进正常键里', async () => {
    const { surface } = setup({ radius: 12, madeUp: 1 })
    const got = await run(surface, 'dashboard.read_page_style', {})
    expect(got.stray_keys).toEqual(['madeUp'])
  })
})

/** 验证写入整屏卡片外观缺省工具。 */
describe('写整屏外观', () => {
  /** 验证整包写入整屏外观并报告受节点覆写影响的节点。 */
  it('整袋写下去，并报出哪几块不会跟着变', async () => {
    const { surface, written } = setup({ radius: 12 })
    const got = await run(surface, 'dashboard.set_page_style', {
      chrome: { radius: 20, borderStyle: 'none' },
    })
    expect(written).toEqual([{ radius: 20, borderStyle: 'none' }])
    expect(got.chrome_keys).toBe(2)
    expect(got.overridden_by).toEqual([
      { node_id: 'own', label: '展示板', keys: ['radius'] },
    ])
  })

  /** 验证传入空对象可清空整屏外观并回落平台默认。 */
  it('空袋子就是整屏回落平台默认，不是「什么都没做」', async () => {
    const { surface, written } = setup({ radius: 12 })
    await run(surface, 'dashboard.set_page_style', { chrome: {} })
    expect(written).toEqual([{}])
  })

  /** 验证包含未知外观键时拒绝写入并抛出错误。 */
  it('凭印象写的键当场拒收，一个字都不落库', async () => {
    const { surface, written } = setup()
    await expect(
      run(surface, 'dashboard.set_page_style', {
        chrome: { radius: 8, roundness: 8 },
      }),
    ).rejects.toThrow('roundness')
    expect(written).toEqual([])
  })

  /** 验证写入回执提示当前操作不可撤销。 */
  it('回执明说这一步撤不回来', async () => {
    const { surface } = setup()
    const got = await run(surface, 'dashboard.set_page_style', {
      chrome: { radius: 8 },
    })
    expect(String(got.note)).toContain('Ctrl+Z')
  })
})
