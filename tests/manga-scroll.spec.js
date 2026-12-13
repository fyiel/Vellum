import { test, expect } from '@playwright/test'

const app = `http://127.0.0.1:${process.env.VELLUM_TEST_PORT || '5173'}/`

test.setTimeout(60_000)

test.beforeEach(async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() !== 'error') return
    if (message.text().startsWith('Failed to load resource')) return
    errors.push(message.text())
  })
  await page.goto(app)
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  page._vellumErrors = errors
})

test.afterEach(async ({ page }) => expect(page._vellumErrors).toEqual([]))

const poster = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="600" height="900"%3E%3Crect width="100%25" height="100%25" fill="%231d1f25"/%3E%3C/svg%3E'

const pageRows = (pageNumber, count = 3) => Array.from({ length: count }, (_, index) => ({
  key: `mf:scroll-${pageNumber}-${index + 1}`, kind: 'manga', format: 'manga', title: `Scroll ${pageNumber} row ${index + 1}`, cover: poster,
}))

test('paged manga progress avoids reparsing the update ledger for every page', async ({ page }) => {
  const key = 'mf:progress-perf'
  const chapters = Array.from({ length: 600 }, (_, i) => ({ id: `chapter-${i + 1}`, number: i + 1 }))
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manga', title: 'Progress Manga' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapter: chapters[0], pages: Array.from({ length: 40 }, (_, i) => ({
      url: `/read/api/manga/image?key=mf%3Aprogress-perf&id=chapter-1&page=${i}`, width: 800, height: 1200,
    })) }),
  }))
  await page.route('**/read/api/manga/image?**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"/>',
  }))
  await page.evaluate(() => {
    const ledger = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [
      `mf:followed-${i}`,
      { read: true, seenIds: Array.from({ length: 500 }, (_, j) => `chapter-${j}`) },
    ]))
    localStorage.setItem('vellum:updates', JSON.stringify(ledger))
  })

  await page.goto(`${app}#/manga/read/mf%3Aprogress-perf/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  const result = await page.evaluate(k => {
    const original = Storage.prototype.getItem
    let ledgerReads = 0
    Storage.prototype.getItem = function (storageKey) {
      if (storageKey === 'vellum:updates') ledgerReads++
      return original.call(this, storageKey)
    }
    const start = performance.now()
    try {
      for (let i = 0; i < 30; i++) document.querySelector('#mr-next').click()
    } finally {
      Storage.prototype.getItem = original
    }
    return {
      ledgerReads,
      durationMs: performance.now() - start,
      position: JSON.parse(localStorage.getItem(`vellum:pos:${k}`)),
      entry: JSON.parse(localStorage.getItem('vellum:lib'))[0],
      read: JSON.parse(localStorage.getItem(`vellum:read:${k}`)),
      tracked: JSON.parse(localStorage.getItem('vellum:updates'))[k]?.seenIds?.length,
    }
  }, key)
  console.log(`30 paged manga turns: ${result.durationMs.toFixed(1)}ms; update ledger reads: ${result.ledgerReads}`)
  expect(result.ledgerReads).toBe(0)
  expect(result.position).toMatchObject({ id: 'chapter-1', page: 30 })
  expect(result.entry).toMatchObject({ lastId: 'chapter-1', lastPage: 31, pageCount: 40, readCount: 1, total: 600 })
  expect(result.entry.chapterIds).toHaveLength(600)
  expect(result.read).toContain('chapter-1')
  expect(result.tracked).toBe(600)
})

test('switching manga reading modes preserves the page after a rapid scroll', async ({ page }) => {
  const key = 'mf:scroll-position'
  const chapter = { id: 'chapter-1', number: 1 }
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Position Manga' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters: [chapter], partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapter, pages: Array.from({ length: 30 }, (_, index) => ({
      url: `/read/api/manga/image?key=mf%3Ascroll-position&id=chapter-1&page=${index}`,
      width: 900,
      height: 1200,
    })) }),
  }))
  await page.route('**/read/api/manga/image?**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"/>',
  }))

  await page.goto(`${app}#/manga/read/mf%3Ascroll-position/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const result = await page.evaluate(key => {
    const target = document.querySelector('.manga-page[data-page="14"]')
    window.scrollTo(0, target.offsetTop + target.offsetHeight / 2 - innerHeight / 2)
    const centered = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.manga-page')?.dataset.page
    const mode = document.querySelector('#mr-mode')
    mode.value = 'paged'
    mode.dispatchEvent(new Event('change', { bubbles: true }))
    return {
      centered,
      saved: JSON.parse(localStorage.getItem(`vellum:pos:${key}`)),
      displayed: document.querySelector('#mr-pos').textContent,
    }
  }, key)
  expect(result.centered).toBe('14')
  expect(result.saved).toMatchObject({ id: chapter.id, page: 14 })
  expect(result.displayed).toBe('Page 15 / 30')
})

