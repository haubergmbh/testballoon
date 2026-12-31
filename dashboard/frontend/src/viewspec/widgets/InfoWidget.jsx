import InfoBox from '../../components/InfoBox.jsx'

// Per-product tool/version info box. Thin wrapper so the InfoBox sits in the ViewSpec
// like every other section.
export default function InfoWidget({ ctx }) {
  return <InfoBox runs={ctx.selected ? [ctx.selected] : ctx.runs} suite={ctx.suite} />
}
