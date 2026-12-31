/** @fileoverview StyleLibraryDrawer 组件的样式库列表、增删改复制、导入导出与工作台入口契约测试。 */
import { TWIN_2D_BUILTIN_NODE_STYLES, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { DtFilePicker, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

const downloads: { text: string; name: string }[] = []
vi.mock('@/utils/downloadJson', () => ({
  downloadText: (text: string, name: string) => {
    downloads.push({ text, name })
  },
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const confirmAsk = vi.fn<() => Promise<boolean>>()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmAsk }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
    }),
  }
})

import StyleLibraryDrawer from '@/pages/Twin2dEditor/components/StyleLibraryDrawer.vue'
import {
  importTwin2dStyles,
  readTwin2dStylePackage,
} from '@/pages/Twin2dEditor/scripts/stylePackage'

/** 预置样式缺失时抛出错误。 */
function throwMissing(): never {
  throw new Error('预置库是空的')
}

// 预置库首个节点样式
const BUILTIN: Twin2dNodeStyle =
  TWIN_2D_BUILTIN_NODE_STYLES[0] ?? throwMissing()

// 含覆盖内置样式、自建样式与连线样式的测试配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  styles: [
    {
      id: BUILTIN.id,
      name: '我改过的',
      accent: 'tomato',
      category: 'mine-cat',
      defaultStatus: 'warning',
      size: { w: 123, h: 45 },
      ports: [{ id: 'p1', name: 'A', side: 'left', showName: true }],
      slots: [{ key: 'flow', label: '流量', unit: 't/h', primary: true }],
      prims: [{ id: 'b1', kind: 'box', border: { width: 2 } }],
      variants: [{ id: 'v1', when: { kind: 'status', in: ['alarm'] } }],
    },
    { id: 'mine', name: '自建', accent: 'teal', category: 'own' },
  ],
  edgeStyles: [
    {
      id: 'wire',
      name: '我的线',
      accent: 'teal',
      route: 'bezier',
      cornerRadius: 7,
      strokes: [{ id: 's1', width: 3, color: 'teal' }],
      startMarker: { kind: 'arrow', size: 9, filled: false },
      flow: { enabled: true, dash: [5, 5], durationMs: 900 },
      inactive: { opacity: 0.25, dashOff: true, color: 'gray' },
      label: { font: { size: 13, color: 'teal' } },
    },
  ],
  nodes: [{ id: 'n1', styleId: 'mine' }],
})

const BARE: Twin2dConfig = normalizeTwin2dConfig({}) // 无自建样式的空白测试配置

/**
 * 挂载样式库抽屉组件。
 * @param config 测试文档配置
 */
function mountDrawer(config: Twin2dConfig = CONFIG) {
  return mount(StyleLibraryDrawer, {
    props: { open: true, config },
    global: { stubs: { Teleport: true } },
  })
}

/** 样式库抽屉组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountDrawer>

/**
 * 获取抽屉最近一次抛出的文档配置变更。
 * @param wrapper 组件挂载包装器
 */
function lastChange(wrapper: Wrapper): Twin2dConfig {
  const events = wrapper.emitted('change')
  const last = events?.at(-1)?.[0]
  if (last === undefined) throw new Error('抽屉没抛出新配置')
  return last as Twin2dConfig
}

/**
 * 点击抽屉内指定测试标识的按钮。
 * @param wrapper 组件挂载包装器
 * @param test 目标按钮的 data-test 标识
 */
