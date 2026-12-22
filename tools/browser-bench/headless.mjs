// Runs the browser bench pages in a private headless Chrome over the DevTools protocol, so measurements
// need no visible window: headless pages report `visible`, so they are not throttled like a hidden tab.
// Start the bench server first (`npm run bench:browser`, port 8091). Each run uses a temporary
// profile directory that is deleted afterwards; the user's Chrome profile is never touched.
//
//   node tools/browser-bench/headless.mjs bench '<bench.html query>' [--timeout-min 60]
//   node tools/browser-bench/headless.mjs profile '<profile.html query>' <out.cpuprofile>
//   node tools/browser-bench/headless.mjs cold '<cold.html query>'
//
// Examples:
//   bench   'engines=base,current,wasm&models=step-scenes/gear-array.step&rounds=5&warm=1&runs=2'
//   profile 'engine=current&models=step-scenes/gear-array.step&warm=2&runs=3' gear-array.cpuprofile
//   cold    'engines=current,wasm&models=step-scenes/box.step&rounds=5'
//
// `profile` records the whole page with the precise CDP sampler (200 us), unlike the biased JS
// Self-Profiling summary the page prints; analyze it with tools/perf/cpuprofile.mjs. Environment:
// CHROME_PATH overrides the Chrome binary, CHROME_ARGS adds space-separated Chrome flags,
// BENCH_ORIGIN overrides http://127.0.0.1:8091.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_CHROME = {
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    linux: 'google-chrome',
    win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
}

/** Page path per command. */
export const HEADLESS_PAGES = Object.freeze({
    bench: '/tools/browser-bench/bench.html',
    profile: '/tools/browser-bench/profile.html',
    cold: '/tools/browser-bench/cold.html'
})

/**
 * Decides from the page text whether a bench page has finished.
 * @param {'bench'|'profile'|'cold'} command Page kind.
 * @param {string} text Current `document.body.innerText`.
 * @returns {boolean} Whether the final result or an error is shown.
 */
export function isPageFinished(command, text) {
    if (/\bERROR\b/.test(text)) {
        return true
    }
    if (command === 'profile') {
        return /\bself\b/.test(text) && !/(loading|warming \S+|profiling)\s*$/.test(text)
    }
    return !/running round/.test(text) && /\bTOTAL\b/.test(text)
}

/**
 * Minimal DevTools protocol client over the WebSocket of one page target.
 */
class DevToolsPage {
    #socket
    #nextId = 1
    /** @type {Map<number, (message: object) => void>} */
    #pending = new Map()

    /**
     * Wraps an open WebSocket.
     * @param {WebSocket} socket Connected page socket.
     */
    constructor(socket) {
        this.#socket = socket
        socket.addEventListener('message', (event) => {
            const message = JSON.parse(event.data)
            if (message.id && this.#pending.has(message.id)) {
                this.#pending.get(message.id)(message)
                this.#pending.delete(message.id)
            }
        })
    }

    /**
     * Connects to the first page target of a Chrome instance.
     * @param {number} port Remote debugging port.
     * @returns {Promise<DevToolsPage>} Connected page client.
     * @throws {Error} If Chrome does not answer within 20 s.
     */
    static async connect(port) {
        for (let attempt = 0; attempt < 100; attempt += 1) {
            try {
                const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
                const page = targets.find((target) => target.type === 'page')
                if (page) {
                    const socket = new WebSocket(page.webSocketDebuggerUrl)
                    await new Promise((resolve, reject) => {
                        socket.addEventListener('open', resolve, { once: true })
                        socket.addEventListener('error', reject, { once: true })
                    })
                    return new DevToolsPage(socket)
                }
            } catch {
                // Chrome is still starting; retry.
            }
            await new Promise((resolve) => setTimeout(resolve, 200))
        }
        throw new Error('Headless Chrome did not open a debugging target.')
    }

    /**
     * Sends one protocol command and waits for its response.
     * @param {string} method Protocol method, e.g. `Page.navigate`.
     * @param {object} [params={}] Method parameters.
     * @returns {Promise<object>} The `result` of the response.
     * @throws {Error} If the protocol returns an error.
     */
    send(method, params = {}) {
        return new Promise((resolve, reject) => {
            const id = this.#nextId++
            this.#pending.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)))
            this.#socket.send(JSON.stringify({ id, method, params }))
        })
    }

