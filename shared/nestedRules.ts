import { DOOP_ATTR } from './doopAttrs.ts'

/**
 * The rules a component shares with one nested in it. A component's stylesheet follows those of
 * the components in it (`componentClosure`) and weighs the same, so that its rules for a part it
 * holds win. But its `.hidden`, there for an element of its own, would then also undo the
 * `md:flex` of a nested `hidden md:flex`. So where a nested component has the very rule, and its
 * own stylesheet goes on to say something else about the element, the outer rule skips that
 * element. Slot content, a class given to the instance or one of its parts, and a root drawn as
 * captured are not the nested template's, and stay the outer component's to style.
 *
 * Worked out when a frame is composed, from the definitions as they are, so nothing of it is
 * stored. At string level, no parser: the browser composes too. It reads the CSS as
 * shared/componentCss.ts writes it (`scopeSelector`) and templates as parse5 serializes them; what
 * is in another form is left as it is.
 */

/** What this reads of a definition. */
export interface StyledDef {
  id: string
  template: string
  css: string
}

/** A rule on one element alone (`.hidden`, `.btn:hover`), scoped to its component. */
interface BareRule {
  /** the selector, with the groups (`@media …`) it is under */
  key: string
  classes: string[]
  body: string
  /** what its declarations are about: two rules with none in common never compete */
  subjects: ReadonlySet<string>
  /** where in the stylesheet a condition on the element goes */
  at: number
}

/** An element of a template that has classes. */
interface TemplateElement {
  classes: ReadonlySet<string>
  isRoot: boolean
  part: string | undefined
}

interface ReadDef {
  css: string
  template: string
  rules: BareRule[]
  /** by key, the place in `rules` */
  places: ReadonlyMap<string, number>
  elements: TemplateElement[]
}

const QUOTED = /\\[^]|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'/y
const GROUP = /^@(?:media|supports|container|layer)\b/i
const ESCAPE = String.raw`\\(?:[0-9a-fA-F]{1,6}[ \t\n\r\f]?|[^\n0-9a-fA-F])`
/* classes, then at most pseudo-classes and attributes: nothing that names another element */
const BARE = new RegExp(String.raw`^((?:\.(?:[\w\u0080-\uffff-]|${ESCAPE})+)+)(?:[:[][^\s>+~,]*)?$`)
const CLASS_NAME = new RegExp(String.raw`\.((?:[\w\u0080-\uffff-]|${ESCAPE})+)`, 'g')
const TAG = /<[a-z][\w:-]*((?:\s+[^\s=>"]+(?:="[^"]*")?)*)\s*\/?>/gi

/** Where the first of `stops` outside strings, escapes and brackets is, else the end. */
function findOutside(text: string, stops: string, from: number, until = text.length): number {
  let depth = 0
  for (let at = from; at < until; at++) {
    const char = text[at]!
    if (char === '\\' || char === '"' || char === "'") {
      QUOTED.lastIndex = at
      at += (QUOTED.exec(text)?.[0].length ?? 1) - 1
    } else if (!depth && stops.includes(char)) return at
    else if (char === '(' || char === '[') depth++
    else if ((char === ')' || char === ']') && depth) depth--
  }
  return until
}

/** Where the block opened at `open` closes. */
function closeOf(css: string, open: number): number {
  let depth = 1
  for (let at = findOutside(css, '{}', open + 1); at < css.length; at = findOutside(css, '{}', at + 1)) {
    depth += css[at] === '{' ? 1 : -1
    if (!depth) return at
  }
  return css.length
}

const unescaped = (name: string) =>
  name.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|([^]))/g, (_escape, hex?: string, char?: string) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : (char ?? ''),
  )

/* properties that set the same thing under another first word */
const SUBJECTS: Record<string, string> = {
  row: 'gap',
  column: 'gap',
  columns: 'gap',
  top: 'inset',
  right: 'inset',
  bottom: 'inset',
  left: 'inset',
  align: 'place',
  justify: 'place',
  line: 'font',
}

/** What a rule's declarations are about, by the first word of each property: coarse, so that a
 *  shorthand and its longhands (`padding`, `padding-inline`) are about the same. */
