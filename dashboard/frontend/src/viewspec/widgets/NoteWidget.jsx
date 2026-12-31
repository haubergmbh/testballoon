import { useLang } from '../../i18n.js'

// One muted line of text above a section, e.g. which tool measures it.
export default function NoteWidget({ opts }) {
  const { t } = useLang()
  return <p className="small sqa-muted mb-2">{t(opts.textKey)}</p>
}