async function click(wrapper: Wrapper, test: string): Promise<void> {
  await wrapper.find(`[data-test="${test}"]`).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  downloads.length = 0
  toastError.mockReset()
  toastSuccess.mockReset()
  confirmAsk.mockReset()
  confirmAsk.mockResolvedValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证样式库列表合并、状态标签、搜索与焦点切换契约。 */
describe('库里列的是哪些', () => {
  /** 验证预置样式与文档样式合并列出。 */
  it('预置库与文档里的两张表并成一列', () => {
    const wrapper = mountDrawer()

    const rows = wrapper.findAll('[data-test="style-lib-rows"] > li')

    expect(rows.length).toBeGreaterThan(TWIN_2D_BUILTIN_NODE_STYLES.length)
  })

  /** 验证覆盖内置与自建样式显示对应标记。 */
  it('改过的内置样式标成覆盖内置，自建的标成自建', () => {
    const wrapper = mountDrawer()

    const covered = wrapper.find(
      `[data-test="style-lib-row-styles:${BUILTIN.id}"]`,
    )
    const own = wrapper.find('[data-test="style-lib-row-styles:mine"]')

    expect(covered.text()).toContain('覆盖内置')
    expect(own.text()).toContain('自建')
  })

  /** 验证自建样式行展示引用实体数量。 */
  it('自建样式写着有几个在用', () => {
    const wrapper = mountDrawer()

    expect(
      wrapper.find('[data-test="style-lib-row-styles:mine"]').text(),
    ).toContain('1 个在用')
  })

  /** 验证关键字同时过滤样式名称与标识。 */
  it('关键字过滤按名字与 id 一起找', async () => {
    const wrapper = mountDrawer()

    await wrapper.find('input[data-test="style-lib-search"]').setValue('mine')

    const rows = wrapper.findAll('[data-test="style-lib-rows"] > li')
    expect(rows).toHaveLength(1)
  })

  /** 验证无匹配样式时渲染空状态提示。 */
  it('一条都不匹配时给空态', async () => {
    const wrapper = mountDrawer()

    await wrapper
      .find('input[data-test="style-lib-search"]')
      .setValue('没有这个东西')

    expect(wrapper.find('[data-test="style-lib-empty"]').exists()).toBe(true)
  })

  /** 验证点击样式行请求切换对应焦点。 */
  it('点一行请求把右栏切过去', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-open-styles:mine')

    expect(wrapper.emitted('focus')?.[0]).toEqual(['styles', 'mine'])
  })
})

/** 验证新建与复制节点和连线样式的行为。 */
describe('新建与复制', () => {
  /** 验证新建节点样式后追加条目并转移焦点。 */
  it('新建节点样式追加一条，并把焦点转过去', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-add-node')

    const next = lastChange(wrapper)
    expect(next.styles).toHaveLength(CONFIG.styles.length + 1)
    expect(wrapper.emitted('focus')?.[0]?.[0]).toBe('styles')
  })

  /** 验证新建连线样式追加到连线样式表。 */
  it('新建连线样式追加在连线那张表上', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-add-edge')

    expect(lastChange(wrapper).edgeStyles).toHaveLength(
      CONFIG.edgeStyles.length + 1,
    )
  })

  /** 验证未覆盖的内置节点样式可直接复制为自定义样式。 */
  it('复制一份还没被覆盖过的内置样式也复制得出来', async () => {
    const clean = normalizeTwin2dConfig({})
    const wrapper = mountDrawer(clean)

    await click(wrapper, `style-lib-copy-styles:${BUILTIN.id}`)

    expect(lastChange(wrapper).styles).toHaveLength(1)
  })

  /** 验证复制连线样式写入连线样式表。 */
  it('复制一份连线样式走连线那一支', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-copy-edgeStyles:wire')

    expect(lastChange(wrapper).edgeStyles).toHaveLength(
      CONFIG.edgeStyles.length + 1,
    )
  })
})

/** 验证恢复内置样式移除文档覆盖条目的契约。 */
describe('恢复内置是删覆盖', () => {
  /** 验证恢复节点内置样式后文档中不再保留覆盖项。 */
  it('恢复之后文档里没有那个 id 了', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, `style-lib-restore-styles:${BUILTIN.id}`)

    const ids = lastChange(wrapper).styles.map((style) => style.id)
    expect(ids).not.toContain(BUILTIN.id)
    expect(ids).toContain('mine')
  })

  /** 验证连线样式遵循相同的恢复与删除口径。 */
  it('连线样式那一侧同一条口径', async () => {
    const preset = normalizeTwin2dConfig({ edgeStyles: [{ id: 'wire' }] })
    const wrapper = mountDrawer(preset)
    const restore = wrapper.find(
      '[data-test="style-lib-restore-edgeStyles:wire"]',
    )

    if (restore.exists()) {
      await restore.trigger('click')
      await flushPromises()
      expect(lastChange(wrapper).edgeStyles).toHaveLength(0)
    } else {
      expect(
        wrapper.find('[data-test="style-lib-remove-edgeStyles:wire"]').exists(),
      ).toBe(true)
    }
  })

  /** 验证未覆盖的内置样式不展示恢复与删除按钮。 */
  it('内置那一档既不给恢复也不给删除', () => {
    const clean = normalizeTwin2dConfig({})
    const wrapper = mountDrawer(clean)

    expect(
      wrapper
        .find(`[data-test="style-lib-restore-styles:${BUILTIN.id}"]`)
        .exists(),
    ).toBe(false)
    expect(
      wrapper
        .find(`[data-test="style-lib-remove-styles:${BUILTIN.id}"]`)
        .exists(),
    ).toBe(false)
  })
  /** 验证取消恢复内置确认后保留自定义覆盖。 */
  it('取消恢复内置确认后不修改文档', async () => {
    confirmAsk.mockResolvedValueOnce(false)
    const wrapper = mountDrawer()

    await click(wrapper, `style-lib-restore-styles:${BUILTIN.id}`)

    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('change')).toBeUndefined()
  })
})

