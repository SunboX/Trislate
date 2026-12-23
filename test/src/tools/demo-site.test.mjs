import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'

const root = new URL('../../../', import.meta.url)
const artwork = ['trislate.svg', 'trislate-mark.svg']
const licenses = ['GPL-3.0-or-later.txt', 'CC-BY-SA-4.0.txt']
const formats = new Map([
    ['step', ['.step', '.stp']],
    ['wrl', ['.wrl', '.vrml']],
    ['iges', ['.iges', '.igs']],
    ['brep', ['.brep']]
])

/**
 * Reads a simple generated HTML attribute regardless of quote style, spacing or attribute order.
 * @param {string} tag Opening tag from the built gallery.
 * @param {string} name Literal attribute name.
 * @returns {string|undefined} Attribute value, including an empty placeholder, or undefined if omitted.
 */
function attribute(tag, name) {
    const match = new RegExp(String.raw`\s${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`, 'i').exec(tag)
    return match?.[1] ?? match?.[2] ?? match?.[3]
}

/**
 * Checks the gallery from the URL of a directory page, where an absolute link would lose the project prefix.
 * @param {string} html Built page as delivered before JavaScript executes.
 * @param {URL} page Browser location of the page.
 * @param {URL} base Project URL shared by the root and all format pages.
 * @param {string[]} extensions Accepted suffixes for this format, including the leading dot.
 * @param {string} revision Shared layout version used when switching between formats.
 * @returns {Set<string>} Distinct model file names available from this page.
 */
function checkPage(html, page, base, extensions, revision) {
    // Resolve each URL in its own element type so a favicon cannot stand in for a model header image.
    const routes = Array.from(formats.keys(), (format) => `${format}/?gallery=${revision}`)
    for (const [tags, key, targets] of [
        [/<a\s[^>]*>/gi, 'href', [...routes, ...licenses]],
        [/<link\s[^>]*>/gi, 'href', ['gallery.css']],
        [/<script\s[^>]*>/gi, 'src', ['gallery.mjs']],
        [/<img\s[^>]*>/gi, 'src', artwork]
    ]) {
        const links = new Set()
        for (const [tag] of html.matchAll(tags)) {
            const url = attribute(tag, key)
            if (url) {
                const asset = new URL(url, page)
                asset.searchParams.delete('v')
                links.add(asset.href)
            }
        }
        for (const target of targets) {
            assert.ok(links.has(new URL(target, base).href), `${page.pathname} is missing a link to ${target}`)
        }
    }

    const input = html.match(/<input\s[^>]*>/gi)?.find((tag) => attribute(tag, 'type') === 'file')
    assert.ok(input, page.pathname)
    const accept = attribute(input, 'accept')
        ?.trim()
        .toLowerCase()
        .split(/\s*,\s*/)
    for (const ext of [...formats.values()].flat()) {
        assert.ok(accept?.includes(ext), `${page.pathname} should accept ${ext}`)
    }
    assert.doesNotMatch(html, /<select\b|Jump to example/i)
    assert.doesNotMatch(html, /\{\{\w+\}\}/)
    // Nothing in a template occupies space. The actual model stages must precede the footer on first paint.
    const gallery = html.match(/<div id="models">([\s\S]*?)<\/div>\s*<footer>/)
    assert.ok(gallery, page.pathname)
    assert.doesNotMatch(gallery[1], /<template\b/)
    const files = new Set()
    for (const [, tag, content] of gallery[1].matchAll(/(<article\b[^>]*>)([\s\S]*?)<\/article>/g)) {
        const download = content.match(/<a\s[^>]*\bdownload=[^>]+>/)?.[0]
        assert.ok(download, page.pathname)
        const file = attribute(download, 'download')
        assert.ok(file && path.basename(file) === file && extensions.includes(path.extname(file).toLowerCase()), `${page.pathname} ${file}`)
        assert.equal(new URL(attribute(download, 'href'), page).href, new URL('models/' + file, base).href)
        assert.equal(attribute(tag, 'id'), path.parse(file).name)
        assert.match(content, /<h2>[^<]+<\/h2>/)
        assert.match(content, /class="stage"[\s\S]*<canvas\b[\s\S]*class="loading" role="status"/)
        assert.ok(!files.has(file), 'Duplicate model ' + file)
        files.add(file)
    }
    assert.ok(files.size > 0, page.pathname)
    assert.ok(html.includes('<span>' + files.size + ' models</span>'), page.pathname)
    return files
}

