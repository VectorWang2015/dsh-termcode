// OpenCode captures clipboard bytes in file.uri. Never dereference a path, source URI or remote URL here.
const limit = 20 * 1024 * 1024
const types = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export function promptParts({ text = '', files = [], agents = [] }) {
  if (typeof text !== 'string' || !Array.isArray(files) || !Array.isArray(agents) || agents.length) {
    return { error: '仅支持文本与图片，不支持代理附件。' }
  }
  if (files.length > 20) return { error: '每条消息最多粘贴 20 张图片。' }
  const images = []
  const markers = []
  let bytes = 0
  for (const file of files) {
    const uri = file?.uri
    const prefix = typeof uri === 'string' && /^data:(image\/[a-z]+);base64,/i.exec(uri)
    if (!prefix || !types.has(prefix[1].toLowerCase())) return { error: '仅支持粘贴 PNG、JPEG、GIF 和 WebP 图片。' }
    const data = uri.slice(prefix[0].length)
    bytes += Buffer.byteLength(data, 'base64')
    if (bytes > limit) return { error: '图片总大小超过 20 MiB，请压缩或分开发送。' }
    if (!data || data.length % 4 || Buffer.from(data, 'base64').toString('base64') !== data) {
      return { error: '图片数据不完整，请重新粘贴。' }
    }
    const mediaType = prefix[1].toLowerCase()
    const name = String(file.name || file.filename || '').split(/[\\/]/).at(-1).replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 160)
    images.push({ type: 'image', mediaType, data, name: name || `image-${images.length + 1}.${mediaType.slice(6)}` })
    const marker = file.mention
    if (Number.isSafeInteger(marker?.start) && marker.start >= 0 && Number.isSafeInteger(marker.end) &&
        typeof marker.text === 'string' && /^\[Image \d+\]$/.test(marker.text) && marker.end - marker.start === marker.text.length) {
      // OpenTUI offsets count display cells, not UTF-16 units. Never guess between duplicate labels.
      const start = text.indexOf(marker.text)
      if (start >= 0 && start === text.lastIndexOf(marker.text) &&
          (start === marker.start || /[^\x00-\x7f]/.test(text.slice(0,start)))) {
        markers.push({ start, end: start + marker.text.length, text: marker.text })
      }
    }
  }
  // Only remove confirmed UI placeholders. A literal reference typed by the user is ordinary text.
  for (const m of markers.sort((a,b) => b.start-a.start)) {
    if (text.slice(m.start, m.end) === m.text) text = text.slice(0,m.start) + text.slice(m.end)
  }
  if (markers.length) text = text.trim()
  if (!images.length && !text.trim()) return { error: '请输入消息或粘贴图片。' }
  return { text, images }
}
