/** @fileoverview 表单脏值判定，基于基准快照对比当前取值是否发生变化。 */
import {
  computed,
  onMounted,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'

/** 表单脏值状态与基准重置契约。 */
export interface FormDirty {
  isDirty: ComputedRef<boolean>
  /** 将当前取值记录为干净基准。 */
  markClean: () => void
}

/**
 * 将集合与映射规范化为稳定可序列化结构。
 * @param _key 属性键名
 * @param value 待规范化的值
 */
function normalizeForSnapshot(_key: string, value: unknown): unknown {
  if (value instanceof Set) {
    return {
      __dtSet: [...value].sort((left, right) =>
        String(left).localeCompare(String(right)),
      ),
    }
  }
  if (value instanceof Map) {
    return {
      __dtMap: [...value.entries()].sort(([left], [right]) =>
        String(left).localeCompare(String(right)),
      ),
    }
  }
  return value
}

/**
 * 创建表单脏值判定并在指定打开条件触发时记录基准快照。
 * @param values 待监测的字段引用列表或取值读取函数
 * @param isOpen 表单容器打开状态读取函数
 */
export function useFormDirty(
  values: (() => unknown) | readonly Ref<unknown>[],
  isOpen?: () => boolean,
): FormDirty {
  const cleanAs = ref('')

  /** 生成当前表单取值的对比快照。 */
  function snapshot(): string {
    return JSON.stringify(
      typeof values === 'function' ? values() : values.map((one) => one.value),
      normalizeForSnapshot,
    )
  }

  /** 将当前表单取值记为干净基准。 */
  function markClean(): void {
    cleanAs.value = snapshot()
  }

  if (isOpen !== undefined) {
    watch(
      isOpen,
      (open) => {
        if (open) markClean()
      },
      { flush: 'post' },
    )
    onMounted(() => {
      if (isOpen()) markClean()
    })
  }

  return {
    isDirty: computed(() => snapshot() !== cleanAs.value),
    markClean,
  }
}
