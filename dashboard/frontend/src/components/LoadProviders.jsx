import { useLang } from '../i18n.js'
import { cloudName, cloudOf, levelOf, zoneName } from '../zones.js'
import Help from './Help.jsx'

const KNOWN = ['hetzner', 'scaleway', 'bunny', 'aws']

// The providers of the chosen locations, each with a bubble: company, locations and which data goes there.
export default function LoadProviders({ zones }) {
  const { t } = useLang()
  const clouds = [...new Set(zones.map(cloudOf))]
  if (!clouds.length) return null
  const names = (list) => list.map((z) => zoneName(t, z, false)).join(', ')
  const info = (cloud) => {
    const own = zones.filter((z) => cloudOf(z) === cloud)
    const outside = own.filter((z) => levelOf(z) === 'world')
    return [
      KNOWN.includes(cloud) && t('trig.company', { company: t('trig.company.' + cloud) }),
      t('trig.cloudPlaces', { places: names(own) }),
      t('trig.cloudData'),
      outside.length > 0 && t('trig.cloudOutside', { places: names(outside) }),
    ]
      .filter(Boolean)
      .join('\n')
  }
  return (
    <div className="sqa-providers small mb-2" data-part="load-providers">
      <span className="sqa-muted">{t('trig.providers')}</span>
      {clouds.map((cloud) => (
        <span key={cloud} className="sqa-providers-one">
          <strong>{cloudName(t, cloud)}</strong>
          <Help label={cloudName(t, cloud)} text={info(cloud)} icon="info-circle" />
        </span>
      ))}
    </div>
  )
}
