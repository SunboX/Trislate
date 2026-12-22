import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { compareSplineShell } from './generated-spline-comparison.mjs'

const outputUnits = ['millimeter', 'centimeter', 'inch', 'foot', 'meter']
const budgets = [
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.07, angularDeflection: 0.7 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.035, angularDeflection: 0.22 }
]

/**
 * Expresses the inch as 2.54 centimetres. The intermediate rounding leaves a transfer
 * factor adjacent to one in inch output, affecting range metrics and point registration.
 * @param {Uint8Array} bytes Generated STEP document with one SI millimetre unit.
 * @returns {Uint8Array} The same pole and trim coordinates in a conversion-based unit.
 */
function withConversionBasedInchUnit(bytes) {
    let source = new TextDecoder().decode(bytes)
    const document = parseStep(source)
    const offset = Math.max(...document.entities.keys()) + 1
    source = source.replace(
        '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))',
        `(CONVERSION_BASED_UNIT('generic length',#${offset + 1})LENGTH_UNIT()NAMED_UNIT(#${offset + 2}))`
    )
    source = source.replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        `#${offset}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.CENTI.,.METRE.));\n` +
            `#${offset + 1}=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(2.54),#${offset});\n` +
            `#${offset + 2}=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);\nENDSEC;\nEND-ISO-10303-21;`
    )
    assert.match(source, /LENGTH_MEASURE\(2\.54\)/)
    return new TextEncoder().encode(source)
}

for (const rotate of [false, true]) {
    test(`warped frontier extrema and knot-aligned hole corners retain node order, rotated ${rotate}`, async () => {
        for (const options of [
            { height: 5, vInteriorKnot: 0.47, reverseCurves: true },
            { height: 3, vInteriorKnot: 0.22, outer: [0.06, 0.1, 0.91, 0.93] },
            { height: 2, vInteriorKnot: 0.64, reversed: true, holes: [[0.08, 0.16, 0.91, 0.64]] }
        ]) {
            const bytes = buildMultiwireBsplineFixture({ ...options, rotate })
            for (const parameters of [null, ...budgets]) {
                await compareSplineShell(bytes, parameters, 1)
            }
        }
    })

    test(`projected edge chords and registered XYZ retain inch transfer precision, rotated ${rotate}`, async () => {
        const source = new TextDecoder().decode(buildMultiwireBsplineFixture({ rotate, vInteriorKnot: 0.4 }))
        const face = [...parseStep(source).entities.values()].find((entity) => entity.name === 'ADVANCED_FACE')
        const placement = rotate ? { translation: [1.3, -2.7, 4.1] } : {}
        const bytes = buildStepFaceSubsetFixture(source, face.id, placement, { lengthUnit: 'inch' })
        for (const linearUnit of outputUnits) {
            await compareSplineShell(bytes, { linearUnit }, 1)
            await compareSplineShell(
                bytes,
                { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
                1
            )
        }
    })
}

for (const swapped of [false, true]) {
    test(`analytic trims project onto polynomial supports with exchanged axes ${swapped}`, async () => {
        for (const options of [
            { hyperbola: true, degrees: [3, 3] },
            { reverse: true, splineRails: false, curvature: 0.37 },
            { reverse: true, splineRails: true, degrees: [4, 3] }
        ]) {
            const bytes = buildConicTrimmedBsplineFixture({ ...options, swapped })
            for (const parameters of [null, ...budgets, { angularDeflection: 0.4 }, { linearUnit: 'foot' }]) {
                await compareSplineShell(bytes, parameters, 1)
            }
        }
    })

    test(`boundary isolines retain endpoint representatives across working unit changes, transposed ${swapped}`, async () => {
        // Only one isoline nearly closes when a nonzero spread is applied to the upper row.
        for (const options of [
            { gap: 1e-5 },
            { gap: 1e-8, lowerV: 0 },
            { gap: 2 ** -24, endSpread: 0.25, trimRange: [-0.0005, 0.83], lowerV: 0 }
        ]) {
            const bytes = buildNearClosedSplineSupportFixture({ ...options, transpose: swapped })
            for (const linearUnit of outputUnits) {
                await compareSplineShell(bytes, { linearUnit }, 1)
            }
        }
    })

    test(`conversion-based inch retains spline edge parameters and range metrics, transposed ${swapped}`, async () => {
        for (const model of [
            buildNearClosedSplineSupportFixture({ gap: 1e-5, transpose: swapped }),
            buildMultiwireBsplineFixture({ rotate: swapped, vInteriorKnot: 0.34, reverseCurves: true })
        ]) {
            const bytes = withConversionBasedInchUnit(model)
            for (const parameters of [{}, ...budgets]) {
                await compareSplineShell(bytes, { linearUnit: 'inch', ...parameters }, 1)
            }
        }
    })

    test(`stored pcurve bends and endpoint tangent tolerances retain the complete periodic shell, transposed ${swapped}`, async () => {
        // Changing one interior control point affects the tangent and gap checks, leaving both end vertices fixed.
        for (const options of [
            { readUncertainty: 1e-6, interiorPoleOffset: 1e-7 },
            { readUncertainty: 1e-7, interiorPoleOffset: 1e-6, reversed: true },
            { reverseFace: true, linearPolylines: true }
        ]) {
            const bytes = buildPeriodicBsplineStoredPcurvesFixture({ ...options, uvSwapped: swapped })
            for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }, ...budgets]) {
                await compareSplineShell(bytes, parameters, 3)
            }
        }
    })
}
