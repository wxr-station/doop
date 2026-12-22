import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const SCREEN = '<!doctype html><html><body><h1>Screen</h1></body></html>'

/* Several frames picked by a drag over empty canvas change status together: from a right-click anywhere on one of
   them, and from the Inspector. */
describe.skipIf(!findBrowserPath())('the status of several frames', () => {
  const pages = pagePerTest()
  let page: Page
  let saves: { frame: string; status: string }[]
  beforeEach(async () => {
    saves = []
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    page.on('request', (request) => {
      const frame = /\/api\/frames\/(.+)\/approval$/.exec(new URL(request.url()).pathname)?.[1]
      if (frame) saves.push({ frame, status: JSON.parse(request.postData() ?? '{}').statusId })
    })
    await openCanvasPage(page, [
      { ...canvasFrame({ id: 'one', name: 'One', x: 0, y: 40, width: 200, height: 120 }), html: SCREEN },
      { ...canvasFrame({ id: 'two', name: 'Two', x: 280, y: 40, width: 200, height: 120 }), html: SCREEN },
      { ...canvasFrame({ id: 'locked', name: 'Locked', x: 280, y: 240, width: 200, height: 120 }), locked: true },
      { ...canvasFrame({ id: 'three', name: 'Three', x: 560, y: 40, width: 200, height: 120 }), html: SCREEN },
    ])
  })

  async function boxOf(name: string) {
    const box = await (await page.waitForSelector(`iframe[title="${name}"]`))!.boundingBox()
    return box!
  }
  async function centreOf(name: string) {
    const box = await boxOf(name)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  /** Drag over empty canvas from below-left of One to inside Two, touching the locked frame on the way. */
  async function marqueeOneAndTwo() {
    const one = await boxOf('One')
    const two = await centreOf('Two')
    const locked = await boxOf('Locked')
    await page.mouse.move(one.x + 10, locked.y + locked.height / 2)
    await page.mouse.down()
    await page.mouse.move(two.x, two.y, { steps: 5 })
    await page.mouse.up()
  }
  const selected = () =>
    page.$$eval('[data-row-key][aria-selected="true"]', (rows) =>
      rows.map((row) => row.getAttribute('data-row-key') ?? '').sort((a, b) => a.localeCompare(b)),
    )
  async function rightClick(name: string) {
    const at = await centreOf(name)
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await page.waitForSelector('[role="menu"]')
  }
  const menuItem = (label: string) => `::-p-xpath(//*[@role="menuitem"][starts-with(normalize-space(.), "${label}")])`

  it('changes from a right-click inside one of the marqueed frames', async () => {
    await marqueeOneAndTwo()
    expect(await selected()).toEqual(['one', 'two'])
    await rightClick('One')
    await page.click(menuItem('Set status of 2 frames'))
    await page.click('[role="menuitem"][data-status="approved"]')
    await expect
      .poll(() => saves)
      .toEqual([
        { frame: 'one', status: 'approved' },
        { frame: 'two', status: 'approved' },
      ])
    expect(await selected()).toEqual(['one', 'two'])
  })

  it('keeps the element menu for a frame outside the selection, which it selects alone', async () => {
    await marqueeOneAndTwo()
    await rightClick('Three')
    await page.waitForSelector(menuItem('Paste'))
    expect(await page.$(menuItem('Set status'))).toBeNull()
    expect(await selected()).toEqual(['three'])
  })

  it('changes from the Inspector, which says how many frames it acts on', async () => {
    const title = (name: string) => `div:has(iframe[title="${name}"]) > [data-frame-title]`
    /* a click on a name opens the Inspector, a ⇧-click on the second adds it */
    await page.click(title('One'))
    await page.waitForSelector('[role="combobox"][aria-label="Status"]')
    await page.keyboard.down('Shift')
    await page.click(title('Two'))
    await page.keyboard.up('Shift')
    await page.waitForSelector('::-p-text(Applies to all 2 selected frames.)')
    await page.click('[role="combobox"][aria-label="Set status of 2 frames"]')
    await page.click('::-p-xpath(//*[@role="option"][normalize-space(.)="Ready for review"])')
    await expect
      .poll(() => saves)
      .toEqual([
        { frame: 'one', status: 'review' },
        { frame: 'two', status: 'review' },
      ])
  })
})
