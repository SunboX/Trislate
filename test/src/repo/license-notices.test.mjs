import assert from 'node:assert/strict'
import { access, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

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
    for (const name of ['README.md', 'LICENSE.md', 'NOTICE.md', '.reuse/dep5']) {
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

test('the numerical modules carry the complete third-party permission notices', async () => {
    const numeric = path.join(root, 'src/brep/surfaces/analytic/numeric')
    // Browsers load these modules directly, so the notices have to be in the files themselves.
    for (const [name, count] of [
        ['circular-coefficients.mjs', 3],
        ['exponential-data.mjs', 1]
    ]) {
        const text = (await readFile(path.join(numeric, name), 'utf8')).replace(/\r\n/g, '\n')
        const blocks = text.match(/^\/\/ Copyright [^\n]+(?:\n\/\/[^\n]*)+/gm) ?? []
        const notices = blocks.filter((block) => block.includes('Permission to use, copy, modify'))
        assert.equal(notices.length, count, name)
        for (const notice of notices) {
            assert.match(notice, /Sun Microsystems/, name)
            assert.match(notice.replace(/\n\/\/ /g, ' '), /is preserved\./, name)
        }
    }
    for (const name of ['exponential-data.mjs', 'logarithm.mjs', 'power.mjs']) {
        const text = await readFile(path.join(numeric, name), 'utf8')
        assert.deepEqual(
            collectCopyrights(text).filter((statement) => /Arm Limited/.test(statement)),
            ['2018 Arm Limited'],
            name
        )
        // A module repeats the license or names the file that ships with the package.
        assert.match(text, /LICENSES\/MIT\.txt|Permission is hereby granted, free of charge/, name)
    }
    assert.match(await readFile(path.join(root, 'LICENSES/MIT.txt'), 'utf8'), /Arm Limited/)
})
