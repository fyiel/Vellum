import '@fontsource/archivo/400.css'
import '@fontsource/archivo/500.css'
import '@fontsource/archivo/600.css'
import '@fontsource/archivo/700.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import './styles/library.css'
import './styles/discover.css'
import './styles/updates.css'
import './styles/series.css'
import './styles/reader.css'
import './styles/manga.css'
import './styles/video.css'

import { startRouter, parseHash, back, go } from './lib/router.js'
import { setupNative } from './lib/native.js'
import { warmNuClearance } from './lib/nuwarm.js'
import { mountShell, setCrumb, setActiveNav } from './screens/shell.js'
import { cancelLibraryUpdates, showLibrary } from './screens/library.js'
import { cancelDiscoverBrowse, showDiscover } from './screens/discover.js'
import { cancelUpdates, showUpdates } from './screens/updates.js'
import { cancelSeriesLoad, showSeries } from './screens/series.js'
import { cancelMangaBrowse, showManga } from './screens/manga.js'
import { cancelMangaSeriesLoad, showMangaSeries } from './screens/manga-series.js'
import { cancelVideoBrowse, showVideo } from './screens/video.js'
import { cancelVideoSeriesLoad, showVideoSeries } from './screens/video-series.js'
import { installCoverFallback } from './lib/cover.js'
import { isStandalone, preserveOfflineStorage } from './lib/persistence.js'
import { refreshFx } from './lib/fx.js'
import { dlEntries } from './lib/downloads.js'

// Immersive reading and playback code stays out of the browsing shell until first use.
let readerMod = null
let readerApi = null
const loadReader = () => readerMod ??= import('./screens/reader.js').then(module => { readerApi = module; return module }).catch(error => {
    readerMod = null
    throw error
})
let mangaReaderMod = null
let mangaReaderApi = null
const loadMangaReader = () => mangaReaderMod ??= import('./screens/manga-reader.js').then(module => { mangaReaderApi = module; return module }).catch(error => {
    mangaReaderMod = null
    throw error
})
let videoPlayerMod = null
let videoPlayerApi = null
const loadVideoPlayer = () => videoPlayerMod ??= import('./screens/video-player.js').then(module => { videoPlayerApi = module; return module }).catch(error => {
    videoPlayerMod = null
    throw error
})

const view = name => document.querySelectorAll('.den .view').forEach(v => { v.hidden = v.id !== `view-${name}` })

await setupNative()
installCoverFallback()
warmNuClearance()
void refreshFx()
// ?debug=1 turns on the scroll trace overlay used to chase device only reader jumps
const debugFlag = (() => {
    const value = new URLSearchParams(location.search).get('debug')
    if (value === '1') return true
    if (value === '0') {
        try { localStorage.removeItem('vellum:debug') } catch {}
        return false
    }
    try { return localStorage.getItem('vellum:debug') === '1' } catch { return false }
})()
if (debugFlag) import('./lib/debug.js').catch(() => {})
// Home Screen apps and existing offline libraries should retain their storage across visits.
if (isStandalone() || dlEntries().length) void preserveOfflineStorage()

// the web build precaches its shell so the site boots fully offline; desktop is local already
if (import.meta.env.PROD && !window.__TAURI_INTERNALS__ && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {})
}

// background repair: novel chapters saved before images were downloaded get re-fetched
if (navigator.onLine) {
    import('./lib/dl-novel.js').then(m => m.upgradeNovelDownloads()).catch(() => {})
}

let origin = 'library'

const readerRouteIs = route => {
    const cur = parseHash()
    return cur.name === 'read' && cur.slug === route.slug && cur.n === route.n
}

const mangaReaderRouteIs = route => {
    const cur = parseHash()
    return cur.name === 'manga-read' && cur.key === route.key && cur.id === route.id
}
const videoPlayerRouteIs = route => {
    const cur = parseHash()
    return cur.name === 'video-play' && cur.key === route.key && cur.id === route.id
}

function closeReaderShell() {
    const reader = document.querySelector('#reader')
    reader.classList.remove('active')
    document.documentElement.classList.remove('reading')
    document.body.classList.remove('reading')
    document.body.style.background = ''
    document.querySelector('#r-list').hidden = false
    document.querySelector('#r-settings').hidden = false
}

function closeMangaReaderShell() {
    const reader = document.querySelector('#mreader')
    reader.classList.remove('active', 'hide-chrome')
    reader.dataset.state = 'idle'
    reader.setAttribute('aria-busy', 'false')
    document.querySelector('#mr-list').hidden = false
    document.documentElement.classList.remove('manga-reading')
    document.body.classList.remove('manga-reading')
    document.body.style.background = ''
}

function closeVideoPlayerShell() {
    const player = document.querySelector('#vplayer')
    player.classList.remove('active')
    player.dataset.state = 'idle'
    player.setAttribute('aria-busy', 'false')
    document.documentElement.classList.remove('video-playing')
    document.body.classList.remove('video-playing')
    document.querySelector('#vp-stage').replaceChildren()
    document.querySelector('#vp-step').replaceChildren()
}

function showVideoPlayerLoadError(route) {
    if (!videoPlayerRouteIs(route)) return
    const player = document.querySelector('#vplayer')
    player.classList.add('active')
    player.dataset.state = 'error'
    player.setAttribute('aria-busy', 'false')
    document.documentElement.classList.add('video-playing')
    document.body.classList.add('video-playing')
    document.querySelector('#vp-title').textContent = 'Player unavailable'
    document.querySelector('#vp-episode').textContent = ''
    document.querySelector('#vp-step').replaceChildren()
    document.querySelector('#vp-stage').innerHTML = '<div class="video-player-state" role="alert">Couldn’t open the video player.<button id="video-player-load-retry" type="button">Try again</button></div>'
    document.querySelector('#vp-back').onclick = () => go(`#/watch/series/${encodeURIComponent(route.key)}`)
    document.querySelector('#video-player-load-retry').onclick = () => location.reload()
}