test('endlessly scrolls the manga shelf with no load-more button', async ({ page }) => {
  // a full grid keeps the bottom sentinel out of its 800px reveal margin, so the
  // page-2 load is driven by the explicit scroll and cannot auto-fire early
  const perPage = 48
  await page.route('**/read/api/manga/discover?**', route => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get('page'))
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      page: pageNumber, results: pageRows(pageNumber, perPage), hasMore: pageNumber === 1,
    }) })
  })

  await page.locator('[data-nav="manga"]').click()
  await expect(page.locator('#mlist .manga-card')).toHaveCount(perPage)
  await expect(page.locator('#mlist')).toContainText('Scroll 1 row 1')
  await page.locator('#mscroll').evaluate(element => {
    element.scrollTop = element.scrollHeight
    element.dispatchEvent(new Event('scroll'))
  })
  await expect(page.locator('#mlist .manga-card')).toHaveCount(perPage * 2)
  await expect(page.locator('#mlist')).toContainText('Scroll 2 row 1')
  await expect(page.locator('#mmore')).toBeHidden()
})

test('trims old manga shelf cards without replacing the visible cards or moving the scroll anchor', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 })
  const perPage = 48
  await page.route('**/read/api/manga/discover?**', route => {
    const n = Number(new URL(route.request().url()).searchParams.get('page'))
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      page: n, results: pageRows(n, perPage), hasMore: n < 4,
    }) })
  })

  await page.goto(`${app}#/manga`)
  const cards = page.locator('#mlist .manga-card')
  await expect(cards).toHaveCount(perPage)
  for (const n of [2, 3]) {
    await page.locator('#mmore').dispatchEvent('click')
    await expect(cards).toHaveCount(n * perPage)
  }

  await cards.nth(100).focus()
  const before = await page.evaluate(() => {
    const list = document.querySelector('#mlist')
    const pinned = list.querySelectorAll('.manga-card')[100]
    let removed = 0
    new MutationObserver(records => {
      for (const record of records) removed += [...record.removedNodes].filter(node => node.matches?.('.manga-card')).length
    }).observe(list, { childList: true })
    window.prunedShelf = { pinned, removed: () => removed }
    return pinned.getBoundingClientRect().top
  })

  await page.locator('#mmore').dispatchEvent('click')
  await expect(cards).toHaveCount(4 * perPage - 60)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const after = await page.evaluate(() => ({
    keptPinned: window.prunedShelf.pinned === document.querySelectorAll('#mlist .manga-card')[40],
    retainedFocus: document.activeElement === window.prunedShelf.pinned,
    removedCards: window.prunedShelf.removed(),
    top: window.prunedShelf.pinned.getBoundingClientRect().top,
  }))
  expect(after.keptPinned).toBe(true)
  expect(after.retainedFocus).toBe(true)
  expect(after.removedCards).toBe(60)
  expect(Math.abs(after.top - before)).toBeLessThanOrEqual(3)
  await expect(cards.first()).toHaveAttribute('data-key', 'mf:scroll-2-13')
})

