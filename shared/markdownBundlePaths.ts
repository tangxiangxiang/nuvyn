const encoder = new TextEncoder()

export function assertBundlePath(path: string): void {
  if (!path || encoder.encode(path).length > 1024
    || path.split('/').some(segment => !segment || segment.startsWith('.')
      || /[<>:"\\|?*%\u0000-\u001f\u007f]/u.test(segment) || /[. ]$/u.test(segment)
      || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/iu.test(segment)
      || encoder.encode(segment).length > 255)) throw new Error('unsafe-path')
}

export function assertUniqueBundlePaths(paths: Iterable<string>): void {
  const seen = new Map<string, { path: string; file: boolean }>()
  for (const path of paths) {
    assertBundlePath(path)
    const segments = path.split('/')
    for (let i = 0; i < segments.length; i += 1) {
      const prefix = segments.slice(0, i + 1).join('/')
      const key = prefix.normalize('NFC').toLowerCase()
      const file = i === segments.length - 1
      const previous = seen.get(key)
      if (previous && (previous.file || file || previous.path !== prefix)) throw new Error('path-collision')
      seen.set(key, { path: prefix, file })
    }
  }
}
