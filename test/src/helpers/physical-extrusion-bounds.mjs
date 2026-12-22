import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepTokenizer } from '../../../src/step/tokenizer.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import assert from 'node:assert/strict'

import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Encodes the same physical rectangular extrusion in the parameterization used by the baseline reader.
 * ISO 10303-42 defines S(u,v) = curve(u) + v * extrusion_axis. The comparison reader normalizes the axis and accepts the raw
 * trim as a working-unit distance. The linear and conic basis curves likewise use arc length and radians.
 * Only the four UV bounds may change. The input buffer, topology, IDs and styles remain intact.
 * @throws {AssertionError} If bounds are nonfinite, inconsistent across contexts or incomplete.
 * @param {Uint8Array} bytes Repository fixture with a standalone extrusion in a geometric set.
 * @param {{linearUnit?: string}|null} [parameters=null] Output unit for the comparison import.
 * @returns {Uint8Array} Re-encoded trim bounds, or the original bytes if the limits already have the required units.
 */
export function encodePhysicalExtrusionBounds(bytes, parameters = null) {
    const source = new TextDecoder().decode(bytes)
    const { entities } = StepEntityLinker.link(parseStep(source))
    const workingLimits = new Map()
    for (const representation of entities.values()) {
        const items = representation.linkedArgs?.[1]
        if (!Array.isArray(items)) {
            continue
        }
        for (const group of items) {
            if (group?.name !== 'GEOMETRIC_SET') {
                continue
            }
            for (const trim of group.linkedArgs[1]) {
                const support = trim.linkedArgs?.[1]
                if (trim.name !== 'RECTANGULAR_TRIMMED_SURFACE' || support?.name !== 'SURFACE_OF_LINEAR_EXTRUSION') {
                    continue
                }
                const unit = StepUnits.resolveRepresentationLength(representation, entities)
                const length = LengthUnitUtils.transferUnitScale(unit, parameters?.linearUnit)
                const curve = support.linkedArgs[1]
                let u = trim.linkedArgs.slice(2, 4)
                if (curve.name === 'LINE') {
                    u = u.map((value) => value * curve.linkedArgs[2].linkedArgs[2] * length)
                }
                if (curve.name === 'PARABOLA') {
                    u = u.map((value) => value * (2 * curve.linkedArgs[2]) * length)
                }
                if (curve.name === 'CIRCLE' || curve.name === 'ELLIPSE') {
                    const angle = StepUnits.resolveRepresentationPlaneAngleScale(representation, entities)
                    u = u.map((value) => value * angle)
                }
                const magnitude = support.linkedArgs[2].linkedArgs[2]
                const v = trim.linkedArgs.slice(4, 6).map((value) => value * magnitude * length)
                const limits = [...u, ...v]
                assert.ok(limits.every(Number.isFinite))
                if (workingLimits.has(trim.id)) {
                    assert.deepEqual(workingLimits.get(trim.id), limits, 'A shared trim must have a single unit context')
                }
                workingLimits.set(trim.id, limits)
            }
        }
    }
    const output = []
    let previous = 0
    for (const record of StepTokenizer.scanRecords(source)) {
        if (record[0].type !== 'entity_ref') {
            continue
        }
        const limits = workingLimits.get(Number(record[0].value.slice(1)))
        if (!limits) {
            continue
        }
        const bounds = record.filter((token) => token.type === 'number')
        assert.equal(bounds.length, 4)
        for (const [index, { start, end, value }] of bounds.entries()) {
            const adjusted = limits[index]
            if (adjusted === Number(value)) {
                continue
            }
            // STEP real literals retain a decimal point even when the physical length happens to be integral.
            const [mantissa, exponent] = String(adjusted).toUpperCase().split('E')
            const decimal = mantissa.includes('.') ? mantissa : `${mantissa}.`
            output.push(source.slice(previous, start), exponent ? `${decimal}E${exponent}` : decimal)
            previous = end
        }
    }
    if (!output.length) {
        return bytes
    }
    output.push(source.slice(previous))
    return new TextEncoder().encode(output.join(''))
}