function subjectsOf(body: string): Set<string> {
  const subjects = new Set<string>()
  for (const match of body.matchAll(/(?:^|[;{])\s*(--[\w-]+|-?[a-z][\w-]*)\s*:/gi)) {
    const name = match[1]!.toLowerCase()
    const word = name.startsWith('--') ? name : name.replace(/^-[a-z]+-/, '').split('-')[0]!
    subjects.add(SUBJECTS[word] ?? word)
  }
  return subjects
}

function bareRulesOf({ id, css }: StyledDef): BareRule[] {
  const scope = `:where([${DOOP_ATTR.instance}="${id}"]) `
  if (!css.includes(scope)) return []
  const rules: BareRule[] = []
  const read = (from: number, until: number, groups: string) => {
    for (let start = from; start < until;) {
      const open = findOutside(css, '{;', start, until)
      if (open >= until) return
      if (css[open] === ';') {
        start = open + 1
        continue
      }
      const close = Math.min(closeOf(css, open), until)
      const prelude = css.slice(start, open).trim()
      if (GROUP.test(prelude)) read(open + 1, close, `${groups}${prelude}\u0000`)
      else if (!prelude.startsWith('@')) {
        const body = css.slice(open + 1, close).trim()
        for (let item = start; item < open;) {
          const end = findOutside(css, ',', item, open)
          const text = css.slice(item, end)
          const selector = text.trim()
          const names = selector.startsWith(scope) ? BARE.exec(selector.slice(scope.length))?.[1] : undefined
          if (names)
            rules.push({
              key: `${groups}${selector.slice(scope.length)}`,
              classes: [...names.matchAll(CLASS_NAME)].map((match) => unescaped(match[1]!)),
              body,
              subjects: subjectsOf(body),
              at: item + text.indexOf(scope) + scope.length + names.length,
            })
          item = end + 1
        }
      }
      start = close + 1
    }
  }
  read(0, css.length, '')
  return rules
}

const attributeIn = (attributes: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1]

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' }

function elementsOf(template: string): TemplateElement[] {
  const elements: TemplateElement[] = []
  let isRoot = true
  for (const [, attributes = ''] of template.matchAll(TAG)) {
    const names = attributeIn(attributes, 'class')?.replace(/&(?:amp|lt|gt|quot);/g, (entity) => ENTITIES[entity]!)
    const part = attributeIn(attributes, DOOP_ATTR.part)
    if (names && (isRoot || part)) elements.push({ classes: new Set(names.split(/\s+/)), isRoot, part })
    isRoot = false
  }
  return elements
}

/* a definition is replaced, never changed in place; the texts are compared all the same */
const known = new WeakMap<StyledDef, ReadDef>()

function readDef(def: StyledDef): ReadDef {
  const seen = known.get(def)
  if (seen && seen.css === def.css && seen.template === def.template) return seen
  const rules = bareRulesOf(def)
  const read: ReadDef = {
    css: def.css,
    template: def.template,
    rules,
    places: new Map(rules.map((rule, place) => [rule.key, place])),
    elements: rules.length ? elementsOf(def.template) : [],
  }
  known.set(def, read)
  return read
}

/** The elements of `nested` this rule of the component around it leaves alone, as selectors. */
function skippedIn(rule: BareRule, scope: string, nested: StyledDef): string[] {
  const { rules, places, elements } = readDef(nested)
  const place = places.get(rule.key)
  if (place === undefined) return []
  const wears = (element: TemplateElement, classes: string[]) => classes.every((name) => element.classes.has(name))
  const differs = rules[place]!.body !== rule.body
  const competes = (other: BareRule) => [...other.subjects].some((subject) => rule.subjects.has(subject))
  const skipped = elements.filter(
    (element) =>
      wears(element, rule.classes) &&
      (differs || rules.some((other, at) => at > place && wears(element, other.classes) && competes(other))),
  )
  if (!skipped.length) return []
  const instance = `${scope} [${DOOP_ATTR.instance}="${nested.id}"]`
  const parts = skipped.filter((element) => !element.isRoot).map(({ part }) => `[${DOOP_ATTR.part}="${part}"]`)
  return [
    ...(skipped.some((element) => element.isRoot) ? [`${instance}:not([${DOOP_ATTR.overrides}*='"captured"'])`] : []),
    ...(parts.length ? [`${instance} :is(${parts.join(', ')})`] : []),
  ]
}

interface Around {
  def: ReadDef
  nested: ReadDef[]
  css: string
}

/* the last answer for each definition: a frame is composed again for every chunk streamed into it */
const answers = new WeakMap<StyledDef, Around>()

/** A component's stylesheet for a frame that also holds the components nested in it. */
export function cssAround(def: StyledDef, nested: readonly StyledDef[]): string {
  if (!nested.length) return def.css
  const read = readDef(def)
  if (!read.rules.length) return def.css
  const reads = nested.map(readDef)
  const last = answers.get(def)
  if (last?.def === read && last.nested.length === reads.length && last.nested.every((one, at) => one === reads[at]))
    return last.css
  const scope = `[${DOOP_ATTR.instance}="${def.id}"]`
  let css = ''
  let from = 0
  for (const rule of read.rules) {
    const skipped = nested.flatMap((other) => skippedIn(rule, scope, other))
    if (!skipped.length) continue
    css += `${def.css.slice(from, rule.at)}:not(:where(${skipped.join(', ')}))`
    from = rule.at
  }
  css += def.css.slice(from)
  answers.set(def, { def: read, nested: reads, css })
  return css
}
