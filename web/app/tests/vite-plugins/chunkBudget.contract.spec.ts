// @vitest-environment node
/** @fileoverview 生产构建拒绝超出预算的应用和 Worker 分块。 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, loadConfigFromFile } from 'vite'
import type { InlineConfig, PluginOption } from 'vite'
import { expect, it } from 'vitest'
import {
  chunkBudgetViolations,
  type BudgetChunk,
} from '../../vite-plugins/chunkBudget'

const CONFIG_PATH = fileURLToPath(
  new URL('../../vite.config.ts', import.meta.url),
)
const OVERSIZE_SOURCE = `globalThis.console.log('${'x'.repeat(801_000)}')`

function budgetPlugins(plugins: PluginOption[] = []): PluginOption[] {
  const matches = plugins.filter(
    (plugin) => plugin && 'name' in plugin && plugin.name === 'dt-chunk-budget',
  )
  expect(matches).toHaveLength(1)
  return matches
}

async function budgetBuildOptions(
  isWorker: boolean,
): Promise<Pick<InlineConfig, 'plugins' | 'worker'>> {
  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    CONFIG_PATH,
  )
  if (!loaded) throw new Error('生产 Vite 配置无法加载')
  const { plugins, worker } = loaded.config
  if (!isWorker) return { plugins: budgetPlugins(plugins) }
  if (worker?.format !== 'es') throw new Error('生产 Worker 未使用 ES 模块格式')
  return {
    worker: {
      format: worker.format,
      plugins: () => budgetPlugins(worker.plugins?.()),
    },
  }
}

it.each([
  { scope: '应用', isWorker: false },
  { scope: 'Worker', isWorker: true },
])('$scope 中的普通分块超出 800 kB 时构建失败', async ({ isWorker }) => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'chunk-budget-')),
  )
  try {
    await fs.writeFile(
      path.join(root, 'index.html'),
      '<script type="module" src="/main.js"></script>',
    )
    await fs.writeFile(
      path.join(root, 'main.js'),
      isWorker
        ? "new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })"
        : OVERSIZE_SOURCE,
    )
    if (isWorker) {
      await fs.writeFile(path.join(root, 'worker.js'), OVERSIZE_SOURCE)
    }
    // 只运行当前构建层的预算插件，避免生产配置在夹具里另行编译 Mermaid。
    const options = await budgetBuildOptions(isWorker)
    const chunk = isWorker ? 'worker' : 'index'
    await expect(
      build({
        ...options,
        configFile: false,
        root,
        logLevel: 'silent',
        build: { write: false },
      }).then(() => undefined),
    ).rejects.toThrow(
      new RegExp(
        `分块超出体积预算\\s+assets/${chunk}-[^/\\s]+\\.js \\d+ B > 800000 B`,
      ),
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

function fixtureChunk(overrides: Partial<BudgetChunk> = {}): BudgetChunk {
  return {
    code: '',
    facadeModuleId: null,
    fileName: 'assets/fixture.js',
    imports: [],
    isDynamicEntry: true,
    isEntry: false,
    isImplicitEntry: false,
    moduleIds: [],
    name: 'fixture',
    ...overrides,
  }
}

const ENTRY = fixtureChunk({
  fileName: 'assets/index.js',
  isDynamicEntry: false,
  isEntry: true,
})
const EXCEL = fixtureChunk({
  fileName: 'assets/exceljs.min-hash.js',
  moduleIds: ['/deps/node_modules/exceljs/dist/exceljs.min.js'],
  name: 'exceljs.min',
})
const REPORT_EDITOR = fixtureChunk({
  fileName: 'assets/ReportEditor-hash.js',
  facadeModuleId: fileURLToPath(
    new URL(
      '../../src/pages/Reports/Editor/components/ReportEditor.vue',
      import.meta.url,
    ),
  ),
  moduleIds: ['/deps/node_modules/@umoteam/editor/dist/umo-editor.js'],
  name: 'ReportEditor',
})

it('按 UTF-8 字节计量普通分块', () => {
  const ordinary = fixtureChunk({ code: '汉'.repeat(266_667) })
  expect(chunkBudgetViolations([ENTRY, ordinary], [])).toEqual([
    'assets/fixture.js 800001 B > 800000 B',
  ])
})

it.each([
  { identity: EXCEL, limit: 950_000 },
  { identity: REPORT_EDITOR, limit: 3_000_000 },
])('$identity.name 使用专属硬上限 $limit', ({ identity, limit }) => {
  const accepted = { ...identity, code: 'x'.repeat(limit) }
  const rejected = { ...identity, code: 'x'.repeat(limit + 1) }
  expect(chunkBudgetViolations([ENTRY, accepted], [])).toEqual([])
  expect(chunkBudgetViolations([ENTRY, rejected], [])).toEqual([
    identity.fileName + ' ' + (limit + 1) + ' B > ' + limit + ' B',
  ])
})

it('同名分块或伪造的报告编辑器入口仍使用普通硬上限', () => {
  const value = 'x'.repeat(800_001)
  const fakeExcel = { ...EXCEL, code: value, moduleIds: [] }
  const fakeReport = { ...REPORT_EDITOR, code: value, facadeModuleId: null }
  expect(
    chunkBudgetViolations([ENTRY, fakeExcel, fakeReport], []),
  ).toHaveLength(2)
})

it('非动态入口使用普通硬上限', () => {
  const excel = { ...EXCEL, code: 'x'.repeat(800_001), isDynamicEntry: false }
  expect(chunkBudgetViolations([ENTRY, excel], [])).toEqual([
    'assets/exceljs.min-hash.js 800001 B > 800000 B',
  ])
})

it('首屏间接静态依赖和 HTML 预载使用普通硬上限', () => {
  const excel = { ...EXCEL, code: 'x'.repeat(800_001) }
  const bridge = fixtureChunk({ imports: [excel.fileName] })
  const entry = { ...ENTRY, imports: [bridge.fileName] }
  const report = { ...REPORT_EDITOR, code: 'x'.repeat(800_001) }
  const html = '<link rel="modulepreload" href="/ai/' + report.fileName + '">'
  expect(chunkBudgetViolations([entry, bridge, excel, report], [html])).toEqual(
    [
      'assets/exceljs.min-hash.js 800001 B > 800000 B',
      'assets/ReportEditor-hash.js 800001 B > 800000 B',
    ],
  )
})
