import { Component } from 'react'
import { useLang } from '../i18n.js'
import { registry } from '../plugins.js'

function Failed() {
  const { t } = useLang()
  return (
    <div className="alert alert-warning" role="alert">
      {t('plugin.failed')}
    </div>
  )
}

// A crashing plugin component is replaced by a notice instead of taking the page down.
class Boundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? <Failed /> : this.props.children
  }
}

export function PluginPage({ view, ...props }) {
  const page = registry.pages.find((p) => p.key === view)
  if (!page) return null
  const Page = page.component
  return (
    <Boundary key={view}>
      <Page {...props} />
    </Boundary>
  )
}

export function PluginDialog({ name, onClose }) {
  const dialog = registry.dialogs.find((d) => d.key === name)
  if (!dialog) return null
  const Dialog = dialog.component
  return (
    <Boundary key={name}>
      <Dialog onClose={onClose} />
    </Boundary>
  )
}

// only: just what stands in this group of the settings.
export function PluginSlot({ name, only, ...props }) {
  const list = only ? registry.slots[name].filter((s) => (s.group || 'access') === only) : registry.slots[name]
  return list.map(({ plugin, component: Slot }, i) => (
    <Boundary key={plugin + i}>
      <Slot {...props} />
    </Boundary>
  ))
}

export function PluginNotice() {
  return registry.failed.length ? <Failed /> : null
}
