// Pure helpers for the AI evaluation view, split out of AiEval.jsx so they are
// unit-testable without a DOM (node --test).

// Verdict → Bootstrap badge class. The verdict vocabulary is free-form (the LLM/product decides), so map the
// known values and fall back to a neutral badge for anything else.
export const VERDICT_CLASS = {
  ok: 'text-bg-success',
  pass: 'text-bg-success',
  attention: 'text-bg-warning',
  warn: 'text-bg-warning',
  warning: 'text-bg-warning',
  critical: 'text-bg-danger',
  fail: 'text-bg-danger',
}

// Map a verdict string to its badge class, case-insensitively; unknown/empty → neutral secondary.
export function verdictClass(verdict) {
  return VERDICT_CLASS[String(verdict || '').toLowerCase()] || 'text-bg-secondary'
}

// Text key of the verdicts our prompt asks for; anything else is shown as stored.
export function verdictKey(verdict) {
  const v = String(verdict || '').toLowerCase()
  return ['ok', 'attention', 'critical'].includes(v) ? 'ai.verdict.' + v : ''
}

// Form values of the AI provider settings; the first setup starts with the first provider of the server's list.
export function aiForm(connection, providers) {
  const c = connection || {}
  const provider = c.provider || Object.keys(providers || {})[0] || 'custom'
  return { provider, address: c.address || (providers || {})[provider] || '', model: c.model || '', key: '' }
}

// The stored key is only reused for the same provider and address (the server enforces it).
export function aiKeyKept(form, stored) {
  const base = (a) =>
    String(a || '')
      .trim()
      .replace(/\/+$/, '')
  return Boolean(stored && stored.has_key && stored.provider === form.provider && base(stored.address) === base(form.address))
}

// A line of an answer in pieces: `code`, **strong** or plain text. Everything else stays as written.
export function inlineParts(text) {
  return String(text || '')
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)
    .filter(Boolean)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return { type: 'code', text: part.slice(1, -1) }
      if (/^\*\*[^*]+\*\*$/.test(part)) return { type: 'strong', text: part.slice(2, -2) }
      return { type: 'text', text: part }
    })
}

const indentOf = (line) => line.match(/^\s*/)[0].length

// An answer as blocks (the format we ask for: db/ailib.py FORMAT): { type: 'code' | 'heading' | 'text', text } or
// { type: 'steps' | 'list', start, items, nested }. An open fence runs to the end. The caller renders text only, never HTML.
export function answerBlocks(text) {
  const blocks = []
  let code = null // { indent, lines }
  let open = null // the text or list that the next line may continue
  const add = (block) => {
    blocks.push(block)
    return block
  }
  const endCode = () => {
    const body = code.lines.map((l) => l.slice(Math.min(code.indent, indentOf(l)))).join('\n')
    if (body.trim()) add({ type: 'code', text: body })
    code = null
  }
  for (const line of String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')) {
    if (/^\s*```[\w+#.-]*\s*$/.test(line)) {
      if (code) endCode()
      else code = { indent: indentOf(line), lines: [] }
      open = null
      continue
    }
    if (code) {
      code.lines.push(line)
      continue
    }
    if (!line.trim()) {
      if (open && open.type === 'text') open = null
      else if (open) open.gap = true
      continue
    }
    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*$/)
    const item = line.match(/^(\s*)(?:(\d{1,3})[.)]|[-*•])\s+(.+)$/)
    if (heading) {
      add({ type: 'heading', text: heading[1] })
      open = null
    } else if (item) {
      const type = item[2] ? 'steps' : 'list'
      const nested = item[1].length >= 2
      if (!open || open.type !== type || open.nested !== nested) {
        open = add({ type, start: item[2] ? Number(item[2]) : 1, nested, items: [] })
      }
      open.items.push(item[3])
      open.gap = false
    } else if (open && open.type === 'text') {
      open.text += '\n' + line
    } else if (open && (!open.gap || indentOf(line) >= 2)) {
      open.items[open.items.length - 1] += '\n' + line.trim()
    } else open = add({ type: 'text', text: line })
  }
  if (code) endCode()
  return blocks.map(({ gap, ...block }) => block) // eslint-disable-line no-unused-vars -- only needed while reading
}

// Steps of a running AI request, as the server names them (db/ailib.py STEPS).
export const AI_STEPS = ['collect', 'prompt', 'send', 'wait', 'save']

// Index of the step to show next: never back, and one at a time, so that quick steps can be read too.
export function nextStep(shown, server) {
  return AI_STEPS.indexOf(server) > shown ? shown + 1 : shown
}
