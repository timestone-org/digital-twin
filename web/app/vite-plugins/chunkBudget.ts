/** @fileoverview 生产 JavaScript 分块的原始字节预算。 */
import { fileURLToPath, URL } from 'node:url'

import { normalizePath } from 'vite'
import type { HookHandler, Plugin } from 'vite'

const LIMITS = {
  standard: 800_000,
  excel: 950_000,
  reportEditor: 3_000_000,
} as const

export const CHUNK_WARNING_LIMIT_KB = Math.max(...Object.values(LIMITS)) / 1000

const REPORT_EDITOR = normalizePath(
  fileURLToPath(
    new URL(
      '../src/pages/Reports/Editor/components/ReportEditor.vue',
      import.meta.url,
    ),
  ),
)

type GenerateBundle = HookHandler<NonNullable<Plugin['generateBundle']>>
type Output = Parameters<GenerateBundle>[1][string]
type Chunk = Extract<Output, { type: 'chunk' }>

export type BudgetChunk = Pick<
  Chunk,
  | 'code'
  | 'facadeModuleId'
  | 'fileName'
  | 'imports'
  | 'isDynamicEntry'
  | 'isEntry'
  | 'isImplicitEntry'
  | 'moduleIds'
  | 'name'
>

function initialChunks(
  chunks: readonly BudgetChunk[],
  html: readonly string[],
): ReadonlySet<string> {
  const references = html.flatMap((content) =>
    [...content.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)].map(
      (match) => match[1]?.split(/[?#]/, 1)[0] ?? '',
    ),
  )
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const initial = new Set(
    chunks
      .filter(
        (chunk) =>
          chunk.isEntry ||
          chunk.isImplicitEntry ||
          references.some(
            (href) =>
              href === chunk.fileName || href.endsWith('/' + chunk.fileName),
          ),
      )
      .map((chunk) => chunk.fileName),
  )
  for (const name of initial) {
    for (const dependency of byName.get(name)?.imports ?? [])
      initial.add(dependency)
  }
  return initial
}

function limitFor(chunk: BudgetChunk, initial: ReadonlySet<string>): number {
  if (!chunk.isDynamicEntry || !initial.size || initial.has(chunk.fileName)) {
    return LIMITS.standard
  }
  const modules = chunk.moduleIds.map(normalizePath)
  if (
    chunk.name === 'exceljs.min' &&
    modules.some((id) =>
      id.endsWith('/node_modules/exceljs/dist/exceljs.min.js'),
    )
  ) {
    return LIMITS.excel
  }
  if (
    chunk.name === 'ReportEditor' &&
    normalizePath(chunk.facadeModuleId ?? '') === REPORT_EDITOR &&
    modules.some((id) =>
      id.endsWith('/node_modules/@umoteam/editor/dist/umo-editor.js'),
    )
  ) {
    return LIMITS.reportEditor
  }
  return LIMITS.standard
}

export function chunkBudgetViolations(
  chunks: readonly BudgetChunk[],
  html: readonly string[],
): string[] {
  const initial = initialChunks(chunks, html)
  return chunks.flatMap((chunk) => {
    const bytes = Buffer.byteLength(chunk.code)
    const limit = limitFor(chunk, initial)
    return bytes > limit
      ? [chunk.fileName + ' ' + bytes + ' B > ' + limit + ' B']
      : []
  })
}

export function chunkBudget(): Plugin {
  return {
    name: 'dt-chunk-budget',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const entries = Object.values(bundle)
        const chunks = entries.filter(
          (entry): entry is Chunk => entry.type === 'chunk',
        )
        const html = entries.flatMap((entry) =>
          entry.type === 'asset' && entry.fileName.endsWith('.html')
            ? [
                typeof entry.source === 'string'
                  ? entry.source
                  : Buffer.from(entry.source).toString('utf8'),
              ]
            : [],
        )
        const violations = chunkBudgetViolations(chunks, html)
        if (violations.length)
          this.error('JavaScript 分块超出体积预算\n' + violations.join('\n'))
      },
    },
  }
}
