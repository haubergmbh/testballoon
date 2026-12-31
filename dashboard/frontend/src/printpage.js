// Prints the page once everything on it has arrived: parts that load say aria-busy, pictures are asked for at once.
const STEP_MS = 250
const QUIET_STEPS = 6 // charts draw themselves in one second
const MAX_MS = 15000

export function printWhenReady(root = document.querySelector('.sqa-content')) {
  let quiet = 0
  let waited = 0
  const timer = setInterval(() => {
    waited += STEP_MS
    const pictures = [...root.querySelectorAll('img')]
    pictures.forEach((img) => {
      img.loading = 'eager'
    })
    const busy = root.querySelector('[aria-busy="true"]') || pictures.some((img) => !img.complete)
    quiet = busy ? 0 : quiet + 1
    if (quiet < QUIET_STEPS && waited < MAX_MS) return
    clearInterval(timer)
    window.print()
  }, STEP_MS)
  return () => clearInterval(timer)
}
