import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REFERENCE_DIR, resolveReferenceModule } from '../lib/reference-build.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_PORT = 8091
// Workers request the installed WebAssembly build under a stable URL prefix.
const REFERENCE_URL_PREFIX = '/reference/'
const CONTENT_TYPES = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.mjs', 'text/javascript; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.svg', 'image/svg+xml'],
    ['.wasm', 'application/wasm']
])

/**
 * Maps a request path onto a file below the served root.
 *
 * The browser benchmark pages read gallery models, the committed bundles and locally built
 * bundles from the repository. Every resolved file must stay inside that root, so encoded
 * `..` segments and absolute paths are rejected instead of being normalized away.
 *
 * @param {string} root Absolute directory served by the benchmark server.
 * @param {string} pathname URL path of the request, still percent-encoded.
 * @returns {string|null} Absolute file path inside `root`, or `null` for malformed or escaping paths.
 */
export function resolveRequestPath(root, pathname) {
    let decoded
    try {
        decoded = decodeURIComponent(pathname)
    } catch {
        return null
    }
    if (!decoded.startsWith('/') || decoded.includes('\0')) {
        return null
    }
    const resolved = path.resolve(root, `.${decoded}`)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        return null
    }
    return resolved
}

/**
 * Maps a request path onto a served file, routing `/reference/...` to the WASM reference directory.
 *
 * @param {string} root Absolute repository directory served for every other path.
 * @param {string} referenceRoot Absolute directory containing the reference loader and WebAssembly binary.
 * @param {string} pathname URL path of the request, still percent-encoded.
 * @returns {string|null} Absolute file path inside the matching directory, or `null` for malformed or escaping paths.
 */
export function resolveServedPath(root, referenceRoot, pathname) {
    if (pathname.startsWith(REFERENCE_URL_PREFIX)) {
        // Keep the leading slash so the same escape checks apply below the reference directory.
        return resolveRequestPath(referenceRoot, pathname.slice(REFERENCE_URL_PREFIX.length - 1))
    }
    return resolveRequestPath(root, pathname)
}

/**
 * Lists the response headers shared by every benchmark asset.
 *
 * `Document-Policy: js-profiling` enables the JS Self-Profiling API (`new Profiler()`) on the
 * profile page and in workers loaded from this origin. Responses are never cached so a rebuilt
 * bundle is measured immediately.
 *
 * @param {string} filePath Absolute path of the served file.
 * @returns {Record<string, string>} HTTP response headers.
 */
export function benchResponseHeaders(filePath) {
    return {
        'Content-Type': CONTENT_TYPES.get(path.extname(filePath).toLowerCase()) ?? 'application/octet-stream',
        'Document-Policy': 'js-profiling',
        'Cache-Control': 'no-store'
    }
}

/**
 * Starts the local benchmark and profiling server on the loopback interface only.
 *
 * @param {{port?: number, root?: string, referenceRoot?: string}} [options={}] Listening port (default 8091), served
 * directory (default: repository root) and directory served under `/reference/` (default: the released reference directory).
 * @returns {Promise<http.Server>} Listening server; close it to stop serving.
 */
export async function startBenchServer(options = {}) {
    const root = path.resolve(options.root ?? repoRoot)
    const referenceRoot = path.resolve(options.referenceRoot ?? REFERENCE_DIR)
    const port = Number(options.port ?? DEFAULT_PORT)
    const referenceModule = resolveReferenceModule(referenceRoot)
    const server = http.createServer((request, response) => {
        void serveRequest(root, referenceModule, request, response)
    })
    await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', resolve)
    })
    return server
}

/**
 * Answers one GET or HEAD request with a repository or WASM reference file.
 *
 * @param {string} root Absolute served directory.
 * @param {string} referenceModule Absolute path served as `/reference/importer.js`.
 * @param {http.IncomingMessage} request Incoming request.
 * @param {http.ServerResponse} response Response to complete.
 * @returns {Promise<void>} Resolves once the response has been ended.
 */
async function serveRequest(root, referenceModule, request, response) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end()
        return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/') {
        response.writeHead(302, { Location: '/tools/browser-bench/bench.html' }).end()
        return
    }
    // A stable loader URL lets classic workers import the factory regardless of the build target name.
    const filePath =
        url.pathname === '/reference/importer.js' ? referenceModule : resolveServedPath(root, path.dirname(referenceModule), url.pathname)
    if (!filePath) {
        response.writeHead(400).end()
        return
    }
    try {
        const info = await stat(filePath)
        if (!info.isFile()) {
            response.writeHead(404).end()
            return
        }
        const body = request.method === 'HEAD' ? null : await readFile(filePath)
        response.writeHead(200, benchResponseHeaders(filePath))
        response.end(body)
    } catch {
        response.writeHead(404).end()
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const port = Number(process.argv[2] ?? DEFAULT_PORT)
    await startBenchServer({ port })
    console.log(`Browser bench: http://127.0.0.1:${port}/tools/browser-bench/bench.html`)
    console.log(`Chrome profiler: http://127.0.0.1:${port}/tools/browser-bench/profile.html`)
}
