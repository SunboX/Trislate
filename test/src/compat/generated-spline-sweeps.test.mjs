import test from 'node:test'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { compareSplineShell } from './generated-spline-comparison.mjs'

const budgets = [
    null,
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.035, angularDeflection: 0.37 },
    { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.035 / 25.4, angularDeflection: 0.37 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.07, angularDeflection: 0.53 }
]

/**
 * Builds a cone sector whose circular rails use rational quadratic arcs or an analytic circle with a stored UV spline.
 * @param {number} start First azimuth in radians.
 * @param {boolean} splineBase Use rational quadratic splines for both rails.
 * @returns {Uint8Array} Bounded conical surface with two straight generators.
 */
function buildConeSector(start, splineBase) {
    const step = new GeneratedStepFaces()
    const angle = 0.38
    const radius = 3.25
    const sweep = Math.PI / 2
    const surface = step.add(`CONICAL_SURFACE('',${step.placement()},${radius},${angle})`)

    /**
     * Encodes a horizontal rail in increasing azimuth.
     * @param {number} z Height along the cone axis in millimetres.
     * @param {boolean} spline Whether to encode the arc as a rational spline in 3D.
     * @returns {{a: number[], b: number[], edge: [string, boolean]}} Endpoints and forward topological edge.
     */
    function rail(z, spline) {
        const r = radius + z * Math.tan(angle)
        const a = [r * Math.cos(start), r * Math.sin(start), z]
        const b = [r * Math.cos(start + sweep), r * Math.sin(start + sweep), z]
        if (spline) {
            // The tangent intersection is the middle pole, weighted by the cosine of half the sweep.
            const weight = Math.cos(sweep / 2)
            const middle = [(r * Math.cos(start + sweep / 2)) / weight, (r * Math.sin(start + sweep / 2)) / weight, z]
            const poles = [a, middle, b].map((xyz) => step.point(xyz))
            const arc = step.add(
                `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.)` +
                    'B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()' +
                    `RATIONAL_B_SPLINE_CURVE((1.,${weight},1.))REPRESENTATION_ITEM(''))`
            )
            return { a, b, edge: step.edge(arc, a, b) }
        }
        const circle = step.add(`CIRCLE('',${step.placement([0, 0, z])},${r})`)
        // The STEP V ordinate is axial height, prior to conversion to slant distance.
        const curve = step.cubic([0, 1, 2, 3].map((i) => [start + (sweep * i) / 3, z]))
        const context = step.add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''))")
        const representation = step.add(`DEFINITIONAL_REPRESENTATION('',(${curve}),${context})`)
        const pcurve = step.add(`PCURVE('',${surface},${representation})`)
        const trim = step.add(`SURFACE_CURVE('',${circle},(${pcurve}),.CURVE_3D.)`)
        return { a, b, edge: step.edge(trim, a, b) }
    }
    const first = rail(0, splineBase)
    const last = rail(2, true)
    step.face(surface, [[first.edge, step.line(first.b, last.b), ...GeneratedStepFaces.reverse([last.edge]), step.line(last.a, first.a)]])
    return step.bytes()
}

for (const [start, splineBase] of [
    [0, true],
    [(3 * Math.PI) / 2, true],
    [(3 * Math.PI) / 2, false]
]) {
    test(`conical range triangulation with ${splineBase ? 'rational' : 'mixed circular and spline'} rails starting at ${start}`, async () => {
        const bytes = buildConeSector(start, splineBase)
        for (const parameters of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.37 },
            { linearUnit: 'centimeter' },
            { linearUnit: 'inch' },
            { linearUnit: 'foot' },
            { linearUnit: 'meter' }
        ]) {
            await compareSplineShell(bytes, parameters, 1)
        }
    })
}

for (const [label, options] of [
    ['elliptic notched rail', {}],
    ['circular notched rail', { circle: true }],
    ['closed reversed circle', { circle: true, closedCompanion: true, faceSameSense: false }],
    ['inclined rational notch', { seam: 1.55, axis: [1, 2, -3], curvedTrim: true }]
]) {
    test(`periodic extrusion seam ordinates and projected frontier cuts on ${label}`, async () => {
        const bytes = buildPeriodicNotchedExtrusionFixture(options)
        for (const parameters of budgets) {
            await compareSplineShell(bytes, parameters, 1, true)
        }
    })
}

for (const options of [
    { degree: 2, rational: true, faceSense: false, cap: { first: true } },
    { degree: 3, cap: { returnSegments: 3 } },
    { degree: 3, rational: true, perturb: 1e-8, cap: { first: true, returnSegments: 2 } }
]) {
    test(`shared spline extrusion and cap retain split vertices and edge parameters for ${JSON.stringify(options)}`, async () => {
        const { bytes } = buildBsplineExtrusionWireFixture(options)
        for (const parameters of [...budgets, { linearUnit: 'meter' }, { linearUnit: 'foot' }]) {
            await compareSplineShell(bytes, parameters, 2, true)
        }
    })
}