test('keeps the same page in view when old chapters are trimmed', async ({ page }) => {
  const key = 'mf:trimmer'
  const chapters = [1, 2, 3].map(number => ({ id: `chapter-${number}`, number, title: `Chapter ${number}`, language: 'en' }))
  const pagesPerChapter = 60
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Trimmer' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        key,
        chapter: chapters.find(chapter => chapter.id === id),
        pages: Array.from({ length: pagesPerChapter }, (_, index) => ({
          url: `/read/api/manga/image?key=mf%3Atrimmer&id=${id}&page=${index}`,
          width: 900,
          height: 1200,
        })),
      }),
    })
  })
  await page.route('**/read/api/manga/image?**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="100%" height="100%" fill="#171717"/></svg>',
  }))

  const centeredPage = () => page.evaluate(() => {
    const mid = window.innerHeight / 2
    for (const figure of document.querySelectorAll('.manga-page')) {
      const rect = figure.getBoundingClientRect()
      if (rect.top <= mid && rect.bottom >= mid) return figure.dataset.page
    }
    return null
  })
  const stream = () => page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight)
    window.dispatchEvent(new Event('scroll'))
  })

  await page.goto(`${app}#/manga/read/mf%3Atrimmer/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('#mr-pages .manga-page')).toHaveCount(pagesPerChapter)
  // let the restore-scroll rAF pair settle before driving scrolls (same race as below)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

  await stream()
  await expect(page.locator('#mr-title')).toContainText('Ch. 2')
  // bottom of chapter 2: its last page (global data-page 119) is centered when the
  // chapter-3 stream lands and wipes chapter 1 from the DOM
  await stream()
  await expect(page.locator('#mr-title')).toContainText('Ch. 3')
  await expect(page.locator('.mr-chapter-divider')).toHaveCount(1)
  await expect.poll(centeredPage).toBe('119')
})

test('does not wipe the chapter being read when a slow stream lands', async ({ page }) => {
  const key = 'mf:guard'
  const chapters = [1, 2, 3].map(number => ({ id: `chapter-${number}`, number, title: `Chapter ${number}`, language: 'en' }))
  const pagesPerChapter = 60
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Guard' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', async route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    // chapter 3 arrives slowly so the reader can scroll back into chapter 1 first
    if (id === 'chapter-3') await new Promise(resolve => setTimeout(resolve, 400))
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        key,
        chapter: chapters.find(chapter => chapter.id === id),
        pages: Array.from({ length: pagesPerChapter }, (_, index) => ({
          url: `/read/api/manga/image?key=mf%3Aguard&id=${id}&page=${index}`,
          width: 900,
          height: 1200,
        })),
      }),
    })
  })
  await page.route('**/read/api/manga/image?**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="100%" height="100%" fill="#171717"/></svg>',
  }))

  const centeredPage = () => page.evaluate(() => {
    const mid = window.innerHeight / 2
    for (const figure of document.querySelectorAll('.manga-page')) {
      const rect = figure.getBoundingClientRect()
      if (rect.top <= mid && rect.bottom >= mid) return figure.dataset.page
    }
    return null
  })
  const stream = () => page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight)
    window.dispatchEvent(new Event('scroll'))
  })

  await page.goto(`${app}#/manga/read/mf%3Aguard/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

  await stream()
  await expect(page.locator('#mr-title')).toContainText('Ch. 2')
  // bottom of chapter 2 starts the chapter-3 fetch; the reader goes back to the
  // top of chapter 1 while it is in flight (scrolling away in the same task would
  // skip the IntersectionObserver frame that starts the fetch)
  const fetching3 = page.waitForRequest(request =>
    request.url().includes('/read/api/manga/chapter?') && request.url().includes('id=chapter-3'))
  await stream()
  await fetching3
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    window.dispatchEvent(new Event('scroll'))
  })
  await expect(page.locator('#mr-title')).toContainText('Ch. 3')
  // the trim must skip the chapter under the reader's eyes: both dividers stay
  // and the viewport is still on chapter 1's first page
  await expect(page.locator('.mr-chapter-divider')).toHaveCount(2)
  await expect.poll(centeredPage).toBe('0')
})

