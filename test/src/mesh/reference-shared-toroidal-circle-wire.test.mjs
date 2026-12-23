import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicLatitudeBandFixture, buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const reference = { major: 3.25, minor: 0.8, lower: -0.45, upper: 0.69, seam: 0.37 }
const settings = [
    { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0038, angularDeflection: 0.335 },
    { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.00077, angularDeflection: 0.45 },
    { linearUnit: 'foot', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0038, angularDeflection: 0.335 }
]

/** Captures the physical edge intervals and healed pcurves actually read by missing seam repair on the last transferred face. */
function captureReferenceReceiverWire() {
    let physicalCount = 0
    let candidates = []
    return {
        /** Reads reference working-wire data while preserving the original stream and its order. */
        print(line) {
            if (startsWithEvent(line, 'SHAPE_HEALING|{"stage":"before_first_wire_perform"')) {
                const wire = JSON.parse(line.slice(line.indexOf('|') + 1))
                if (wire.edges.length > 1) physicalCount = wire.edges.length
            } else if (line.startsWith('MISSING_SEAM_DECISION|stage=begin|')) {
                candidates = []
            } else if (line.startsWith('MISSING_SEAM_DECISION|stage=candidate|')) {
                const fields = Object.fromEntries(line.split('|').slice(1).map((field) => field.split('=')))
                /** Decodes both coordinates of one reference trace field. */
                const values = (field) => fields[field].split(',').map(Number)
                candidates.push({ range: values('range'), origin: values('line-origin'), direction: values('line-direction') })
            }
        },
        /** Returns the first bound's repaired physical occurrences. */
        receiver() {
            assert.ok(physicalCount > 1)
            return candidates.slice(0, physicalCount)
        }
    }
}

/** Reads the checked pcurves with the actual incident faces and tolerances supplied to mesh jobs. */
async function readReceiver(bytes, parameters) {
    let stored
    const result = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Runs the normal mesh job after inspecting its incoming physical wire. */
            async runMeshJobs(jobs, run) {
                const job = jobs.at(-1)
                const receiver = job.faces.at(-1)
                const surface = AnalyticGeometry.describeSurface(receiver.surface.entity)
                const wires = TorusFacePcurveContext.buildProjectedPcurveWires(receiver, surface, job.options.meshingSettings)
                const { chains, reverseWorkingWire } = wires[0]
                const children = chains[0].replacementChains
                assert.ok(children?.length)
                stored = (reverseWorkingWire ? children.toReversed() : children).map((child) => {
                    const range = [child[0].parameter, child.at(-1).parameter]
                    return {
                        range: reverseWorkingWire ? range.reverse() : range,
                        origin: child.pcurve.origin,
                        direction: child.pcurve.direction
                    }
                })
                return Promise.all(jobs.map((payload) => run(structuredClone(payload))))
            }
        }
    })
    return { stored, result }
}

test('physical torus circle replacements retain reference projection order, ranges and coefficients', async () => {
    const log = captureReferenceReceiverWire()
    const referencePath = REFERENCE_DIAGNOSTIC_MODULE
    const referenceBuild = await require(referencePath)({
        locateFile: (file) => path.join(path.dirname(referencePath), file), print: log.print, printErr: log.print
    })
    const shipping = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const phase of [0.18, [0.18, 0.83]]) {
        for (const flags of [{}, { sameSense: false }, { reverseUpperCurve: true }, { sameSense: false, reverseUpperCurve: true }]) {
            const bytes = buildPeriodicLatitudeBandFixture({ ...reference, ...flags, earlierSharedFacePhase: phase })
            for (const parameters of settings) {
                const { stored, result } = await readReceiver(bytes, parameters)
                assert.equal(referenceBuild.TraceStepTopology(bytes, { ...parameters, traceHealing: true }).success, true)
                assert.deepEqual(stored, log.receiver(), JSON.stringify({ phase, flags, parameters }))
                if (typeof phase === 'number') assert.deepEqual(result, shipping.ReadStepFile(bytes, parameters))
            }
        }
    }
})

test('independent toroidal rails and a notched neighbor preserve the complete shipping mesh', async () => {
    const shipping = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const bytes of [
        buildPeriodicLatitudeBandFixture({ ...reference, laterSharedFacePhase: 0.18 }),
        buildPeriodicLatitudeBandFixture({
            major: 7.2, minor: 2, lower: -1.1, upper: 0.43, seam: 2.73, lowerSeam: 0.9, lowerFirst: true, earlierSharedFacePhase: 1.13
        }),
        buildPeriodicNotchedTorusFixture({ major: 6, minor: 0.91, lower: -0.73, upper: 0.58, seam: 0.8, earlierSharedFacePhase: 2.58 })
    ]) {
        for (const parameters of settings) assert.deepEqual(await ReadStepFile(bytes, parameters), shipping.ReadStepFile(bytes, parameters))
    }
})
