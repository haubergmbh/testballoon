// Name and detail of a finding for the table. The runner stores its own findings about pages that did not open in English;
// those are shown in the language of the page, findings of the tools keep their words.
export function ownWords(finding, t) {
  const { name, detail } = finding
  const status = /^Page answers with (\d{3})$/.exec(name || '')
  const from = /^Linked from (\S+)$/.exec(detail || '')
  return {
    name: status ? t('find.status', { n: status[1] }) : name === 'Page does not open' ? t('find.closed') : name,
    detail: from ? t('find.from', { url: from[1] }) : detail,
  }
}
