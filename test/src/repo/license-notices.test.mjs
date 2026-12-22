import assert from 'node:assert/strict'
import { access, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSrc } from '../../../tools/build-src.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * Reads every importer module below `src`.
 * @returns {Promise<Map<string, string>>} Source text by path relative to the repository root.
 */
async function readSourceModules() {
    const names = (await readdir(path.join(root, 'src'), { recursive: true })).filter((name) => name.endsWith('.mjs'))
    const entries = names.map(async (name) => [path.join('src', name), await readFile(path.join(root, 'src', name), 'utf8')])
    return new Map(await Promise.all(entries))
}

/**
 * Collects the copyright statements of a text in a form that ignores punctuation and "(c)" spelling.
 * @param {string} text Source text or license comment.
 * @returns {string[]} Distinct entries with the year and holder.
 */
function collectCopyrights(text) {
    const statements = text.matchAll(/\bCopyright (?:\([cC]\) )?(\d{4}(?:-\d{4})?),? (?:by )?([A-Z][A-Za-z ]*[A-Za-z])/g)
    return [...new Set([...statements].map(([, years, holder]) => `${years} ${holder}`))]
}

test('every license file and license reference named by the sources and notices exists', async () => {
    const texts = await readSourceModules()
    for (const name of ['README.md', 'LICENSE.md', 'NOTICE.md', '.reuse/dep5', 'tools/build-src.mjs']) {
        texts.set(name, await readFile(path.join(root, name), 'utf8'))
    }
    let references = 0
    for (const [name, text] of texts) {
        const files = [...text.matchAll(/LICENSES\/[\w.-]*\w/g)].map(([file]) => file)
        const identifiers = [...text.matchAll(/\bLicenseRef-[\w.-]*\w/g)].map(([id]) => `LICENSES/${id.replace(/\.txt$/, '')}.txt`)
        for (const file of new Set([...files, ...identifiers])) {
            references += 1
            await assert.doesNotReject(access(path.join(root, file)), `${name} refers to the missing ${file}`)
        }
    }
    assert.ok(references > 0)
})

test('every bundle file keeps the third-party copyright notices of the importer sources', async () => {
    const expected = new Set([...(await readSourceModules()).values()].flatMap(collectCopyrights))
    assert.ok(expected.size > 0)
    const coefficients = await readFile(path.join(root, 'src/brep/surfaces/analytic/numeric/circular-coefficients.mjs'), 'utf8')
    const permissions = coefficients
        .replace(/\r\n/g, '\n')
        .split('\n\n')
        .filter((block) => block.includes('Permission to use'))
        .map((block) => block.slice(block.indexOf('// Copyright')).replace(/^\/\/ /gm, ''))
    assert.equal(permissions.length, 3)
    const exponential = await readFile(path.join(root, 'src/brep/surfaces/analytic/numeric/exponential-data.mjs'), 'utf8')
    const incrementNotice = exponential.replace(/\r\n/g, '\n').match(/^\/\/ Copyright .*Sun Microsystems.*(?:\n\/\/[^\n]*)+/m)
    assert.ok(incrementNotice)
    permissions.push(incrementNotice[0].replace(/^\/\/ /gm, ''))
    permissions.push((await readFile(path.join(root, 'LICENSES/MIT.txt'), 'utf8')).replace(/\r\n/g, '\n').trim())
    // A literal SPDX field and expression in this test would be read as a license declaration.
    const licenseField = 'SPDX-License-Identifier'
    for (const file of (await buildSrc({ write: false })).outputFiles) {
        const name = path.basename(file.path)
        const comment = file.text.match(/^\/\*!\n[\s\S]*?\*\//)?.[0]
        assert.ok(comment, `${name} has no license comment`)
        const copyrights = collectCopyrights(comment)
        for (const statement of expected) {
            assert.ok(copyrights.includes(statement), `${name} lacks the notice "${statement}"`)
        }
        const banner = comment.replace(/^ \* ?/gm, '')
        for (const permission of permissions) {
            assert.ok(banner.includes(permission), `${name} lacks the complete permission notice`)
        }
        assert.ok(banner.split('\n').includes(`${licenseField}: GPL-3.0-or-later AND MIT`), `${name} lacks the project license`)
    }
})
