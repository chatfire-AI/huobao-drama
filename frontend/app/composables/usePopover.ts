/**
 * usePopover — 全站统一的浮层定位与生命周期
 *
 * 行为规范（所有下拉/菜单强制一致）：
 * - 定位：fixed + getBoundingClientRect，支持 matchWidth（跟随触发器宽度）与自适应内容宽度（max-content），
 *   水平按 placement 对齐并钳制视口，下方空间不足且上方更大时翻转到上方
 * - 滚动（面板自身滚动除外）/ resize → 关闭
 * - Escape → 关闭并把焦点还回触发器
 * - pointerdown outside → 关闭
 */
import { ref, watch, nextTick, onBeforeUnmount, type CSSProperties, type Ref } from 'vue'

export interface PopoverOptions {
  placement?: 'bottom-start' | 'bottom-end' | 'bottom'
  offset?: number
  matchWidth?: boolean
  minWidth?: number
  maxWidth?: number
  maxHeight?: number
  viewportMargin?: number
}

export interface PopoverReturn {
  isOpen: Ref<boolean>
  anchorEl: Ref<HTMLElement | null>
  panelEl: Ref<HTMLElement | null>
  panelStyle: Ref<CSSProperties>
  placement: Ref<'bottom' | 'top'>
  open: () => void
  close: () => void
  toggle: () => void
}

export function usePopover(opts: PopoverOptions = {}): PopoverReturn {
  const isOpen = ref(false)
  const anchorEl = ref<HTMLElement | null>(null)
  const panelEl = ref<HTMLElement | null>(null)
  const panelStyle = ref<CSSProperties>({})
  const placement = ref<'bottom' | 'top'>('bottom')

  const offset = opts.offset ?? 6
  const margin = opts.viewportMargin ?? 12
  const minWidth = opts.minWidth ?? 160
  const maxWidth = opts.maxWidth ?? 640
  const maxHeight = opts.maxHeight ?? 340

  function computeLeft(rect: DOMRect, panelWidth: number): number {
    let left = rect.left
    if (opts.placement === 'bottom-end') left = rect.right - panelWidth
    else if (opts.placement === 'bottom') left = rect.left + rect.width / 2 - panelWidth / 2
    return Math.max(margin, Math.min(left, window.innerWidth - panelWidth - margin))
  }

  async function position() {
    const rect = anchorEl.value?.getBoundingClientRect()
    if (!rect) return
    const baseMinW = Math.max(minWidth, Math.round(rect.width))
    const maxViewportW = Math.max(200, window.innerWidth - margin * 2)

    placement.value = 'bottom'
    if (opts.matchWidth) {
      const exactW = Math.min(Math.round(rect.width), maxViewportW)
      panelStyle.value = {
        position: 'fixed',
        top: `${rect.bottom + offset}px`,
        left: `${computeLeft(rect, exactW)}px`,
        width: `${exactW}px`,
        maxHeight: `${maxHeight}px`,
      }
    } else {
      const initW = Math.min(baseMinW, maxViewportW)
      panelStyle.value = {
        position: 'fixed',
        top: `${rect.bottom + offset}px`,
        left: `${computeLeft(rect, initW)}px`,
        minWidth: `${initW}px`,
        maxWidth: `${Math.min(maxWidth, maxViewportW)}px`,
        width: 'max-content',
        maxHeight: `${maxHeight}px`,
      }
    }

    // 面板渲染后测真实宽高：校准右对齐/居中坐标，并在下方空间不足时翻转到上方
    await nextTick()
    const el = panelEl.value
    if (!el) return
    const actualW = el.offsetWidth || baseMinW
    const h = el.offsetHeight || 0
    const nextLeft = computeLeft(rect, actualW)

    const below = window.innerHeight - rect.bottom - margin
    const above = rect.top - margin
    if (below < Math.min(h, 240) && above > below) {
      placement.value = 'top'
      panelStyle.value = {
        ...panelStyle.value,
        left: `${nextLeft}px`,
        top: `${Math.max(margin, rect.top - h - offset)}px`,
      }
    } else {
      panelStyle.value = {
        ...panelStyle.value,
        left: `${nextLeft}px`,
      }
    }
  }

  function onScroll(e: Event) {
    if (panelEl.value && e.target instanceof Node && panelEl.value.contains(e.target)) return
    close()
  }
  function onResize() { close() }
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    close()
    anchorEl.value?.focus?.()
  }
  function onPointerDown(e: PointerEvent) {
    const t = e.target as Node
    if (anchorEl.value?.contains(t) || panelEl.value?.contains(t)) return
    close()
  }

  function detachListeners() {
    document.removeEventListener('scroll', onScroll, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('keydown', onKeydown)
    window.removeEventListener('resize', onResize)
  }

  watch(isOpen, async (v) => {
    if (v) {
      await position()
      document.addEventListener('scroll', onScroll, true)
      document.addEventListener('pointerdown', onPointerDown, true)
      document.addEventListener('keydown', onKeydown)
      window.addEventListener('resize', onResize)
    } else {
      detachListeners()
    }
  })
  onBeforeUnmount(detachListeners)

  function open() { isOpen.value = true }
  function close() { isOpen.value = false }
  function toggle() { isOpen.value ? close() : open() }

  return { isOpen, anchorEl, panelEl, panelStyle, placement, open, close, toggle }
}
