import { test, expect } from '@playwright/test'

const app = `http://127.0.0.1:${process.env.VELLUM_TEST_PORT || '5173'}/`
const svg = color => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="100%" height="100%" fill="${color}"/></svg>`

const chapterHtml = `<p>Before the post.</p>
<blockquote><p><b>[Post title] </b>Is this really a Mandrake?</p><p><b>[Post]</b> Photo of a battered red Mandrake.</p></blockquote>
<p>After the post.</p>
<p>The Mandrake roared and shook the clearing.</p>
<p>End of chapter.</p>`

const mockChapter = async (page, slug, html = chapterHtml) => {
    await page.route(`**/read/api/chapters?slug=${encodeURIComponent(slug)}`, route => route.fulfill({
        json: { slug, chapters: [{ n: 1, t: 'One' }], total: 1 },
    }))
    await page.route(`**/read/api/chapter?slug=${encodeURIComponent(slug)}&n=1`, route => route.fulfill({
        json: { n: 1, title: 'One', html },
    }))
    await page.route('**/read/api/series/**', route => route.fulfill({
        json: { key: `nf:${slug}`, nfSlug: slug, title: 'Gallery test' },
    }))
}

test('places key moments after the matched paragraph and gallery posts after their blockquote', async ({ page }) => {
    const slug = 'gallery-placement'
    await page.setViewportSize({ width: 390, height: 844 })
    await mockChapter(page, slug)
    await page.route('**/read/api/gallery?**', route => {
        const url = new URL(route.request().url())
        expect(url.searchParams.get('slug')).toBe(slug)
        expect(url.searchParams.get('chapter')).toBe('1')
        return route.fulfill({
            json: {
                slug, chapter: 1, items: [
                    {
                        id: 'roar', kind: 'moment', placement: 'after', anchor: 'The Mandrake roared and shook the clearing.',
                        caption: 'Physical silence spell.', createdAt: 2,
                        images: [{ url: '/read/api/gallery/image/roar.webp', width: 320, height: 180, alt: 'Roar' }],
                    },
                    {
                        id: 'mandrake-post', kind: 'post', placement: 'after-block',
                        anchor: '[Post title] Is this really a Mandrake?', caption: 'The gallery reacts.', createdAt: 1,
                        images: [
                            { url: '/read/api/gallery/image/one.webp', width: 320, height: 180, alt: 'Mandrake' },
                            { url: '/read/api/gallery/image/two.webp', width: 320, height: 180, alt: 'Battered Mandrake' },
                        ],
                    },
                ],
            },
        })
    })
    await page.route('**/read/api/gallery/image/**', route => route.fulfill({
        contentType: 'image/svg+xml', body: svg('#444'),
    }))

    await page.goto(`${app}#/read/${slug}/1`)
    await expect(page.locator('.ch-block .gallery-illust')).toHaveCount(2)
    await expect(page.locator('.ch-block .gallery-illust img')).toHaveCount(3)

    const placed = await page.evaluate(() => [...document.querySelectorAll('.ch-block .gallery-illust')].map(figure => {
        const prev = figure.previousElementSibling
        const img = figure.querySelector('img')
        const box = figure.getBoundingClientRect()
        const prose = document.querySelector('#reader-prose').getBoundingClientRect()
        return {
            id: figure.dataset.galleryId,
            kind: figure.dataset.kind,
            parent: figure.parentElement?.tagName,
            prevTag: prev?.tagName,
            prevText: (prev?.textContent || '').trim(),
            caption: figure.querySelector('figcaption')?.textContent,
            images: figure.querySelectorAll('img').length,
            src: img?.getAttribute('src'),
            insideWidth: box.left >= prose.left - 1 && box.right <= prose.right + 1,
        }
    }))
    expect(placed[0]).toMatchObject({
        id: 'mandrake-post', kind: 'post', parent: 'SECTION', prevTag: 'BLOCKQUOTE',
        caption: 'The gallery reacts.', images: 2, insideWidth: true,
    })
    expect(placed[0].prevText).toContain('[Post title] Is this really a Mandrake?')
    expect(placed[0].src).toContain('/read/api/gallery/image/one.webp')
    expect(placed[1]).toMatchObject({
        id: 'roar', kind: 'moment', parent: 'SECTION', prevTag: 'DIV',
        prevText: 'The Mandrake roared and shook the clearing.', caption: 'Physical silence spell.', images: 1, insideWidth: true,
    })
})

test('reopening a cached chapter fetches the gallery overlay again so new images appear immediately', async ({ page }) => {
    const slug = 'gallery-fresh-overlay'
    await mockChapter(page, slug)
    let calls = 0
    await page.route('**/read/api/gallery?**', route => {
        calls++
        const items = calls === 1 ? [] : [{
            id: 'late-add', kind: 'moment', placement: 'after', anchor: 'After the post.',
            caption: 'Added after the chapter was cached.', createdAt: 1,
            images: [{ url: '/read/api/gallery/image/late.webp', width: 320, height: 180, alt: 'Late addition' }],
        }]
        return route.fulfill({ json: { slug, chapter: 1, items } })
    })
    await page.route('**/read/api/gallery/image/**', route => route.fulfill({
        contentType: 'image/svg+xml', body: svg('#666'),
    }))

    await page.goto(`${app}#/read/${slug}/1`)
    await expect(page.locator('.ch-block')).toHaveCount(1)
    await expect(page.locator('.ch-block .gallery-illust')).toHaveCount(0)
    await page.evaluate(() => { location.hash = '#/' })
    await expect(page.locator('#reader')).not.toHaveClass(/active/)
    await page.evaluate(slug => { location.hash = `#/read/${slug}/1` }, slug)
    await expect(page.locator('.ch-block .gallery-illust')).toHaveCount(1)
    await expect(page.locator('.ch-block .gallery-illust figcaption')).toHaveText('Added after the chapter was cached.')
    expect(calls).toBe(2)
})

test('chapter still renders when the gallery endpoint is unavailable', async ({ page }) => {
    const slug = 'gallery-degraded'
    await mockChapter(page, slug, '<p>Chapter text survives without gallery data.</p>')
    await page.route('**/read/api/gallery?**', route => route.fulfill({
        status: 404, json: { error: { code: 'not_found', message: 'not found' } },
    }))
    await page.goto(`${app}#/read/${slug}/1`)
    await expect(page.locator('.ch-block')).toContainText('Chapter text survives without gallery data.')
    await expect(page.locator('.gallery-illust')).toHaveCount(0)
})