test('the published demo works under a project path and ships drawable standalone examples for all four formats', async (context) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'demo-site-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const site = path.join(directory, 'project')
    execFileSync(process.execPath, ['tools/demo/build.mjs', site], { cwd: root })

    const base = new URL('https://example.invalid/projects/demo/')
    const entries = await readdir(site, { recursive: true, withFileTypes: true })
    for (const entry of entries) {
        if (entry.isFile()) {
            const file = path.join(entry.parentPath, entry.name)
            // The ASCII BREP header contains the required CASCADE Topology signature.
            const content = entry.name + '\n' + (await readFile(file, 'utf8'))
            assert.doesNotMatch(content, /occt|open[\s_-]*cascade|\bcompar(?:e[sd]?|ing|isons?)\b/i, file)
        }
    }
    // Resolve links from the deployed subdirectories, including artwork, scripts and the brand links back to the gallery.
    for (const route of [
        'docs/',
        'examples/',
        'examples/browser/',
        'examples/three/colors.html',
        'examples/three/picking.html',
        'examples/three/assembly.html'
    ]) {
        const name = route.endsWith('/') ? route + 'index.html' : route
        const html = await readFile(path.join(site, name), 'utf8')
        assert.match(html, /<img\s[^>]*src="[^"]*\/trislate\.svg"/, route)
        for (const [, attributeUrl, moduleUrl] of html.matchAll(/(?:href|src)="([^"#]+)"|import\('([^']+)'\)/g)) {
            const ref = attributeUrl ?? moduleUrl
            if (ref.startsWith('https://')) {
                continue
            }
            const url = new URL(ref, new URL(route, base))
            assert.ok(url.href.startsWith(base.href), url.href)
            const target = url.pathname.slice(base.pathname.length)
            const asset = path.join(site, target, url.pathname.endsWith('/') ? 'index.html' : '')
            assert.ok((await readFile(asset)).length, url.href)
        }
    }
    for (const name of [
        'gallery.css',
        'gallery.mjs',
        'viewer.mjs',
        'import-worker.mjs',
        'examples/three/viewer.mjs',
        'models/planetary-drive.step'
    ]) {
        assert.ok((await readFile(path.join(site, name))).length > 0, name)
    }
    for (const file of [...artwork, ...licenses]) {
        const source = new URL((artwork.includes(file) ? 'docs/brand/' : 'LICENSES/') + file, root)
        assert.ok((await readFile(path.join(site, file))).equals(await readFile(source)), file)
    }

    const drawing = await readFile(new URL('tools/demo/site/bracket.svg', root))
    assert.ok(drawing.equals(await readFile(path.join(site, 'bracket.svg'))))
    assert.match(await readFile(path.join(site, 'gallery.css'), 'utf8'), /url\(bracket\.svg\)/)
    const home = await readFile(path.join(site, 'index.html'), 'utf8')
    // Unversioned format links can reuse cached HTML that has no model sections for the current script.
    const revision = home.match(/\?gallery=([a-f0-9]+)"/)?.[1]
    assert.ok(revision, 'The gallery must bypass stale format pages on navigation')
    const defaults = checkPage(home, base, base, formats.get('step'), revision)
    const offered = new Set()
    for (const [format, extensions] of formats) {
        const html = await readFile(path.join(site, format, 'index.html'), 'utf8')
        const files = checkPage(html, new URL(format + '/', base), base, extensions, revision)
        if (format === 'step') {
            assert.deepEqual(files, defaults)
        }
        for (const file of files) {
            offered.add(file)
        }
    }
    const models = path.join(site, 'models')
    assert.deepEqual(new Set(await readdir(models)), offered)

    for (const folder of ['step-scenes', 'vrml-scenes']) {
        const source = new URL('test/testfiles/' + folder + '/', root)
        const copies = (await readdir(source)).filter((name) => offered.has(name))
        assert.ok(copies.length > 0, `No models from ${folder} were shipped`)
        for (const name of copies) {
            const original = await readFile(new URL(encodeURIComponent(name), source))
            assert.ok(original.equals(await readFile(path.join(models, name))), name + ' differs from the original scene')
        }
    }
    for (const file of offered) {
        const data = await readFile(path.join(models, file))
        const result = await ReadFile(path.extname(file).slice(1), data, { fileName: file })
        assert.equal(result.success, true, file)
        assert.ok(result.meshes.length > 0, file)
        for (const mesh of result.meshes) {
            const positions = mesh.attributes.position.array
            const indices = mesh.index.array
            assert.ok(positions.length % 3 === 0 && positions.every(Number.isFinite), file)
            assert.ok(indices.length > 0 && indices.length % 3 === 0, file)
            assert.ok(
                indices.every((i) => Number.isInteger(i) && i >= 0 && i < positions.length / 3),
                file
            )
        }
    }
})
