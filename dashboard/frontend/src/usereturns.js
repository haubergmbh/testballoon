import { useEffect, useState } from 'react'

// Counts how often the reader came back to this tab: a step may have been done elsewhere, e.g. a domain proven by the paired
// website or an address confirmed from a mail.
export default function useReturns() {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const back = () => setCount((n) => n + 1)
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [])
  return count
}