/** 验证删除自建样式时的引用保留、二次确认与提示行为。 */
describe('删除', () => {
  /** 验证删除自建样式不会连带删除引用节点。 */
  it('删掉自建样式，引用它的节点不跟着删', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-remove-styles:mine')

    const next = lastChange(wrapper)
    expect(next.styles.map((style) => style.id)).not.toContain('mine')
    expect(next.nodes).toHaveLength(1)
  })

  /** 验证删除被引用样式时提示受影响的实体数量。 */
  it('还有实体在用时把悬空的数目说出来', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-remove-styles:mine')

    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('1 个'))
  })

  /** 验证删除在用样式取消确认时保留样式，删除未引用样式不弹确认。 */
  it('删除在用样式需先确认且取消不删，未引用样式直接删除', async () => {
    confirmAsk.mockResolvedValueOnce(false)
    const usedWrapper = mountDrawer()
    await click(usedWrapper, 'style-lib-remove-styles:mine')
    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(usedWrapper.emitted('change')).toBeUndefined()

    confirmAsk.mockClear()
    const unused = normalizeTwin2dConfig({
      styles: [{ id: 'idle', name: '闲置样式', accent: 'teal' }],
    })
    const idleWrapper = mountDrawer(unused)
    await click(idleWrapper, 'style-lib-remove-styles:idle')
    expect(confirmAsk).not.toHaveBeenCalled()
    expect(lastChange(idleWrapper).styles).toHaveLength(0)
  })
})

/** 验证样式包导出与重新导入后的字段一致性。 */
describe('导出与导入往返一致', () => {
  /** 验证导出的样式包重新导入后保持完全一致。 */
  it('导出的那串文本再导回来，样式逐字相同', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-export')

    const written = downloads[0]
    if (written === undefined) throw new Error('没有导出任何东西')
    const read = readTwin2dStylePackage(written.text)
    if (!read.ok) throw new Error(read.reason)
    const back = importTwin2dStyles(normalizeTwin2dConfig({}), read.pkg)

    expect(back.config.styles).toEqual(CONFIG.styles)
    expect(back.config.edgeStyles).toEqual(CONFIG.edgeStyles)
  })

  /** 验证导出文件使用预期的默认文件名。 */
  it('文件名跟着传进来的那个走', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-export')

    expect(downloads[0]?.name).toBe('twin2d-styles')
  })

  /** 验证无自定义样式时阻止导出并提示错误。 */
  it('一份自建样式都没有时不导出空包', async () => {
    const wrapper = mountDrawer(BARE)

    await click(wrapper, 'style-lib-export')

    expect(downloads).toHaveLength(0)
    expect(toastError).toHaveBeenCalled()
  })
})

/**
 * 构造包含指定文本内容的模拟文件对象。
 * @param text 文件文本内容
 */
function fileOf(text: string): File {
  return { text: () => Promise.resolve(text) } as unknown as File
}

/**
 * 通过文件选择事件导入指定样式包文本。
 * @param wrapper 组件挂载包装器
 * @param text 样式包文本内容
 */
async function importText(wrapper: Wrapper, text: string): Promise<void> {
  pickFiles(wrapper, [fileOf(text)])
  await flushPromises()
}

/**
 * 向文件选择器组件派发 select 事件。
 * @param wrapper 组件挂载包装器
 * @param files 选中的文件列表
 */
function pickFiles(wrapper: Wrapper, files: readonly File[]): void {
  wrapper.findComponent(DtFilePicker).vm.$emit('select', files)
}

