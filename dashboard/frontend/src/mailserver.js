// Form logic of the mail server; the server checks everything again.
export const MAIL_PORTS = { starttls: 587, tls: 465, none: 25 }

export function mailForm(server) {
  const security = MAIL_PORTS[server.security] ? server.security : 'starttls'
  return {
    host: server.host || '',
    port: String(server.port || MAIL_PORTS[security]),
    security,
    user: server.user || '',
    password: '',
    from: server.from || '',
  }
}

// Another encryption brings its usual port, unless the port is a special one.
export function mailSecurity(form, security) {
  const usual = String(form.port).trim() === '' || Number(form.port) === MAIL_PORTS[form.security]
  return { security, port: usual ? String(MAIL_PORTS[security]) : form.port }
}

export function mailPasswordKept(form, server) {
  return Boolean(
    server.has_password &&
    form.host.trim() === server.host &&
    Number(form.port) === server.port &&
    form.security === server.security &&
    form.user.trim() === server.user,
  )
}
