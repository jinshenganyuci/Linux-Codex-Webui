const MAX_EDGE = 1600
const TARGET_BYTES = 768 * 1024

export function smallerImageDimensions(width: number, height: number, maxEdge = MAX_EDGE) {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export async function makeSmallerImage(file: File): Promise<File> {
  if (!(/^(?:image\/jpeg|image\/png)$/i.test(file.type) || (!file.type && /\.(?:png|jpe?g)$/i.test(file.name)))) {
    throw new Error('Choose a JPEG or PNG image.')
  }
  const url = URL.createObjectURL(file)
  const canvas = document.createElement('canvas')
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx || !img.naturalWidth || !img.naturalHeight) throw new Error('Cannot resize image')
    let smallest: Blob | null = null
    for (const edge of [MAX_EDGE, 1024, 768]) {
      const size = smallerImageDimensions(img.naturalWidth, img.naturalHeight, edge)
      canvas.width = size.width
      canvas.height = size.height
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, size.width, size.height)
      ctx.drawImage(img, 0, 0, size.width, size.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8))
      if (!blob || blob.type !== 'image/jpeg' || blob.size === 0) throw new Error('Cannot encode JPEG')
      if (!smallest || blob.size < smallest.size) smallest = blob
      if (smallest.size <= TARGET_BYTES) break
    }
    if (!smallest || smallest.size >= file.size) throw new Error('Copy is not smaller')
    return new File([smallest], file.name.replace(/\.[^.]*$/, '') + '-small.jpg', { type: 'image/jpeg' })
  } finally {
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}
