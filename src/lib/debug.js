// ?debug=1 turns on a scroll trace for tracking down device only reader jumps. the flag is
// remembered in localStorage so a Home Screen shortcut picks it up too, ?debug=0 turns it off

const flag = (() => {
    try {
        const value = new URLSearchParams(location.search).get('debug')
        if (value === '0') {
            localStorage.removeItem('vellum:debug')
            return false
        }
        if (value === '1') localStorage.setItem('vellum:debug', '1')
        return localStorage.getItem('vellum:debug') === '1'
    } catch {
        return new URLSearchParams(location.search).get('debug') === '1'
    }
})()

if (flag) install()

function install() {
    if (window.__vellumDebugInstalled) return
    window.__vellumDebugInstalled = true

    const KEY = 'vellum:debug:log'
    const LIMIT = 320
    const T0 = performance.now()
    const BUILD = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'dev'
    let log = []
    let expanded = false
    let pending = false
    let lastY = window.scrollY
    let lastAt = 0
    let lastInput = 0
    let lastWheel = 0
    let lastTouchMove = 0

    try {
        const saved = JSON.parse(sessionStorage.getItem(KEY) || '[]')
        if (Array.isArray(saved)) log = saved.slice(-LIMIT)
    } catch {}

    const nav = performance.getEntriesByType('navigation')[0]
    const previous = log[log.length - 1]

    const push = (type, detail = {}) => {
        log.push({ t: Math.round(performance.now() - T0), type, ...detail })
        if (log.length > LIMIT) log.splice(0, log.length - LIMIT)
        try {
            sessionStorage.setItem(KEY, JSON.stringify(log))
        } catch {}
        schedule()
    }

    const stack = () => {
        const lines = String(new Error().stack || '').split('\n')
        return lines.slice(2, 5).map(line => line.trim().replace(/^at /, '').replace(/\?t=\d+/, '')).join(' | ').slice(0, 170)
    }

    const snapshot = () => ({
        y: Math.round(window.scrollY),
        dh: document.documentElement.scrollHeight,
        blocks: document.querySelectorAll('.ch-block').length,
        title: document.querySelector('#r-title')?.textContent ?? '',
    })

    for (const name of ['scrollTo', 'scrollBy']) {
        const original = window[name]
        if (typeof original !== 'function') continue
        window[name] = function (...args) {
            const before = window.scrollY
            const result = original.apply(this, args)
            const view = snapshot()
            push(name, {
                args: args.map(value => typeof value === 'number' ? Math.round(value) : value),
                before: Math.round(before),
                after: view.y,
                dh: view.dh,
                blocks: view.blocks,
                from: stack(),
            })
            return result
        }
    }

    addEventListener('scroll', () => {
        const y = window.scrollY
        const dy = y - lastY
        const now = performance.now()
        const view = snapshot()
        if (Math.abs(dy) > innerHeight * 1.2 && now - lastInput > 250) {
            push('jump', { ...view, dy: Math.round(dy) })
        } else if (now - lastAt > 350) {
            push('scroll', { ...view, dy: Math.round(dy) })
            lastAt = now
        }
        lastY = y
    }, { passive: true })

    const input = kind => {
        lastInput = performance.now()
        if (kind === 'wheel' && performance.now() - lastWheel < 300) return
        if (kind === 'wheel') lastWheel = performance.now()
        if (kind === 'touchmove' && performance.now() - lastTouchMove < 300) return
        if (kind === 'touchmove') lastTouchMove = performance.now()
        push('input', { kind, ...snapshot() })
    }

    addEventListener('wheel', () => input('wheel'), { passive: true })
    addEventListener('touchstart', () => input('touchstart'), { passive: true })
    addEventListener('touchmove', () => input('touchmove'), { passive: true })
    addEventListener('touchend', () => input('touchend'), { passive: true })
    addEventListener('touchcancel', () => input('touchcancel'), { passive: true })
    addEventListener('keydown', () => input('keydown'))
    addEventListener('resize', () => push('resize', { vw: innerWidth, vh: innerHeight, ...snapshot() }))
    addEventListener('visibilitychange', () => push('visibility', { state: document.visibilityState, ...snapshot() }))
    addEventListener('pagehide', () => push('pagehide', { ...snapshot() }))
    addEventListener('pageshow', event => push('pageshow', { persisted: event.persisted, ...snapshot() }))
    addEventListener('error', event => push('error', { message: String(event.message).slice(0, 140) }))
    addEventListener('unhandledrejection', event => push('reject', { reason: String(event.reason).slice(0, 140) }))
    window.visualViewport?.addEventListener('resize', () => push('viewport', { vw: innerWidth, vh: innerHeight, scale: visualViewport.scale }))

    setInterval(() => push('tick', snapshot()), 4000)
    push('boot', {
        restored: log.length,
        nav: nav?.type ?? '?',
        previous: previous ? previous.type : null,
        ua: navigator.userAgent.slice(0, 120),
        standalone: matchMedia('(display-mode: standalone)').matches ? 1 : 0,
        ...snapshot(),
    })

    window.__vellumDebug = push

    const pill = document.createElement('button')
    pill.textContent = 'dbg'
    pill.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:40px;height:40px;border:0;border-radius:50%;background:#7f7;color:#000;font:700 11px/1 ui-monospace,monospace;opacity:.8'

    const panel = document.createElement('div')
    panel.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483646;max-height:46vh;display:none;flex-direction:column;background:#000e;color:#7f7;font:10px/1.35 ui-monospace,monospace;padding:6px 8px calc(8px + env(safe-area-inset-bottom,0px))'
    const bar = document.createElement('div')
    bar.style.cssText = 'display:flex;gap:6px;align-items:center;padding:0 0 6px'
    const summary = document.createElement('div')
    summary.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
    const button = (label, handler) => {
        const node = document.createElement('button')
        node.textContent = label
        node.style.cssText = 'font:inherit;color:#000;background:#7f7;border:0;padding:3px 7px'
        node.onclick = handler
        return node
    }
    const flash = text => {
        pill.textContent = text
        setTimeout(() => { pill.textContent = 'dbg' }, 1200)
    }
    const payload = () => JSON.stringify({
        build: BUILD,
        ua: navigator.userAgent,
        mode: matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser',
        vw: innerWidth,
        vh: innerHeight,
        dpr: devicePixelRatio,
        log,
    }, null, 1)
    const copy = async () => {
        const text = payload()
        try {
            await navigator.clipboard.writeText(text)
        } catch {
            const area = document.createElement('textarea')
            area.value = text
            document.body.append(area)
            area.select()
            document.execCommand('copy')
            area.remove()
        }
        flash('copied')
    }
    bar.append(summary, button('copy', copy), button('min', () => expand(false)), button('clear', () => {
        log = []
        try { sessionStorage.removeItem(KEY) } catch {}
        render()
    }))
    const list = document.createElement('pre')
    list.style.cssText = 'margin:0;overflow:auto;flex:1;white-space:pre-wrap;word-break:break-word'
    panel.append(bar, list)

    function expand(value) {
        expanded = value
        panel.style.display = value ? 'flex' : 'none'
        render()
    }

    pill.onclick = () => {
        expand(!expanded)
    }

    function schedule() {
        if (pending || !expanded) return
        pending = true
        requestAnimationFrame(() => {
            pending = false
            render()
        })
    }

    function render() {
        if (!expanded) return
        const view = snapshot()
        summary.textContent = `${BUILD} ${innerWidth}x${innerHeight} y${view.y} h${view.dh} b${view.blocks} n${log.length}`
        list.textContent = log.slice(-45).map(entry => `${entry.t} ${entry.type} ${JSON.stringify(entry).slice(0, 210)}`).join('\n')
        list.scrollTop = list.scrollHeight
    }

    const mount = () => {
        if (!document.body) {
            setTimeout(mount, 50)
            return
        }
        document.body.append(pill, panel)
    }
    mount()
}
