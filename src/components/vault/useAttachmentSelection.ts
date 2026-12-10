import { ref } from 'vue'

export function useAttachmentSelection() {
  const selecting = ref(false)
  const selectedKeys = ref(new Set<string>())
  let anchor: string | undefined

  function clear() {
    selectedKeys.value = new Set()
    selecting.value = false
    anchor = undefined
  }

  function toggle(key: string, order: string[], extend = false) {
    selecting.value = true
    const next = new Set(selectedKeys.value)
    const start = anchor === undefined ? -1 : order.indexOf(anchor)
    const end = order.indexOf(key)
    if (extend && start >= 0 && end >= 0) {
      for (const value of order.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(value)
    } else {
      if (next.has(key)) next.delete(key)
      else next.add(key)
      anchor = key
    }
    selectedKeys.value = next
  }

  function selectPage(order: string[]) {
    selecting.value = true
    selectedKeys.value = new Set(order)
    anchor = order[0]
  }

  function retainPage(order: string[]) {
    const available = new Set(order)
    selectedKeys.value = new Set([...selectedKeys.value].filter(key => available.has(key)))
    if (anchor && !available.has(anchor)) anchor = undefined
  }

  return { selecting, selectedKeys, clear, toggle, selectPage, retainPage }
}
