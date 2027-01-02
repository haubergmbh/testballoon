// UI of the reference plugin.
export function register(ui) {
  const { createElement: h, useEffect, useState } = ui.React
  const TEXT = { title: { de: 'Beispielseite', en: 'Example page' }, save: { de: 'Notiz speichern', en: 'Save note' } }

  function Page({ readOnly, target, tests }) {
    const { lang } = ui.useLang()
    const [notes, setNotes] = useState([])
    const load = () => ui.api.get('/api/example/notes').then((r) => setNotes(r.notes))
    useEffect(() => {
      load()
    }, [])
    const save = () => ui.api.post('/api/example/notes', { note: 'note ' + (notes.length + 1) }).then(load)
    return h(
      'section',
      null,
      h('h1', { className: 'h4' }, TEXT.title[lang]),
      h(
        'ul',
        null,
        notes.map((n) => h('li', { key: n }, n)),
      ),
      !readOnly && h('button', { type: 'button', className: 'btn btn-primary', onClick: save }, TEXT.save[lang]),
      h('p', null, `Domain ${target.domain}, ${target.unverified ? 'not verified' : 'verified'}`),
      h('button', { type: 'button', className: 'btn btn-link', onClick: target.open }, 'Example domains'),
      tests.list('qa'),
    )
  }

  ui.page({ path: '/example', label: TEXT.title, icon: 'bi-journal', section: 'smoke', component: Page })
  ui.dialog({
    label: { de: 'Beispielfenster', en: 'Example dialog' },
    icon: 'bi-window',
    component: ({ onClose }) =>
      h(
        'div',
        {
          role: 'dialog',
          'aria-label': 'Example dialog',
          className: 'modal d-block',
        },
        h('button', { type: 'button', className: 'btn btn-primary', onClick: onClose }, 'Close example'),
      ),
  })
  ui.slot('section-bar', ({ section, runs }) =>
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm btn-outline-secondary',
        disabled: !runs.length,
        onClick: () => ui.csv.downloadCsv(`example-${section}.csv`, ui.csv.toCsv(runs, [{ label: 'run', value: (r) => r.run_uuid }])),
      },
      'Example download',
    ),
  )
  ui.slot('start-options', ({ section, onOptions }) => {
    useEffect(
      () =>
        onOptions(
          'tb_example',
          section === 'smoke'
            ? [
                {
                  key: 'one',
                  title: 'Example test',
                  text: 'Opens one page',
                  label: 'Example run',
                  send: () => ui.api.post('/api/example/notes', { note: 'started' }),
                },
                { key: 'other', title: 'Example elsewhere', text: 'Of another website', domain: 'elsewhere.example.org', send: () => null },
              ]
            : [],
        ),
      [section, onOptions],
    )
    return null
  })
  ui.slot('export-actions', ({ run }) => h('button', { type: 'button', className: 'dropdown-item', role: 'menuitem' }, 'Example export ' + run.run_uuid))
  ui.slot('report-actions', ({ type, disabled, open }) =>
    h('button', { type: 'button', className: 'btn btn-sm btn-outline-secondary', disabled, onClick: open }, 'Example report ' + type),
  )
  ui.slot('pages-bar', (props) => h('p', null, 'Example pages', ' ', props.domain, ' ', props.targetUuid))
  ui.slot('result-cover', ({ area, state, headline, first }) => h('p', { hidden: true }, `Example cover ${area} ${state}: ${headline}, ${first.length} first`))
  ui.slot('section-head', ({ section }) => h('p', null, 'Example section head ' + section))
  ui.slot('settings', () => h('p', null, 'Example settings'))
  ui.slot('run-head', ({ run }) => h('p', null, 'Example head ' + run.run_uuid))
  ui.slot('run-row', ({ run }) => h('span', { className: 'small' }, 'Example row ' + run.run_uuid))
  ui.slot('runs-bar', ({ runs, onView }) =>
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm btn-outline-secondary mb-2',
        onClick: () => onView({ only: new Set([runs[0].run_uuid]), groups: new Map([[runs[0].run_uuid, 'Example group']]), rest: 'Others' }),
      },
      'Example filter',
    ),
  )
  ui.slot('tool-settings', ({ kind, defaults, dirty, onApply }) =>
    h(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm btn-outline-secondary mb-2',
        onClick: () => onApply({ ...defaults, target_path: '/' + kind }),
      },
      dirty ? 'Example apply (dirty)' : 'Example apply',
    ),
  )
  ui.slot('overview', () => h('p', null, 'Example overview'))
  ui.slot('status', () => h(ui.Light, { state: 'ok', label: 'Example status' }))
  ui.monitorKind({
    kind: 'example',
    label: { de: 'Beispielprüfung', en: 'Example check' },
    minInterval: 600,
    errors: { example_refused: { de: 'Beispiel sagt nein', en: 'Example says no' } },
    Fields: ({ config, setConfig, setPath }) =>
      h('input', {
        'aria-label': 'Example value',
        className: 'form-control',
        value: config.value || '',
        onChange: (e) => {
          setConfig({ value: e.target.value })
          setPath('/example-' + e.target.value)
        },
      }),
    Below: ({ config }) => h('p', null, 'Example below ' + config.value),
  })
  ui.slot('run-detail', () => {
    if (globalThis.tbExampleCrash) throw new Error('crash on purpose')
    return null
  })
}
