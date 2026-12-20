// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RoleMark } from '../src/components/RoleMark'
import { agentIconUrl } from '../shared/customAgents'

function render(node: React.ReactElement): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(node)
  return host
}

describe('RoleMark', () => {
  it('draws the Doop mark on the agent’s color when it has no icon', () => {
    const host = render(<RoleMark role={{ color: '#0E8FA0' }} size={20} />)
    const badge = host.querySelector('span')!
    expect(badge.style.background).toBe('#0E8FA0')
    expect(host.querySelector('svg')).not.toBeNull()
    expect(host.querySelector('img')).toBeNull()
  })

  it('draws a stored icon through an <img> filling the round badge', () => {
    const host = render(<RoleMark role={{ color: '#0E8FA0', icon: '/a/abc123.svg' }} size={20} />)
    const badge = host.querySelector('span')!
    expect(badge.className).toContain('rounded-full')
    expect(badge.className).toContain('overflow-hidden')
    const image = host.querySelector('img')!
    expect(image.getAttribute('src')).toBe('/a/abc123.svg')
    expect(image.className).toContain('size-full')
    expect(host.querySelector('svg')).toBeNull()
  })

  it('falls back to the Doop mark for an icon from anywhere else, and never inlines markup', () => {
    for (const icon of [
      'https://example.com/x.png',
      'data:image/svg+xml,<svg onload="alert(1)"/>',
      '<svg onload="alert(1)"></svg>',
      '/a/x.jpg',
    ]) {
      const host = render(<RoleMark role={{ color: '#000000', icon }} />)
      expect(host.querySelector('img'), icon).toBeNull()
      expect(host.innerHTML).not.toContain('onload')
    }
  })

  it('keeps the neutral circle for an unknown role', () => {
    const badge = render(<RoleMark />).querySelector('span')!
    expect(badge.style.background).toBe('var(--ink-faint)')
  })
})

describe('agentIconUrl', () => {
  it('accepts only an /a/ PNG or SVG', () => {
    expect(agentIconUrl('/a/Ab_-9.png')).toBe('/a/Ab_-9.png')
    expect(agentIconUrl('/a/Ab_-9.svg')).toBe('/a/Ab_-9.svg')
    for (const bad of ['/a/x.webp', '/a/../x.png', '/a/x.png?x=1', 'https://x/a/x.png', null, 3])
      expect(agentIconUrl(bad)).toBeUndefined()
  })
})
