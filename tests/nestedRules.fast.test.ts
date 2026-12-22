import { describe, expect, it } from 'vitest'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { cssAround, type StyledDef } from '../shared/nestedRules.ts'

/** A definition with these rules, scoped as shared/componentCss.ts scopes them. */
function def(id: string, template: string, rules: [selector: string, body: string, group?: string][]): StyledDef {
  const scope = `:where([${DOOP_ATTR.instance}="${id}"])`
  const css = rules.map(([selector, body, group]) => {
    const lead = /^(?:[.\w-]|\\.)*/.exec(selector)![0]
    const rule = `${scope} ${selector}, ${lead}${scope}${selector.slice(lead.length)} {${body}}`
    return group ? `${group} {\n${rule}\n}` : rule
  })
  return { id, template, css: css.join('\n') }
}

const part = (key: string, classes: string) => `<a class="${classes}" ${DOOP_ATTR.part}="${key}">x</a>`
const WIDE = '@media (min-width:768px)'
const OUTER = def('outer', '<main></main>', [['.hidden', 'display:none']])
const NAV_RULES: [string, string, string?][] = [
  ['.hidden', 'display:none'],
  ['.md\\:flex', 'display:flex', WIDE],
]

describe('a component’s stylesheet around the components nested in it', () => {
  it('skips the elements whose own component says more about them', () => {
    const nav = def('nav', `<nav class="x">${part('aaaa', 'hidden md:flex')}${part('bbbb', 'hidden')}</nav>`, NAV_RULES)
    const css = cssAround(OUTER, [nav])
    expect(css).toContain(
      `.hidden:not(:where([${DOOP_ATTR.instance}="outer"] [${DOOP_ATTR.instance}="nav"] :is([${DOOP_ATTR.part}="aaaa"])))`,
    )
    expect(css).not.toContain('bbbb')
  })

  it.each([
    ['nothing nested', []],
    ['a nested rule about something else', [def('nav', part('a', 'hidden p'), [NAV_RULES[0]!, ['.p', 'padding:0']])]],
    ['a rule the nested one has only in a group', [def('nav', part('a', 'hidden'), [['.hidden', 'color:red', WIDE]])]],
    ['a stylesheet of another form', [{ id: 'nav', template: part('a', 'hidden'), css: '.hidden{color:red}' }]],
  ])('is the stylesheet itself with %s', (_what, nested) => {
    expect(cssAround(OUTER, nested)).toBe(OUTER.css)
  })

  it('reads a shorthand and its longhand as competing', () => {
    const outer = def('outer', '<main></main>', [['.p-2', 'padding:8px']])
    const nav = def('nav', part('a', 'p-2 md:px-4'), [
      ['.p-2', 'padding:8px'],
      ['.md\\:px-4', 'padding-inline:16px', WIDE],
    ])
    expect(cssAround(outer, [nav])).toContain(':not(')
  })

  it('reads strings, brackets and escapes in a stylesheet past their braces and commas', () => {
    const odd: [string, string, string?][] = [
      ['.a::before', 'content:"}{,"'],
      ['.\\[\\&\\>p\\]\\:x', 'background:url(data:image/svg+xml;{,})'],
      ...NAV_RULES,
    ]
    const nav = def('nav', `<nav>${part('aaaa', 'hidden md:flex')}</nav>`, odd)
    const outer = def('outer', '<main></main>', [...odd.slice(0, 2), ['.hidden', 'display:none']])
    const css = cssAround(outer, [nav])
    expect(css.match(/:not\(/g)).toHaveLength(1)
    expect(css.replace(/:not\(:where\(.*?\)\)\)/, '')).toBe(outer.css)
  })
})
