import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import test from 'node:test'

const SETTINGS_TIMEOUT_MS = 70000

/**
 * Builds a child-process script that exercises ordered tolerance maps on many shared circular edges.
 * @returns {string} Node ESM script source.
 */
function buildSettingsScript() {
    return String.raw`
import { StepEntityLinker } from './src/step/linker.mjs'
import { PlanarTopology } from './src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from './src/assembly/semantic-builder/core.mjs'
import { parseStep } from './src/step/parser.mjs'
import { buildSteppedSleeveFixture } from './test/src/helpers/stepped-sleeve-fixture.mjs'
import { buildMeshingSettings } from './test/src/helpers/meshing-settings.mjs'

// Cut alternating grooves into seven parallel sleeves and put all shells in a single
// meshing scope. Each instance has independent circle identities and seam placements.
const shellCount = 7
const sections = Array.from({ length: 100 }, (_, index) => [index % 2 === 0 ? 5 : 6, 0.5])
const geometry = []
const shells = []
let offset = 0
let document
for (let index = 0; index < shellCount; index += 1) {
    const bytes = buildSteppedSleeveFixture({
        sections, bore: 2, phase: index * 0.21, placement: { translation: [index * 15, 0, 0] }
    })
    document = new TextDecoder().decode(bytes).replace(/#(\d+)/g, (_, id) => '#' + (Number(id) + offset))
    const shell = document.match(/(#\d+)=OPEN_SHELL[^;]*;/)
    shells.push(shell[1])
    if (index < shellCount - 1) {
        geometry.push(document.match(/DATA;\s*([\s\S]*?)#\d+=APPLICATION_CONTEXT/)[1], shell[0])
        offset = Number(shell[1].slice(1))
    }
}
const source = document
    .replace('DATA;', 'DATA;\n' + geometry.join('\n'))
    .replace(/SHELL_BASED_SURFACE_MODEL\('',\(#\d+\)\)/, "SHELL_BASED_SURFACE_MODEL('',(" + shells.join(',') + '))')
const linked = StepEntityLinker.link(parseStep(source))
const semantic = SemanticDocumentBuilder.build(linked)
const topology = PlanarTopology.build(linked, semantic.roots[0].representation)
const settings = buildMeshingSettings(topology.faces, null, semantic.units.length)
const owners = settings.edgeOwnerSamplingInputs
console.log(JSON.stringify({
    pairedOwners: [...owners.values()].filter((group) => group.length === 2).length,
    faces: topology.faces.length,
    edgeOwnerGroups: owners?.size ?? 0,
    faceTolerances: settings.faceShapeToleranceById?.size ?? 0,
    linearDeflection: settings.linearDeflection
}))
`
}

test('builds ordered tolerance maps on seven grooved sleeves without repeated owner replay timeout', { timeout: 80000 }, async () => {
    const result = await runNodeScriptWithTimeout(buildSettingsScript(), SETTINGS_TIMEOUT_MS)
    assert.equal(result.timedOut, false, `meshing settings exceeded ${SETTINGS_TIMEOUT_MS}ms`)
    assert.equal(result.exitCode, 0, result.stderr || result.stdout)

    const summary = parseLastJsonLine(result.stdout)
    // Each sleeve has 100 shoulders, 100 cylindrical walls, an end annulus and
    // a bore. Each face has two circles, each shared with its adjacent face.
    const expected = 7 * (2 * 100 + 2)
    assert.equal(summary.faces, expected)
    assert.equal(summary.edgeOwnerGroups, expected)
    assert.equal(summary.pairedOwners, expected)
    assert.equal(summary.faceTolerances, expected)
    assert.ok(Number.isFinite(summary.linearDeflection) && summary.linearDeflection > 0)
})

/**
 * Runs a Node ESM script in a child process and terminates it when it exceeds the timeout.
 *
 * @param {string} script JavaScript source to execute.
 * @param {number} timeoutMs Maximum runtime in milliseconds.
 * @returns {Promise<{exitCode: number|null, timedOut: boolean, stdout: string, stderr: string}>} Child process result.
 */
function runNodeScriptWithTimeout(script, timeoutMs) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe']
        })
        let stdout = ''
        let stderr = ''
        let settled = false
        let timedOut = false
        const timer = setTimeout(() => {
            timedOut = true
            child.kill('SIGKILL')
        }, timeoutMs)

        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => {
            stdout += chunk
        })
        child.stderr.on('data', (chunk) => {
            stderr += chunk
        })
        child.on('close', (exitCode) => {
            if (settled) {
                return
            }

            settled = true
            clearTimeout(timer)
            resolve({
                exitCode,
                timedOut,
                stdout,
                stderr
            })
        })
    })
}

/**
 * Parses the last non-empty stdout line as JSON.
 *
 * @param {string} stdout Captured child stdout.
 * @returns {{faces: number, pairedOwners: number, edgeOwnerGroups: number, faceTolerances: number, linearDeflection: number}} Settings summary.
 */
function parseLastJsonLine(stdout) {
    const line = stdout
        .split('\n')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .at(-1)
    assert.ok(line, 'Expected child process to print a JSON summary')
    return JSON.parse(line)
}
