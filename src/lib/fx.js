// won to USD only; other money units are left exactly as written
const KEY = 'vellum:fx:krwusd'
const FALLBACK = 1320
const readRate = () => {
    try {
        const value = Number(localStorage.getItem(KEY))
        return Number.isFinite(value) && value > 0 ? value : FALLBACK
    } catch { return FALLBACK }
}
let krwPerUsd = readRate()
let refreshing = null

export function refreshFx() {
    if (refreshing) return refreshing
    refreshing = fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(6000) })
        .then(response => response.json())
        .then(data => {
            const value = Number(data?.rates?.KRW)
            if (!Number.isFinite(value) || value <= 0) return
            krwPerUsd = value
            try { localStorage.setItem(KEY, String(value)) } catch {}
        })
        .catch(() => {})
        .finally(() => { refreshing = null })
    return refreshing
}

const short = n => n >= 10 ? String(Math.round(n)) : String(Math.round(n * 100) / 100)

const compact = (n, symbol = '') => {
    const abs = Math.abs(n)
    if (abs >= 1e9) return `${symbol}${short(n / 1e9)}B`
    if (abs >= 1e6) return `${symbol}${short(n / 1e6)}M`
    if (abs >= 1e3) return `${symbol}${short(n / 1e3)}K`
    if (abs >= 100) return `${symbol}${Math.round(n)}`
    return `${symbol}${short(n)}`
}

const UNIT_WON = /^(won|krw|원)$/i

export function fxLabel(amount, unit) {
    if (!Number.isFinite(amount) || amount <= 0 || !UNIT_WON.test(unit)) return ''
    return `≈ ${compact(amount / krwPerUsd, '$')}`
}

const MONEY = /(\d[\d,]*(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)?\s*(won|KRW|원)(?![A-Za-z])/gi
const MULT = { k: 1e3, m: 1e6, b: 1e9, thousand: 1e3, million: 1e6, billion: 1e9 }

export function annotateMoney(root) {
    if (!root) return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes = []
    while (walker.nextNode()) {
        const node = walker.currentNode
        const text = node.nodeValue
        if (!text || !text.trim()) continue
        if (node.parentElement?.closest('a, code, h1, h2, .reader-ch-meta, .money')) continue
        if ([...text.matchAll(MONEY)].length) nodes.push(node)
    }

    for (const node of nodes) {
        const text = node.nodeValue
        const fragment = document.createDocumentFragment()
        let last = 0
        for (const match of text.matchAll(MONEY)) {
            const [raw, number, suffix, unit] = match
            const amount = Number(number.replaceAll(',', '')) * (MULT[suffix?.toLowerCase()] ?? 1)
            if (!Number.isFinite(amount) || amount <= 0) continue
            if (match.index > last) fragment.append(text.slice(last, match.index))
            const span = document.createElement('span')
            span.className = 'money'
            span.textContent = raw
            span.dataset.fx = fxLabel(amount, unit)
            fragment.append(span)
            last = match.index + raw.length
        }
        if (last < text.length) fragment.append(text.slice(last))
        if (last > 0) node.replaceWith(fragment)
    }
}
