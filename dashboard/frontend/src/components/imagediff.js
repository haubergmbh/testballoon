import pixelmatch from 'pixelmatch'

// Client-side visual-regression helpers. Screenshots are same-origin (fetched through the
// dashboard proxy), so drawing them to a canvas does NOT taint it and getImageData works.

// Load an image URL into an offscreen canvas; resolve its RGBA-capable canvas + natural dimensions.
export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth || 1
      canvas.height = img.naturalHeight || 1
      canvas.getContext('2d').drawImage(img, 0, 0)
      resolve({ canvas, width: canvas.width, height: canvas.height })
    }
    img.onerror = () => reject(new Error('image load failed'))
    img.src = url
  })
}

// Paint a loaded image onto a white canvas of (w,h) at the top-left and return its ImageData — so two
// screenshots of DIFFERENT heights can still be diffed pixel-for-pixel (the shorter one is white-padded).
function fit(loaded, w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(loaded.canvas, 0, 0)
  return ctx.getImageData(0, 0, w, h)
}

// Diff two screenshot URLs. `masks` = [{x,y,w,h}] in natural pixel coords: inside each rectangle the
// "other" pixels are overwritten with the baseline's, so dynamic regions (clocks, carousels) never count
// as changes. Returns { url (diff PNG data-URL), mismatch, total, width, height }.
export async function diffImages(baselineUrl, otherUrl, masks, threshold) {
  const [a, b] = await Promise.all([loadImage(baselineUrl), loadImage(otherUrl)])
  const w = Math.max(a.width, b.width)
  const h = Math.max(a.height, b.height)
  const da = fit(a, w, h)
  const db = fit(b, w, h)
  for (const m of masks || []) {
    const x0 = Math.max(0, Math.floor(m.x))
    const y0 = Math.max(0, Math.floor(m.y))
    const x1 = Math.min(w, Math.floor(m.x + m.w))
    const y1 = Math.min(h, Math.floor(m.y + m.h))
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4
        db.data[i] = da.data[i]
        db.data[i + 1] = da.data[i + 1]
        db.data[i + 2] = da.data[i + 2]
        db.data[i + 3] = da.data[i + 3]
      }
    }
  }
  const out = new ImageData(w, h)
  const mismatch = pixelmatch(da.data, db.data, out.data, w, h, {
    threshold: threshold == null ? 0.1 : threshold,
    alpha: 0.4,
    includeAA: false,
  })
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d').putImageData(out, 0, 0)
  return { url: canvas.toDataURL('image/png'), mismatch, total: w * h, width: w, height: h }
}
