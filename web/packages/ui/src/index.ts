/** @fileoverview `@dt/ui` 包的公共出口，集中导出组件、组合式函数、浮层工具与通用类型。 */
export {
  provideOverlayTheme,
  provideOverlayChrome,
  useOverlayChrome,
} from './overlay/overlayTheme'
export { default as DtBadge } from './components/DtBadge/DtBadge.vue'
export { default as DtButton } from './components/DtButton/DtButton.vue'
export { default as DtCard } from './components/DtCard/DtCard.vue'
export { default as DtCheckbox } from './components/DtCheckbox/DtCheckbox.vue'
export { default as DtColorInput } from './components/DtColorInput/DtColorInput.vue'
export {
  expandHex,
  resolveColorToHex,
  rgbToHex,
  toCssColor,
} from './components/DtColorInput/color'
export { default as DtConfirmHost } from './components/DtConfirmHost/DtConfirmHost.vue'
export { default as DtCursorPager } from './components/DtCursorPager/DtCursorPager.vue'
export { default as DtDataView } from './components/DtDataView/DtDataView.vue'
export { default as DtMarkdown } from './components/DtMarkdown/DtMarkdown.vue'
export type { MdBlock } from './components/DtMarkdown/blocks'
export { parseMarkdown } from './components/DtMarkdown/blocks'
export type { DtDataViewLayout } from './components/DtDataView/DtDataView.vue'
export type { DtDataViewSelection } from './components/DtDataView/selection'
export { default as DtDateTimeInput } from './components/DtDateTimeInput/DtDateTimeInput.vue'
export { default as DtDigits } from './components/DtDigits/DtDigits.vue'
export { default as DtDisclosure } from './components/DtDisclosure/DtDisclosure.vue'
export { default as DtDropdownMenu } from './components/DtDropdownMenu/DtDropdownMenu.vue'
export { default as DtEmpty } from './components/DtEmpty/DtEmpty.vue'
export { default as DtField } from './components/DtField/DtField.vue'
export { default as DtFilePicker } from './components/DtFilePicker/DtFilePicker.vue'
export { default as DtHelpTip } from './components/DtHelpTip/DtHelpTip.vue'
export { default as DtIcon } from './components/DtIcon/DtIcon.vue'
export { default as DtIconButton } from './components/DtIconButton/DtIconButton.vue'
export { default as DtInput } from './components/DtInput/DtInput.vue'
export { default as DtLineChart } from './components/DtLineChart/DtLineChart.vue'
export { default as DtModal } from './components/DtModal/DtModal.vue'
export { default as DtNotice } from './components/DtNotice/DtNotice.vue'
export { default as DtNumberInput } from './components/DtNumberInput/DtNumberInput.vue'
export { default as DtPageState } from './components/DtPageState/DtPageState.vue'
export { default as DtPagination } from './components/DtPagination/DtPagination.vue'
export { default as DtPopover } from './components/DtPopover/DtPopover.vue'
export { default as DtProgress } from './components/DtProgress/DtProgress.vue'
export { default as DtRadio } from './components/DtRadio/DtRadio.vue'
export { default as DtRadioGroup } from './components/DtRadio/DtRadioGroup.vue'
export { default as DtSegmented } from './components/DtSegmented/DtSegmented.vue'
export { default as DtSelect } from './components/DtSelect/DtSelect.vue'
export type { DtSelectDisplay } from './components/DtSelect/DtSelect.vue'
export { default as DtSkeleton } from './components/DtSkeleton/DtSkeleton.vue'
export { default as DtSlider } from './components/DtSlider/DtSlider.vue'
export { default as DtSpinner } from './components/DtSpinner/DtSpinner.vue'
export { default as DtSwitch } from './components/DtSwitch/DtSwitch.vue'
export { default as DtTable } from './components/DtTable/DtTable.vue'
export { default as DtTag } from './components/DtTag/DtTag.vue'
export { default as DtTextarea } from './components/DtTextarea/DtTextarea.vue'
export { default as DtTipHost } from './components/DtTipHost/DtTipHost.vue'
export { default as DtToastHost } from './components/DtToastHost/DtToastHost.vue'
export { default as DtToolbar } from './components/DtToolbar/DtToolbar.vue'
export { default as DtTooltip } from './components/DtTooltip/DtTooltip.vue'
export { DT_OVERLAY_SIDES } from './overlay/placement'
export type {
  DtOverlayAlign,
  DtOverlaySide,
  DtSelectMenuWidth,
} from './overlay/placement'
export { DT_PAGE_SIZE_OPTIONS } from './components/DtPagination/pages'
export type { DtPaginationState } from './components/DtPagination/pages'
export { useConfirm } from './composables/useConfirm'
export type { DtConfirmRequest } from './composables/useConfirm'
export { useToast } from './composables/useToast'
export type { DtToast, DtToastOptions } from './composables/useToast'
export { ICONS, isIconName } from './components/DtIcon/registry'
export type { IconName } from './components/DtIcon/registry'
export type { DtChartHandle } from './shared/chart/echarts'
export type { DtChartPoint, DtChartSeries } from './shared/chart/series'
export { keyedList } from './shared/listKeys'
export {
  formatLocalMinute,
  fromLocalMinuteInput,
  toLocalMinuteInput,
} from './shared/datetime'

export { default as DtResizableLayout } from './components/DtResizableLayout/DtResizableLayout.vue'
export type { ResizablePane } from './components/DtResizableLayout/layoutSizes'