/** 验证样式包导入时的冲突策略、异常处理与结果提示。 */
describe('导入', () => {
  /** 验证标识冲突默认采用改名并存策略。 */
  it('撞名默认改名并存，原来那份不动', async () => {
    const wrapper = mountDrawer()

    await importText(
      wrapper,
      JSON.stringify({ version: 1, styles: [{ id: 'mine', name: '外来的' }] }),
    )

    const next = lastChange(wrapper)
    expect(next.styles.find((style) => style.id === 'mine')?.name).toBe('自建')
    expect(next.styles).toHaveLength(CONFIG.styles.length + 1)
  })

  /** 验证选择覆盖策略时先确认再替换同标识样式，取消则保持原样式。 */
  it('选了覆盖那一档先经确认，取消不动文档，确认后把同 id 的换掉', async () => {
    const wrapper = mountDrawer()
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'overwrite')
    await nextTick()

    confirmAsk.mockResolvedValueOnce(false)
    await importText(
      wrapper,
      JSON.stringify({ version: 1, styles: [{ id: 'mine', name: '外来的' }] }),
    )
    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('change')).toBeUndefined()

    confirmAsk.mockResolvedValueOnce(true)
    await importText(
      wrapper,
      JSON.stringify({ version: 1, styles: [{ id: 'mine', name: '外来的' }] }),
    )

    const next = lastChange(wrapper)
    expect(next.styles.find((style) => style.id === 'mine')?.name).toBe(
      '外来的',
    )
    expect(next.styles).toHaveLength(CONFIG.styles.length)
  })

  /** 验证非法样式包报错且不修改文档。 */
  it('读不出来的包原样把话说出来，一步不改文档', async () => {
    const wrapper = mountDrawer()

    await importText(wrapper, '{ 这不是 JSON')

    expect(wrapper.emitted('change')).toBeUndefined()
    expect(toastError).toHaveBeenCalled()
  })

  /** 验证文件读取失败时弹出错误提示且不修改文档。 */
  it('文件读不出来时说一声，一步不改文档', async () => {
    const wrapper = mountDrawer()
    const broken = new File(['{}'], 'broken.json')
    broken.text = () => Promise.reject(new Error('NotReadableError'))

    pickFiles(wrapper, [broken])
    await flushPromises()

    expect(wrapper.emitted('change')).toBeUndefined()
    expect(toastError).toHaveBeenCalledWith('文件读取失败，请检查文件格式。')
  })

  /** 验证导出按钮独立于导入冲突策略控件放置。 */
  it('导出键不挂在导入撞名那一格里', () => {
    const wrapper = mountDrawer()

    expect(
      wrapper
        .find('[data-test="style-lib-mode"] [data-test="style-lib-export"]')
        .exists(),
    ).toBe(false)
    expect(wrapper.find('[data-test="style-lib-export"]').exists()).toBe(true)
  })

  /** 验证高于当前支持版本的样式包被拒绝导入。 */
  it('版本比本版新的一律拒绝', async () => {
    const wrapper = mountDrawer()

    await importText(wrapper, JSON.stringify({ version: 99, styles: [] }))

    expect(wrapper.emitted('change')).toBeUndefined()
    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining('样式包版本为 99'),
    )
  })

  /** 验证导入成功后提示变更明细。 */
  it('导进来之后把这一笔账说清楚', async () => {
    const wrapper = mountDrawer()

    await importText(
      wrapper,
      JSON.stringify({ version: 1, styles: [{ id: 'fresh' }] }),
    )

    expect(toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining('节点样式 新增 1'),
    )
  })

  /** 验证未选择文件时不执行任何文档修改。 */
  it('一份文件都没选时一步不动', async () => {
    const wrapper = mountDrawer()

    pickFiles(wrapper, [])
    await nextTick()

    expect(wrapper.emitted('change')).toBeUndefined()
  })
})

/** 验证抽屉关闭按钮的事件抛出行为。 */
describe('关闭', () => {
  /** 验证点击关闭按钮请求收起抽屉。 */
  it('点关闭把开关抛回去', async () => {
    const wrapper = mountDrawer()

    const close = wrapper
      .findAll('button')
      .find((item) => item.text().includes('关闭'))
    await close?.trigger('click')

    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })
})

