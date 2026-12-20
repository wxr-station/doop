import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { placeTokenBlock, tokensCss, type DesignToken } from '../shared/designTokens'
import { fixtureUrl, pagePerTest } from './browser'

/* What a capture of an app looked like on the canvas, against the app: a
   canvas's pixels, a pattern made at run time (a blob: URL) and the app's own
   value for a custom property the canvas also has as a token all went missing. */
describe.skipIf(!findBrowserPath())('design-sync pixels and values', () => {
  const pages = pagePerTest()

  const capture = async () => {
    const page = await pages.open()
    const upload = page.waitForRequest((request) => request.url().includes('/ingest/') && request.method() === 'POST')
    await page.goto(fixtureUrl('syncPixels.html'))
    await page.waitForFunction(() => 'doopSync' in window)
    await page.evaluate(() => (window as unknown as { doopSync: { capture(): void } }).doopSync.capture())
    const { html } = JSON.parse((await upload).postData()!) as { html: string }
    return { page, html }
  }

  it("carries the design's blob: URLs and canvas pixels as data, and nothing private", async () => {
    const { html } = await capture()
    expect(html).not.toMatch(/--hatch: url\(&quot;blob:/)
    /* the CSSOM writes this rule's background as empty longhands: it comes from the sheet's source */
    expect(html).toContain('background: var(--hatch)')
    expect(html).not.toMatch(/background-image: ;/)
    expect(html).toMatch(/--hatch: url\(&quot;data:image\/png;base64,/)
    expect(html).toMatch(/<canvas class="chart"[^>]*style="background-image:url\(&quot;data:image\/png;base64,/)
    /* a masked canvas stays empty, and the page's own media is not fetched */
    expect(html).toMatch(/<canvas class="signature" data-doop-mask="" width="40" height="20">/)
    expect(html).toMatch(/<audio class="clip" controls="" src="blob:/)
  })

  it("renders with the app's own values over a token of the same name", async () => {
    const { page, html } = await capture()
    const brand: DesignToken = {
      name: '--brand',
      type: 'color',
      value: '#ff4f00',
      order: 0,
      updatedAt: 0,
      updatedBy: 'test',
    }
    await page.setContent(placeTokenBlock(html, tokensCss([brand])))
    const seen = await page.evaluate(() => ({
      brand: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim(),
      pattern: getComputedStyle(document.querySelector('.hatched')!).backgroundImage,
      chart: getComputedStyle(document.querySelector('.chart')!).backgroundImage,
    }))
    expect(seen.brand).toBe('rgb(0, 128, 128)')
    expect(seen.pattern).toMatch(/^url\("data:image\/png;base64,/)
    expect(seen.chart).toMatch(/^url\("data:image\/png;base64,/)
  })
})

describe.skipIf(!findBrowserPath())('design-sync states', () => {
  const pages = pagePerTest()

  it('captures a state of a screen as a page of its own', async () => {
    const page = await pages.open()
    await page.goto(fixtureUrl('syncPixels.html'))
    await page.waitForFunction(() => 'doopSync' in window)
    const upload = page.waitForRequest((request) => request.url().includes('/ingest/') && request.method() === 'POST')
    await page.evaluate(() =>
      (window as unknown as { doopSync: { capture(o: { state: string }): void } }).doopSync.capture({
        state: 'checkout step',
      }),
    )
    const { page: key } = JSON.parse((await upload).postData()!) as { page: string }
    expect(key).toMatch(/#checkout-step$/)
  })
})