test('streams across manga chapter boundaries without navigating', async ({ page }) => {
  const key = 'mf:streamer'
  const chapters = [1, 2, 3].map(number => ({ id: `chapter-${number}`, number, title: `Chapter ${number}`, language: 'en' }))
  const pagesPerChapter = 60
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Streamer' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        key,
        chapter: chapters.find(chapter => chapter.id === id),
        pages: Array.from({ length: pagesPerChapter }, (_, index) => ({
          url: `/read/api/manga/image?key=mf%3Astreamer&id=${id}&page=${index}`,
          width: 900,
          height: 1200,
        })),
      }),
    })
  })
  await page.route('**/read/api/manga/image?**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="100%" height="100%" fill="#171717"/></svg>',
  }))

  await page.goto(`${app}#/manga/read/mf%3Astreamer/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('#mr-pos')).toHaveText('Page 1 / 60')
  await expect(page.locator('#mr-pages .manga-page')).toHaveCount(pagesPerChapter)
  await expect(page.locator('#mr-title')).toContainText('Ch. 1')

  // the reader restores the scroll position one rAF pair after render; streaming
  // from the bottom would race that pending scroll, so wait for it to settle first
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const stream = () => page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight)
    window.dispatchEvent(new Event('scroll'))
  })
  // streaming is scroll-driven: each bottom scroll streams the next chapter, and
  // the DOM stays bounded at the current chapter plus one behind (2 * 60 pages)
  await stream()
  await expect(page.locator('#mr-title')).toContainText('Ch. 2')
  await expect(page.locator('#mr-pages .manga-page')).toHaveCount(pagesPerChapter * 2)
  await stream()
  await expect(page.locator('#mr-title')).toContainText('Ch. 3')
  await expect(page).toHaveURL(/chapter-3$/)
  await expect(page.locator('#mr-pages .manga-page')).toHaveCount(pagesPerChapter * 2)
  await expect(page.locator('.mr-chapter-divider')).toHaveCount(1)
  await expect(page.locator('.mr-chapter-divider')).toContainText('Ch. 3')
  await expect(page.locator('#mr-pages .manga-page').first()).toHaveAttribute('data-page', '60')
  await expect.poll(() => page.evaluate(k => JSON.parse(localStorage.getItem(`vellum:read:${k}`))?.includes('chapter-1'), key)).toBe(true)
  await expect.poll(() => page.evaluate(k => JSON.parse(localStorage.getItem(`vellum:read:${k}`))?.includes('chapter-2'), key)).toBe(true)
})

test.describe('manga touch device', () => {
  test.use({ hasTouch: true })

  test('defers chapter trimming until the gesture and its momentum settle', async ({ page, context }) => {
    const key = 'mf:touch-trim'
    const chapters = [1, 2, 3, 4].map(number => ({ id: `chapter-${number}`, number, title: `Chapter ${number}`, language: 'en' }))
    const pagesPerChapter = 30
    const errors = []
    page.on('pageerror', error => errors.push(error.message))

    await page.route('**/read/api/manga/series/**', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Touch Trimmer' }),
    }))
    await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
    }))
    await page.route('**/read/api/manga/chapter?**', route => {
      const id = new URL(route.request().url()).searchParams.get('id')
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          key,
          chapter: chapters.find(chapter => chapter.id === id),
          pages: Array.from({ length: pagesPerChapter }, (_, index) => ({
            url: `/read/api/manga/image?key=mf%3Atouch-trim&id=${id}&page=${index}`,
            width: 900,
            height: 1200,
          })),
        }),
      })
    })
    await page.route('**/read/api/manga/image?**', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="100%" height="100%" fill="#171717"/></svg>',
    }))

    const count = () => page.evaluate(() => ({
      dividers: document.querySelectorAll('.mr-chapter-divider').length,
      pages: document.querySelectorAll('.manga-page').length,
      centered: (() => {
        const mid = window.innerHeight / 2
        for (const figure of document.querySelectorAll('.manga-page')) {
          const rect = figure.getBoundingClientRect()
          if (rect.top <= mid && rect.bottom >= mid) return figure.dataset.page
        }
        return null
      })(),
    }))
    const stream = () => page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight)
      window.dispatchEvent(new Event('scroll'))
    })

    await page.goto(`${app}#/manga/read/mf%3Atouch-trim/chapter-1`)
    await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 600 }] })

    // stream two more chapters while the finger stays down. the oldest chapter is
    // now more than a viewport above, so a trim would fire here on the old code
    await stream()
    await expect(page.locator('#mr-title')).toContainText('Ch. 2')
    await stream()
    await expect(page.locator('#mr-title')).toContainText('Ch. 3')
    const held = await count()
    expect(held.dividers).toBe(2)
    expect(held.pages).toBe(pagesPerChapter * 3)
    await page.waitForTimeout(700)
    expect(await count(), 'the reader trimmed while the finger was still down').toMatchObject({ dividers: 2, pages: pagesPerChapter * 3 })

    // lift off and keep the scroll events coming, the way iOS momentum does. the
    // trim has to wait for the last one, not clamp halfway through the gesture
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const momentum = await page.evaluate(async () => {
      for (let i = 0; i < 30; i++) {
        window.scrollBy(0, 30)
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const mid = window.innerHeight / 2
      const centered = [...document.querySelectorAll('.manga-page')].find(figure => {
        const rect = figure.getBoundingClientRect()
        return rect.top <= mid && rect.bottom >= mid
      })?.dataset.page ?? null
      return { dividers: document.querySelectorAll('.mr-chapter-divider').length, centered }
    })
    expect(momentum.dividers, 'the reader trimmed during momentum').toBe(2)

    await expect.poll(async () => (await count()).dividers).toBe(1)
    const settled = await count()
    expect(settled.centered).toBe(momentum.centered)
    expect(settled.pages).toBe(pagesPerChapter * 2)
    expect(errors).toEqual([])
  })
})

