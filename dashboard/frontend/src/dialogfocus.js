// Keeps the keyboard inside the open dialog and takes it back afterwards. One watcher for every element with role="dialog" and
// aria-modal="true", so dialogs of plugins need nothing of their own. Closing with Escape stays with each dialog.
const OPEN = '[role="dialog"][aria-modal="true"]'
const STOPS = 'a[href], button, input, select, textarea, summary, iframe, [contenteditable="true"], [tabindex]'

const stopsIn = (box) => [...box.querySelectorAll(STOPS)].filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length)

export function watchDialogs() {
  const open = [] // { box, before }, the newest last
  let last = null // where the keyboard was before a new dialog took it

  const remember = (el) => {
    const box = el.closest(OPEN)
    if (!box || open.some((d) => d.box === box)) last = el
  }
  const enter = (box) => {
    if (box.contains(document.activeElement)) return
    if (!box.hasAttribute('tabindex')) box.tabIndex = -1
    box.focus({ preventScroll: true })
  }

  const update = () => {
    let back = null
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].box.isConnected) continue
      back = open[i].before
      open.splice(i, 1)
    }
    for (const box of document.querySelectorAll(OPEN)) {
      if (open.some((d) => d.box === box)) continue
      open.push({ box, before: last })
      enter(box)
      back = null
    }
    if (!back || document.activeElement !== document.body) return
    const top = open.at(-1)
    if (back.isConnected) back.focus({ preventScroll: true })
    else if (top) enter(top.box)
    else document.getElementById('page-title')?.focus({ preventScroll: true })
  }

  const onKeyDown = (e) => {
    const top = open.at(-1)
    if (e.key !== 'Tab' || e.defaultPrevented || !top) return
    const stops = stopsIn(top.box)
    const at = document.activeElement
    const edge = e.shiftKey ? stops[0] : stops.at(-1)
    if (stops.length && top.box.contains(at) && at !== edge && !(e.shiftKey && at === top.box)) return
    e.preventDefault()
    if (stops.length) (e.shiftKey ? stops.at(-1) : stops[0]).focus()
  }
  const onFocus = (e) => remember(e.target)
  // Safari does not focus a button on a click.
  const onClick = (e) => {
    const el = e.target instanceof Element && e.target.closest(STOPS)
    if (el) remember(el)
  }

  document.addEventListener('focusin', onFocus)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', onKeyDown)
  const watcher = new MutationObserver(update)
  watcher.observe(document.body, { childList: true, subtree: true })
  update()
  return () => {
    watcher.disconnect()
    document.removeEventListener('focusin', onFocus)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keydown', onKeyDown)
  }
}
