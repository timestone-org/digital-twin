/** @fileoverview 维护已选目录项的展示信息，并以节点配置中的标识为准。 */
import type { ModelingBdmCatalogItem } from '@dt/contracts'
import { computed, ref, watch } from 'vue'

/**
 * 维护当前目录页与已选项的名称信息映射。
 * @param kind 获取目录类别的函数
 * @param items 获取当前页目录项的函数
 * @param identifiers 获取已选标识列表的函数
 */
export function useBdmSelection(
  kind: () => string,
  items: () => readonly ModelingBdmCatalogItem[],
  identifiers: () => readonly string[],
) {
  const known = ref(new Map<string, ModelingBdmCatalogItem>())
  watch(
    [kind, items, identifiers],
    ([nextKind], [previousKind]) => {
      const keep =
        nextKind === previousKind
          ? known.value
          : new Map<string, ModelingBdmCatalogItem>()
      const incoming = items()
      const allowed = new Set([
        ...identifiers(),
        ...incoming.map((item) => item.identifier),
      ])
      known.value = new Map([
        ...[...keep].filter(([key]) => allowed.has(key)),
        ...incoming.map((item): [string, ModelingBdmCatalogItem] => [
          item.identifier,
          item,
        ]),
      ])
    },
    { immediate: true },
  )
  /**
   * 登记单个目录项以便在已选列表中展示其元信息。
   * @param item 待记录的目录项
   */
  function remember(item: ModelingBdmCatalogItem): void {
    known.value = new Map(known.value).set(item.identifier, item)
  }
  return {
    remember,
    selected: computed(() =>
      identifiers().map((identifier) => ({
        identifier,
        name: known.value.get(identifier)?.name ?? identifier,
        code: known.value.get(identifier)?.code ?? identifier,
        unit: known.value.get(identifier)?.unit,
        hasName: known.value.has(identifier),
      })),
    ),
  }
}