test('retries a failed page from a previously streamed manga chapter', async ({ page }) => {
  const key = 'mf:retry-stream'
  const chapters = [1, 2].map(number => ({ id: `chapter-${number}`, number, language: 'en' }))
  const pagesPerChapter = 60
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Retry Stream' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        key, chapter: chapters.find(chapter => chapter.id === id),
        pages: Array.from({ length: pagesPerChapter }, (_, index) => ({
          url: `/read/api/manga/image?key=mf%3Aretry-stream&id=${id}&page=${index}`,
          width: 900, height: 1200,
        })),
      }),
    })
  })
  let allowImage = false
  await page.route('**/read/api/manga/image?**', route => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('id') === 'chapter-1' && url.searchParams.get('page') === '59' && !allowImage) {
      return route.fulfill({ status: 503, body: '' })
    }
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"/>',
    })
  })

  await page.goto(`${app}#/manga/read/mf%3Aretry-stream/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight)
    window.dispatchEvent(new Event('scroll'))
  })
  await expect(page.locator('#mr-title')).toContainText('Ch. 2')
  const failedPage = page.locator('#mr-pages .manga-page[data-page="59"]')
  await expect(failedPage).toHaveClass(/failed/)

  allowImage = true
  await failedPage.locator('[data-page-retry]').click()
  await expect(failedPage).toHaveClass(/loaded/)
  await expect(failedPage.locator('img')).toHaveAttribute('src', /id=chapter-1.*page=59.*_retry=/)
  await expect(page.locator('#mr-pages .manga-page[data-page="119"] img')).not.toHaveAttribute('src', /_retry=/)
})

test('automatically retries a transient manga page failure', async ({ page }) => {
  const key = 'mf:auto-retry'
  const chapter = { id: 'chapter-1', number: 1, language: 'en' }
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Auto Retry' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters: [chapter], partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      key, chapter,
      pages: [{ url: `/read/api/manga/image?key=mf%3Aauto-retry&id=chapter-1&page=0`, width: 900, height: 1200 }],
    }),
  }))
  await page.route('**/read/api/manga/image?**', route => {
    const url = new URL(route.request().url())
    // Only the cache-busted automatic retry may succeed.
    if (url.searchParams.get('page') === '0' && !url.searchParams.has('_retry')) {
      return route.fulfill({ status: 503, body: '' })
    }
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"/>',
    })
  })

  await page.goto(`${app}#/manga/read/mf%3Aauto-retry/chapter-1`)
  const figure = page.locator('#mr-pages .manga-page[data-page="0"]')
  await expect(figure.locator('img')).toHaveAttribute('src', /_retry=/, { timeout: 10_000 })
  await expect.poll(() => figure.locator('img').evaluate(image => image.naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0)
  await expect(figure).toHaveClass(/loaded/)
})

