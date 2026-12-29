import { describe, expect, it } from 'vitest'
import { mediaCodePath, mediaKind, mediaLinkPath } from './media'

describe('mediaKind', () => {
  it('knows images and videos by extension, in any case', () => {
    expect(mediaKind('a/shot.PNG')).toBe('image')
    expect(mediaKind('logo.svg')).toBe('image')
    expect(mediaKind('demo.mp4')).toBe('video')
    expect(mediaKind('demo.mov')).toBe('video')
    expect(mediaKind('src/App.tsx')).toBeNull()
    expect(mediaKind('png')).toBeNull()
  })
})

describe('mediaLinkPath', () => {
  it('reads relative, absolute, file: and encoded paths', () => {
    expect(mediaLinkPath('out/demo.mp4')).toBe('out/demo.mp4')
    expect(mediaLinkPath('/repo/out/demo.mp4')).toBe('/repo/out/demo.mp4')
    expect(mediaLinkPath('file:///repo/my%20shot.png')).toBe('/repo/my shot.png')
    expect(mediaLinkPath('<my shot.png>')).toBe('my shot.png')
    expect(mediaLinkPath('100%.png')).toBe('100%.png')
  })

  it('leaves web addresses, other schemes and other files alone', () => {
    for (const href of ['https://x.dev/a.png', '//x.dev/a.png', 'javascript:a.png', 'data:image/a.png', 'src/a.ts']) {
      expect(mediaLinkPath(href)).toBeNull()
    }
  })
})

describe('mediaCodePath', () => {
  it('takes a path but not a command or a pattern', () => {
    expect(mediaCodePath('out/shot.png')).toBe('out/shot.png')
    expect(mediaCodePath('open shot.png')).toBeNull()
    expect(mediaCodePath('out/*.png')).toBeNull()
    expect(mediaCodePath('$TMPDIR/a.png')).toBeNull()
  })
})