    /**
     * Closes the socket.
     * @returns {void}
     */
    close() {
        this.#socket.close()
    }
}

/**
 * Starts a private headless Chrome with a temporary profile, hands its page to a callback and cleans up.
 * @template T
 * @param {(page: DevToolsPage) => Promise<T>} callback Work to do with the connected page; `Page` events are enabled.
 * @returns {Promise<T>} Result of the callback. Chrome is closed and its profile deleted also when the callback throws.
 * @throws {Error} If Chrome does not start or the callback fails.
 */
export async function withHeadlessPage(callback) {
    const profileDirectory = mkdtempSync(path.join(tmpdir(), 'bench-chrome-'))
    const port = 9300 + Math.floor(Math.random() * 500)
    const extra = process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(' ') : []
    const chrome = spawn(
        process.env.CHROME_PATH ?? DEFAULT_CHROME[process.platform],
        [
            '--headless=new',
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${profileDirectory}`,
            '--no-first-run',
            '--no-default-browser-check',
            ...extra,
            'about:blank'
        ],
        { stdio: 'ignore' }
    )
    let page = null
    try {
        page = await DevToolsPage.connect(port)
        await page.send('Page.enable')
        return await callback(page)
    } finally {
        page?.close()
        chrome.kill()
        await new Promise((resolve) => setTimeout(resolve, 500))
        rmSync(profileDirectory, { recursive: true, force: true })
    }
}

/**
 * Opens a bench page in a private headless Chrome, waits for the result and returns the page text.
 * @param {'bench'|'profile'|'cold'} command Page kind.
 * @param {string} query Page query string without `?`.
 * @param {{timeoutMinutes?: number, profileOut?: string|null}} [options={}] Timeout and CPU profile destination.
 * @returns {Promise<string>} Final page text.
 * @throws {Error} On an unknown command or a timeout.
 */
export async function runHeadlessPage(command, query, options = {}) {
    if (!HEADLESS_PAGES[command]) {
        throw new Error(`Unknown command "${command}". Use bench, profile or cold.`)
    }
    const timeoutMs = (options.timeoutMinutes ?? 60) * 60_000
    const origin = process.env.BENCH_ORIGIN ?? 'http://127.0.0.1:8091'
    return await withHeadlessPage(async (page) => {
        if (command === 'profile') {
            await page.send('Profiler.enable')
            await page.send('Profiler.setSamplingInterval', { interval: 200 })
            await page.send('Profiler.start')
        }
        await page.send('Page.navigate', { url: `${origin}${HEADLESS_PAGES[command]}?${query}` })
        const started = Date.now()
        let text = ''
        let shown = ''
        while (Date.now() - started < timeoutMs) {
            await new Promise((resolve) => setTimeout(resolve, 2000))
            const evaluated = await page.send('Runtime.evaluate', {
                expression: 'document.body ? document.body.innerText : ""',
                returnByValue: true
            })
            text = evaluated.result?.value ?? ''
            const status = text.split('\n').find((line) => /^(running|warming|profiling|loading)/.test(line)) ?? ''
            if (status !== shown) {
                shown = status
                process.stderr.write(`[${Math.round((Date.now() - started) / 1000)}s] ${status}\n`)
            }
            if (isPageFinished(command, text)) {
                break
            }
        }
        if (command === 'profile' && options.profileOut) {
            const { profile } = await page.send('Profiler.stop')
            writeFileSync(options.profileOut, JSON.stringify(profile))
        }
        return text
    })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [command, query, ...rest] = process.argv.slice(2)
    const timeoutIndex = rest.indexOf('--timeout-min')
    const timeoutMinutes = timeoutIndex >= 0 ? Number(rest[timeoutIndex + 1]) : 60
    const profileOut =
        command === 'profile'
            ? (rest.find((value, index) => !value.startsWith('--') && rest[index - 1] !== '--timeout-min') ?? 'chrome.cpuprofile')
            : null
    const text = await runHeadlessPage(command, query ?? '', { timeoutMinutes, profileOut })
    console.log(text)
    if (profileOut) {
        console.error(`wrote ${profileOut}`)
    }
}
