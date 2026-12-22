import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { BsplineWireTolerances } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import { BsplineOwnerTolerance } from '../../../src/mesh/sampler/bspline/owner-tolerance.mjs'
import { ParameterMeasurements } from '../../../src/mesh/sampler/pcurves/shared-parameter-measurements.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import assert from 'node:assert/strict'
import { buildCurvedStripShell } from '../helpers/curved-strip-shell.mjs'
import test from 'node:test'

/**
 * Produces two spline faces with a nonuniform shared edge.
 * @returns {Uint8Array} Input with an explicit repair precision in millimeters.
 */
function buildFixture() {
    const source = new TextDecoder().decode(buildCurvedStripShell())
    const ids = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((match) => Number(match[1]))
    return buildStepFaceSubsetFixture(source, ids, {}, { lengthPrecision: 0.03 })
}

/**
 * Builds fresh topology and settings inside the active private import.
 * @param {Uint8Array} bytes STEP subset bytes.
 * @returns {{faces: object[], settings: object}} Faces and settings with their own owner map.
 */
function buildModel(bytes) {
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const faces = PlanarTopology.build(document, representation).faces
    const unit = StepUnits.resolveLength(document)
    const precision = StepUnits.resolveLengthPrecision(document, unit)
    const settings = buildMeshingSettings(faces, { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 }, { ...unit, precision })
    return { faces, settings }
}

/**
 * Heals the outer wire of every face.
 * @param {object[][]} wires Outer edge arrays in face order.
 * @param {object} settings Settings that own the incidences of these wires.
 * @returns {object[]} Prepared wires in face order.
 */
function heal(wires, settings) {
    return wires.map((edges) =>
        SharedBsplineWireHealing.prepareBsplineSharedWireHealing(edges, settings, BsplineSurfaceWire.sampleRawPcurveChains, {})
    )
}

test('a shared parameterization measurement is reused only for an equal support, pcurve, interval and scale', async () => {
    const bytes = buildFixture()
    /**
     * Copies the retained endpoint chains so that no measurement can be found by identity.
     * @param {object[][]} chains Chains with one shared pcurve each.
     * @returns {object[][]} Independent chains with equal values.
     */
    const copyChains = (chains) =>
        chains.map((chain) => {
            const pcurve = structuredClone(chain[0].pcurve)
            return [chain[0], chain.at(-1)].map(({ parameter }) => ({ parameter, pcurve }))
        })
    const variants = {
        equal: () => {},
        'moved pole': ({ chains }) => (chains[0][0].pcurve.controlPoints[1][0] += 0.01),
        'trimmed interval': ({ chains }) => (chains[0][1].parameter = (chains[0][1].parameter + chains[0][0].parameter) / 2),
        'other scale': ({ settings, state }) => Object.assign(state, { scale: (settings.lengthUnitScale = 25.4) }),
        'other support': (input) => (input.surface = input.otherSurface)
    }
    /**
     * Measures one wire in a new import.
     * @param {(function(object): void)[]} changes Changes of the successive measurements of the same wire.
     * @returns {[number, number][][]} Edge tolerances of each measurement.
     */
    const measure = (changes) =>
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            StepGeometryScope.withScope(() => {
                const model = buildModel(bytes)
                const [wire] = heal(
                    model.faces.map((face) => face.bounds[0].edges),
                    model.settings
                )
                const [surface, otherSurface] = model.faces.map((face) => AnalyticGeometry.describeSurface(face.surface.entity))
                return changes.map((change) => {
                    const input = {
                        surface: StepGeometryScope.copyForIndependentEvaluation(surface),
                        otherSurface,
                        chains: copyChains(wire.chains),
                        settings: { ...model.settings, lengthUnitScale: 1 },
                        state: { edgeToleranceById: new Map(), vertexToleranceById: new Map(), scale: 1 }
                    }
                    change(input)
                    BsplineWireTolerances.updateWireTolerances(wire.edges, input.chains, input.surface, input.settings, input.state)
                    return [...input.state.edgeToleranceById]
                })
            })
        )
    const [equal] = measure([variants.equal])
    assert.ok(equal.length > 0)
    for (const [name, change] of Object.entries(variants)) {
        const [fresh] = measure([change])
        assert.deepEqual(measure([variants.equal, change, change, variants.equal]), [equal, fresh, fresh, equal], name)
        assert.equal(name === 'equal', JSON.stringify(fresh) === JSON.stringify(equal), name)
    }
})

test('owner tolerances reuse a shared parameterization measurement only away from unit scale', async () => {
    const bytes = buildFixture()
    /**
     * Resolves the owner tolerances of every B-spline edge of one new shape.
     * @param {number[]} scales Working scales of the successive passes.
     * @returns {{tolerances: (number|null)[][], retained: number[]}} Tolerances and retained measurements after each pass.
     */
    const resolve = (scales) => {
        const { faces } = buildModel(bytes)
        const owners = faces.map((face) => ({ face, surface: AnalyticGeometry.describeSurface(face.surface.entity) }))
        const uses = owners.flatMap(({ face, surface }) =>
            face.bounds[0].edges
                .filter((edge) => AnalyticGeometry.describeCurve(edge.curve)?.type === 'bspline_curve')
                .map((edge) => ({ face, surface, edge }))
        )
        assert.ok(uses.length > 0)
        const lists = new Set(
            uses.map(({ edge, surface }) => ParameterMeasurements.of(AnalyticGeometry.describeCurve(edge.curve), surface))
        )
        const retained = []
        const tolerances = scales.map((scale) => {
            const result = uses.map(({ face, surface, edge }) =>
                BsplineOwnerTolerance.resolve(
                    edge,
                    surface,
                    resolveFaceRepairSettings(face, {
                        owningFace: face,
                        lengthUnitScale: scale,
                        workingLengthScale: scale,
                        modelPrecision: 0.03,
                        repairPrecision: 0.03
                    })
                )
            )
            retained.push([...lists].reduce((sum, list) => sum + (list?.length ?? 0), 0))
            return result
        })
        return { tolerances, retained }
    }
    /**
     * Runs the passes in a new private import.
     * @param {number[]} scales Working scales of the successive passes.
     * @returns {{tolerances: (number|null)[][], retained: number[]}} Result of `resolve`.
     */
    const resolvePrivate = (scales) =>
        StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => resolve(scales)))
    // Foreign descriptors never retain a measurement and are the independent reference.
    const reference = resolve([25.4, 25.4, 0.1, 1])
    assert.deepEqual(reference.retained, [0, 0, 0, 0])
    const { tolerances, retained } = resolvePrivate([25.4, 25.4, 0.1, 1])
    assert.deepEqual(tolerances, reference.tolerances)
    assert.ok(tolerances.flat().some((tolerance) => tolerance > 0))
    assert.ok(retained[0] > 0)
    assert.equal(retained[1], retained[0])
    assert.ok(retained[2] > retained[1])
    assert.equal(retained[3], retained[2])
})
