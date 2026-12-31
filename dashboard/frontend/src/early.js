// Sets the appearance before the first paint, or a dark dashboard flashes light until the app has loaded. A plain script in the
// head, before the stylesheet (vite.config.js). Same rules as resolve() in theme.js, compared in test/theme.test.mjs.
;(function () {
  var read = function (key) {
    try {
      return window.localStorage.getItem(key) || ''
    } catch {
      return ''
    }
  }
  var theme = read('sqa.theme')
  var contrast = read('sqa.contrast')
  var system = function (query) {
    return window.matchMedia(query).matches
  }
  var root = document.documentElement
  root.dataset.bsTheme = theme === 'light' || theme === 'dark' ? theme : system('(prefers-color-scheme: dark)') ? 'dark' : 'light'
  if (contrast ? contrast === 'high' : system('(prefers-contrast: more)')) root.dataset.contrast = 'high'
})()