function showMangaReaderLoadError(route) {
    if (!mangaReaderRouteIs(route)) return
    const reader = document.querySelector('#mreader')
    reader.classList.add('active')
    reader.dataset.state = 'error'
    reader.setAttribute('aria-busy', 'false')
    document.documentElement.classList.add('manga-reading')
    document.body.classList.add('manga-reading')
    document.body.style.background = '#070707'
    document.querySelector('#mr-title').textContent = 'Reader unavailable'
    document.querySelector('#mr-list').hidden = true
    document.querySelector('#mr-pos').textContent = ''
    document.querySelector('#mr-progress').style.width = '0'
    document.querySelector('#mr-step').innerHTML = ''
    document.querySelector('#mr-pages').innerHTML = '<div class="mreader-empty" role="alert">Couldn’t open the manga reader.<button id="manga-reader-load-retry" type="button">Try again</button></div>'
    document.querySelector('#mr-back').onclick = () => go(`#/manga/series/${encodeURIComponent(route.key)}`)
    document.querySelector('#manga-reader-load-retry').onclick = () => location.reload()
}

function showReaderLoadError(route) {
    if (!readerRouteIs(route)) return
    const reader = document.querySelector('#reader')
    reader.classList.add('active')
    document.documentElement.classList.add('reading')
    document.body.classList.add('reading')
    document.querySelector('#r-title').textContent = 'Reader unavailable'
    document.querySelector('#reader-foot').innerHTML = ''
    document.querySelector('#reader-prose').innerHTML = '<div class="empty">couldn’t open the reader<button class="btn" id="reader-load-retry">retry</button></div>'
    document.querySelector('#r-list').hidden = true
    document.querySelector('#r-settings').hidden = true
    document.querySelector('#r-back').onclick = () => {
        closeReaderShell()
        back()
    }
    document.querySelector('#reader-load-retry').onclick = () => location.reload()
}

async function openReader(route) {
    try {
        const { showReader } = await loadReader()
        if (!readerRouteIs(route)) return
        document.querySelector('#r-list').hidden = false
        document.querySelector('#r-settings').hidden = false
        await showReader(route.slug, route.n)
    } catch {
        showReaderLoadError(route)
    }
}

async function openMangaReader(route) {
    try {
        const { showMangaReader } = await loadMangaReader()
        if (!mangaReaderRouteIs(route)) return
        document.querySelector('#mr-list').hidden = false
        await showMangaReader(route.key, route.id)
    } catch { showMangaReaderLoadError(route) }
}

async function openVideoPlayer(route) {
    try {
        const { showVideoPlayer } = await loadVideoPlayer()
        if (!videoPlayerRouteIs(route)) return
        await showVideoPlayer(route.key, route.id)
    } catch { showVideoPlayerLoadError(route) }
}

let routeRequest = 0

function closeInactiveReaders(route) {
    if (route.name !== 'read') {
        readerApi?.closeReader()
        closeReaderShell()
    }
    if (route.name !== 'manga-read') {
        mangaReaderApi?.closeMangaReader()
        closeMangaReaderShell()
    }
    if (route.name !== 'video-play') {
        videoPlayerApi?.closeVideoPlayer()
        closeVideoPlayerShell()
    }
}

startRouter(async route => {
    const mine = ++routeRequest
    if (route.name !== 'updates') cancelUpdates()
    if (route.name !== 'home') cancelLibraryUpdates()
    if (route.name !== 'manga') cancelMangaBrowse()
    if (route.name !== 'video') cancelVideoBrowse()
    if (route.name !== 'discover') cancelDiscoverBrowse()
    if (route.name !== 'series') cancelSeriesLoad()
    if (route.name !== 'manga-series') cancelMangaSeriesLoad()
    if (route.name !== 'video-series') cancelVideoSeriesLoad()
    mountShell()
    await closeInactiveReaders(route)
    if (mine !== routeRequest) return

    if (route.name === 'read') {
        setActiveNav(origin)
        await openReader(route)
        return
    }
    if (route.name === 'manga-read') {
        setActiveNav('manga')
        await openMangaReader(route)
        return
    }
    if (route.name === 'video-play') {
        setActiveNav('watch')
        await openVideoPlayer(route)
        return
    }

    if (route.name === 'series') { setActiveNav(origin); view('series'); showSeries(route.key, origin) }
    else if (route.name === 'manga-series') {
        origin = ['library', 'updates'].includes(origin) ? origin : 'manga'
        setActiveNav(origin)
        view('series')
        showMangaSeries(route.key, origin)
    }
    else if (route.name === 'video-series') {
        origin = ['library', 'updates'].includes(origin) ? origin : 'watch'
        setActiveNav(origin)
        view('video-series')
        showVideoSeries(route.key, origin)
    }
    else if (route.name === 'manga') { origin = 'manga'; setCrumb('Manga'); setActiveNav('manga'); view('manga'); showManga() }
    else if (route.name === 'video') { origin = 'watch'; setCrumb('Watch'); setActiveNav('watch'); view('watch'); showVideo() }
    else if (route.name === 'discover') { origin = 'discover'; setCrumb('Discover'); setActiveNav('discover'); view('discover'); showDiscover() }
    else if (route.name === 'updates') { origin = 'updates'; setCrumb('Updates'); setActiveNav('updates'); view('updates'); showUpdates() }
    else { origin = 'library'; setCrumb('Library'); setActiveNav('library'); view('library'); showLibrary() }
})
