import { useEffect, useRef, useState } from 'react'
import { answerBlocks, inlineParts, verdictClass, verdictKey } from '../aieval.js'
import { useLang } from '../i18n.js'

// Without the clipboard API (page over http) the browser copies the selected code.
async function copyFrom(node) {
  try {
    await navigator.clipboard.writeText(node.textContent)
    return true
  } catch {
    const range = document.createRange()
    range.selectNodeContents(node)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return document.execCommand('copy')
  }
}

function CodeBlock({ text }) {
  const { t } = useLang()
  const code = useRef(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="sqa-ai-code">
      <button type="button" className="btn btn-sm btn-link d-print-none" onClick={async () => setCopied(await copyFrom(code.current))}>
        <i className={'bi ' + (copied ? 'bi-check-lg' : 'bi-copy')} aria-hidden="true"></i>{' '}
        <span aria-live="polite">{t(copied ? 'ai.copied' : 'dom.copy')}</span>
      </button>
      <pre tabIndex={0}>
        <code ref={code}>{text}</code>
      </pre>
    </div>
  )
}

const Inline = ({ text }) =>
  inlineParts(text).map((p, i) => {
    const Tag = p.type
    return Tag === 'text' ? p.text : <Tag key={i}>{p.text}</Tag>
  })

// Parts of an AI answer, shared with the Enterprise plugins. Model text is only ever a React text node, never HTML.
export function AiText({ text }) {
  return (
    <div className="sqa-ai-text">
      {answerBlocks(text).map((b, i) => {
        if (b.type === 'code') return <CodeBlock key={i} text={b.text} />
        if (b.type === 'heading')
          return (
            <p key={i} className="fw-semibold">
              <Inline text={b.text} />
            </p>
          )
        if (b.type === 'text')
          return (
            <p key={i}>
              <Inline text={b.text} />
            </p>
          )
        const List = b.type === 'steps' ? 'ol' : 'ul'
        return (
          <List key={i} start={b.type === 'steps' ? b.start : undefined} className={b.nested ? 'ms-3' : undefined}>
            {b.items.map((item, n) => (
              <li key={n}>
                <Inline text={item} />
              </li>
            ))}
          </List>
        )
      })}
    </div>
  )
}

export function AiVerdict({ verdict }) {
  const { t } = useLang()
  if (!verdict) return null
  return <span className={'badge text-uppercase ' + verdictClass(verdict)}>{verdictKey(verdict) ? t(verdictKey(verdict)) : verdict}</span>
}

// Without a provider the button leads here instead of to an answer.
export function AiSetup({ onSetup }) {
  const { t } = useLang()
  return (
    <div className="alert alert-light border mb-0">
      <p>{t('ai.setup')}</p>
      {onSetup && (
        <button type="button" className="btn btn-sm btn-primary" onClick={onSetup}>
          {t('cmp.aiSettings')}
        </button>
      )}
    </div>
  )
}
