// The server's reason code of a failed request ({"error": "ownership_unverified"}), else "HTTP <status>".
// Only plain codes pass, so free text from a proxy or the server never reaches the page.
export function errorCode(status, body) {
  const code = body && body.error
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'HTTP ' + status
}

// Address as the parts of the start dialog: { host, path } when it belongs to one of the domains, else null.
export function splitAddress(url, domains) {
  const m = /^https:\/\/([^/?#]+)(.*)$/i.exec(String(url || '').trim())
  const host = m ? m[1].toLowerCase() : ''
  return domains.includes(host) ? { host, path: m[2].startsWith('/') ? m[2] : '/' + m[2] } : null
}

// The domain in what people type or paste: https:// and the path go, umlauts become their xn-- form.
export function domainFrom(text) {
  return targetHost(text) || String(text || '').trim()
}

// Host of a run target as typed (scheme optional), '' when it is no URL.
export function targetHost(target) {
  const raw = String(target || '').trim()
  if (!raw) return ''
  try {
    return new URL(raw.includes('://') ? raw : 'https://' + raw).hostname
  } catch {
    return ''
  }
}
