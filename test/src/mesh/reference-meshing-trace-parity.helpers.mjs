import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { REFERENCE_DIAGNOSTIC_MODULE, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { addCylinderToArc } from '../helpers/cylindrical-wire-composition-fixture.mjs'
import { buildPlanarArcFixture } from '../helpers/reference-trim-variants-fixture.mjs'

const require = createRequire(import.meta.url)
let stock
let diagnostic

/**
 * Initializes each reader once per suite. The two factories mutate their options objects.
 * @returns {Promise<{stock:object, diagnostic:object}>} Public reader and instrumented reader.
 */
export async function meshingReaders() {
    stock ??= require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    diagnostic ??= require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    return { stock: await stock, diagnostic: await diagnostic }
}

/**
 * Selects entities in a generated exchange document without coupling tests to the order of its writer.
 * @param {Uint8Array} bytes Generated STEP exchange file.
 * @param {string} [kind='ADVANCED_FACE'] Entity keyword in the document.
 * @returns {number[]} Identifiers in definition order.
 */
export function generatedIds(bytes, kind = 'ADVANCED_FACE') {
    const source = new TextDecoder().decode(bytes)
    return [...source.matchAll(/#(\d+)\s*=\s*(\w+)\(/g)].filter((match) => match[2] === kind).map((match) => Number(match[1]))
}

/**
 * Joins a planar half disc and a cylindrical wall along a semicircular edge.
 * @param {number} [lineCount=3] Number of straight edges completing the planar wire.
 * @param {number} [radius=1.5] Arc radius in millimetres.
 * @returns {{bytes:Uint8Array,faceId:number,capId:number,arcId:number}} Source and physical owner selectors.
 */
export function sharedArcCap(lineCount = 3, radius = 1.5) {
    const cap = buildPlanarArcFixture({ lineCount, radius })
    const [capId] = generatedIds(cap)
    const [arcId] = generatedIds(cap, 'EDGE_CURVE')
    assert.ok(capId && arcId)
    return { ...addCylinderToArc(new TextDecoder().decode(cap), [capId], arcId), capId, arcId }
}