/**
 * 读取抽屉最近一次请求打开节点样式工作台的标识。
 * @param wrapper 组件挂载包装器
 */
function studioOpenedOn(wrapper: Wrapper): string {
  return (
    (wrapper.emitted('openStudio')?.at(-1)?.[0] as string | undefined) ?? ''
  )
}

/** 验证样式行缩略图预览与分类筛选标签功能。 */
describe('真实缩略图与分类筛选', () => {
  /** 验证节点样式行渲染真实缩略图预览。 */
  it('节点样式行渲染真实缩略图预览', () => {
    const wrapper = mountDrawer()

    const thumb = wrapper.find('[data-test="style-lib-thumb-mine"]')
    expect(thumb.exists()).toBe(true)
    expect(thumb.find('.t2-node').exists()).toBe(true)
  })

  /** 验证筛选标签可按节点、连线与自定义类别过滤列表。 */
  it('切换筛选标签可只看节点样式、连线样式或已自定义样式', async () => {
    const wrapper = mountDrawer()
    const filterButtons = wrapper
      .get('[data-test="style-lib-filter"]')
      .findAll('button')

    await filterButtons
      .find((btn) => btn.text().includes('连线样式'))
      ?.trigger('click')
    expect(
      wrapper.findAll('[data-test^="style-lib-row-styles:"]'),
    ).toHaveLength(0)
    expect(
      wrapper.find('[data-test="style-lib-row-edgeStyles:wire"]').exists(),
    ).toBe(true)

    await filterButtons
      .find((btn) => btn.text().includes('已自定义'))
      ?.trigger('click')
    const customRows = wrapper.findAll('[data-test="style-lib-rows"] > li')
    expect(customRows).toHaveLength(3)
  })
})

/** 验证从抽屉打开节点或连线样式工作台的路由契约。 */
describe('进入可视化节点样式工作台', () => {
  /** 验证初始状态下不请求打开节点样式工作台。 */
  it('一开始不请求打开工作台', () => {
    expect(studioOpenedOn(mountDrawer())).toBe('')
  })

  /** 验证新建节点样式后请求打开其工作台并关闭抽屉。 */
  it('新建节点样式之后直接请求打开新出炉那一份的工作台并收起抽屉', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-add-node')

    const added = lastChange(wrapper).styles.at(-1)?.id ?? ''
    expect(added).not.toBe('')
    expect(studioOpenedOn(wrapper)).toBe(added)
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  /** 验证新建连线样式不触发节点样式工作台打开。 */
  it('新建连线样式不进节点样式工作台——工作台画的是节点', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-add-edge')

    expect(studioOpenedOn(wrapper)).toBe('')
    expect(wrapper.emitted('focus')?.at(-1)?.[0]).toBe('edgeStyles')
  })

  /** 验证复制内置样式后请求打开副本工作台。 */
  it('复制一份内置样式之后直接请求打开副本工作台', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, `style-lib-copy-styles:${BUILTIN.id}`)

    expect(studioOpenedOn(wrapper)).toBe(lastChange(wrapper).styles.at(-1)?.id)
  })

  /** 验证节点样式编辑按钮同时打开工作台、切换焦点并关闭抽屉。 */
  it('每一行节点样式的编辑键打开工作台、切样式焦点并收起抽屉', async () => {
    const wrapper = mountDrawer()

    await click(wrapper, 'style-lib-edit-styles:mine')

    expect(studioOpenedOn(wrapper)).toBe('mine')
    expect(wrapper.emitted('focus')?.at(-1)).toEqual(['styles', 'mine'])
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  /** 验证连线样式行渲染连线缩略图并提供连线工作台入口。 */
  it('连线那一行没有节点样式编辑键，提供独立的连线缩略图与连线工作台入口', async () => {
    const wrapper = mountDrawer()

    expect(
      wrapper.find('[data-test="style-lib-edit-edgeStyles:wire"]').exists(),
    ).toBe(false)
    expect(
      wrapper.find('[data-test="style-lib-edge-thumb-wire"]').exists(),
    ).toBe(true)

    await click(wrapper, 'style-lib-edit-edge-wire')
    expect(wrapper.emitted('openEdgeStudio')?.at(-1)).toEqual(['wire'])
    expect(wrapper.emitted('focus')?.at(-1)).toEqual(['edgeStyles', 'wire'])
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })
})