test('a failed next-chapter stream reports the error and can retry in place', async ({ page }) => {
  const key = 'mf:stream-recovery'
  const chapters = [1, 2].map(number => ({ id: `chapter-${number}`, number, language: 'en' }))
  const pagesPerChapter = 12
  let allowNext = false
  let failedRequests = 0
  await page.route('**/read/api/manga/series/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, kind: 'manga', format: 'manhwa', title: 'Recovery' }),
  }))
  await page.route('**/read/api/manga/chapters?**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ key, chapters, partial: false, errors: [] }),
  }))
  await page.route('**/read/api/manga/chapter?**', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    if (id === 'chapter-2' && !allowNext) {
      failedRequests++
      return route.fulfill({ status: 503, body: 'Unavailable' })
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        key, chapter: chapters.find(chapter => chapter.id === id),
        pages: Array.from({ length: pagesPerChapter }, (_, index) => ({
          url: `/read/api/manga/image?key=mf%3Astream-recovery&id=${id}&page=${index}`,
          width: 900, height: 1200,
        })),
      }),
    })
  })
  await page.route('**/read/api/manga/image?**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"/>',
  }))

  await page.goto(`${app}#/manga/read/mf%3Astream-recovery/chapter-1`)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight)
    window.dispatchEvent(new Event('scroll'))
  })
  const error = page.locator('#mr-stream-error')
  await expect(error).toContainText('Couldn’t load the next chapter')
  expect(failedRequests).toBeGreaterThanOrEqual(2)
  await expect(page).toHaveURL(/chapter-1$/)
  await expect(page.locator('#mr-pages .manga-page')).toHaveCount(pagesPerChapter)

  // Once a stream fails, incidental scroll events must not retry a down provider.
  const attempts = failedRequests
  await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight)
    window.dispatchEvent(new Event('scroll'))
  })
  await page.waitForTimeout(350)
  expect(failedRequests).toBe(attempts)
  await expect(error).toBeVisible()

  allowNext = true
  await error.getByRole('button', { name: 'Retry next chapter' }).click()
  await expect(page.locator('#mr-title')).toContainText('Ch. 2')
  await expect(error).toHaveCount(0)
  await expect(page).toHaveURL(/chapter-2$/)
  await expect(page.locator('#mr-pages .manga-page')).toHaveCount(pagesPerChapter * 2)
  await expect(page.locator('#mreader')).toHaveAttribute('data-state', 'ready')
})
