import { useEffect, useState } from 'react'
import { fmtClock, profileTz } from '../time.js'

// The running time of a zone, e.g. "Sunday 22:05 (Europe/Berlin)". now: Unix seconds of the server when the page asked,
// so that a wrong clock on this device does not matter; without it the clock of the device counts.
export default function Clock({ now, timeZone = profileTz() }) {
  const [offset, setOffset] = useState(0)
  const [, tick] = useState(0)
  useEffect(() => {
    setOffset(now ? now * 1000 - Date.now() : 0)
  }, [now])
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const date = new Date(Date.now() + offset)
  return (
    <>
      <time dateTime={date.toISOString().slice(0, 16) + 'Z'}>{fmtClock(date, { timeZone })}</time> ({timeZone})
    </>
  )
}
