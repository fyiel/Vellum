import { apiGet } from './http.js'
import { cached } from './cache.js'

const enc = encodeURIComponent
const MIN = 60 * 1000
const HOUR = 60 * MIN

// canonical key form, the api accepts both but the cache key must not depend on the caller
export const seriesKey = key => (key || '').includes(':') ? key : `nf:${key || ''}`

const hasResults = d => Array.isArray(d?.results) && d.results.length > 0
const requireValue = (promise, accept, message) => promise.then(value => {
    if (!accept(value)) throw new Error(message)
    return value
})

export const searchNovels = (q, { signal, sources = [], genres, tags, status, minRating, length, sort, order } = {}) => {
    const selected = [...new Set(sources)].sort()
    const qs = discoverQuery({ q: q.trim(), progressive: 1, sources: selected, genres, tags, status, minRating, length, sort, order })
    // Lunox and Kat answer through slow WordPress endpoints, give them room when a reader picked them
    const timeoutMs = selected.includes('lx') || selected.includes('lunox')
        || selected.includes('kat') || selected.includes('katreadingcafe') ? 30_000 : 8_000
    return cached(`search:instant3:${qs}`, MIN,
        () => apiGet(`/read/api/search?${qs}`, { signal, timeoutMs }),
        { signal, swr: false, accept: data => hasResults(data) && !data.pending })
}

export const getSeries = (key, { signal } = {}) => {
    const valid = d => typeof d?.title === 'string' && d.title.trim().length > 0
    const accept = d => valid(d) && !d.metadataPending
    return cached(`series:nu6:${key}`, 6 * HOUR, () => requireValue(apiGet(`/read/api/series/${enc(key)}`, { signal, timeoutMs: key.startsWith('rb:') || key.startsWith('kat:') ? 65_000 : key.startsWith('lx:') ? 85_000 : 25_000 }), valid, 'series unavailable'), { accept, signal })
}

export const getChapters = (slug, { signal, fresh = false } = {}) => {
    const valid = d => Array.isArray(d?.chapters)
        && d.chapters.length > 0
        && d.chapters.every(c => Number.isFinite(c?.n))
        && (d.total == null || (Number.isInteger(d.total) && d.total === d.chapters.length))
    const ranobes = slug.startsWith('rb:')
    const lunox = slug.startsWith('lx:')
    const kat = slug.startsWith('kat:')
    const accept = d => valid(d) && (d.expectedTotal == null || d.expectedTotal <= d.chapters.length)
    return cached(`chapters:${ranobes ? 'rb2:' : ''}${slug}`, 30 * MIN, () => requireValue(apiGet(`/read/api/chapters?slug=${enc(slug)}`, { signal, ...(ranobes ? { timeoutMs: 25_000 } : lunox ? { timeoutMs: 85_000 } : kat ? { timeoutMs: 65_000 } : {}) }), valid, 'chapter list unavailable'), { accept, signal, fresh })
}

export const getChapter = (slug, n, { signal } = {}) => {
    const accept = d => typeof d?.html === 'string' && d.html.trim().length > 0
    return cached(`chapter:${slug}:${n}`, 24 * HOUR, () => requireValue(apiGet(`/read/api/chapter?slug=${enc(slug)}&n=${n}`, { signal, ...(slug.startsWith('rb:') || slug.startsWith('kat:') ? { timeoutMs: 65_000 } : slug.startsWith('lx:') ? { timeoutMs: 85_000 } : {}) }), accept, 'chapter unavailable'), { accept, signal })
}

// Illustrations are intentionally not cached with the chapter: an image agent can add
// one at any time and the next chapter load should pick it up immediately.
export const getChapterGallery = (slug, n, { signal } = {}) =>
    apiGet(`/read/api/gallery?slug=${enc(slug)}&chapter=${enc(n)}`, { signal, timeoutMs: 8_000, retry: false })

export const prefetchChapter = (slug, n, opts) => { getChapter(slug, n, opts).catch(() => {}) }

const discoverQuery = params => {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(params || {})) {
        if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) continue
        sp.set(k, Array.isArray(v) ? v.join(',') : String(v))
    }
    return sp.toString()
}

export const discover = (params, { signal } = {}) => {
    const query = discoverQuery(params)
    return cached(`discover:nu7:${query}`, 10 * MIN, () => apiGet(`/read/api/discover?${query}`, { signal }), { signal, accept: data => hasResults(data) && !data.partial })
}

export const discoverTaxonomy = () =>
    cached('discover:taxonomy', 24 * HOUR, () => apiGet('/read/api/discover/taxonomy'))
