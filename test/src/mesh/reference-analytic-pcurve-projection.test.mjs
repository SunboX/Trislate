import { buildSplineNeighbors } from './generated-trim-geometry.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticCurveProjection } from '../../../src/mesh/sampler/pcurves/analytic-pcurves.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { parseStep } from '../../../src/step/parser.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import test from 'node:test'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

// Synthetic inputs and binary64 digests captured from reference pcurve construction,
// projected-curve approximation and conversion of piecewise Bézier curves to a 2D B-spline.
const cases = [
    {
        theta: 0.6,
        angle: 0.2,
        reference: 'b9c98adfbfac3b9511199298162ad4a6cfb6764bec942a64a643447400509e62',
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.526197988270509, 1.72826502893459, 0.3],
            [2.5763891318119825, 1.7626026376840733, 0.6],
            [2.6265802753534566, 1.796940246433557, 0.9],
            [2.626585294467811, 1.7969436801944323, 0.90003],
            [2.626590313582165, 1.796947113955307, 0.90006],
            [2.6265953326965192, 1.796950547716182, 0.90009]
        ]
    },
    {
        theta: 0.6,
        angle: -0.3,
        reference: '056709251b10f194a55e32932caf2e30bf9bd98f9d39d31c369f9bd19a9a6b5d',
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.3994149775934113, 1.6415281046580095, 0.3],
            [2.3228231104577874, 1.589128789130913, 0.6],
            [2.246231243322164, 1.5367294736038164, 0.9],
            [2.2462235841354503, 1.5367242336722637, 0.90003],
            [2.246215924948737, 1.536718993740711, 0.90006],
            [2.2462082657620233, 1.5367137538091584, 0.90009]
        ]
    },
    {
        theta: -0.7,
        angle: 0.2,
        reference: 'e250e3c7087a8527760ff2bfdb3ee90752c6d76a61f2bebe102efb7928934ff6',
        points: [
            [2.2945265618534654, -1.932653061713073, 0],
            [2.3410389179363564, -1.9718298787896533, 0.3],
            [2.387551274019247, -2.011006695866233, 0.6],
            [2.434063630102138, -2.0501835129428136, 0.9],
            [2.4340682813377463, -2.050187430624521, 0.90003],
            [2.4340729325733546, -2.0501913483062286, 0.90006],
            [2.4340775838089628, -2.0501952659879366, 0.90009]
        ]
    },
    {
        theta: -0.7,
        angle: -0.3,
        reference: '4baec8fc9c5ea1e45c3a6f52711b18d17fc941a486e6c9ffe93c7221028e76d7',
        points: [
            [2.2945265618534654, -1.932653061713073, 0],
            [2.223548537726124, -1.8728690967223853, 0.3],
            [2.1525705135987825, -1.8130851317316974, 0.6],
            [2.0815924894714413, -1.7533011667410097, 0.9],
            [2.0815853916690283, -1.7532951883445107, 0.90003],
            [2.081578293866616, -1.7532892099480115, 0.90006],
            [2.081571196064203, -1.7532832315515126, 0.90009]
        ]
    },
    {
        theta: 1.1,
        angle: 0.2,
        reference: 'e6002e69bb4808dd80720a98084a3b68bc76270647412d7c1d22c8b66bf2b34e',
        points: [
            [1.360788364276732, 2.6736220801843062, 0],
            [1.3883729100409645, 2.7278190828653996, 0.3],
            [1.4159574558051968, 2.7820160855464926, 0.6],
            [1.4435420015694294, 2.8362130882275856, 0.9],
            [1.443544760024006, 2.836218507927854, 0.90003],
            [1.4435475184785822, 2.836223927628122, 0.90006],
            [1.4435502769331585, 2.83622934732839, 0.90009]
        ]
    },
    {
        theta: 1.1,
        angle: -0.3,
        reference: '4bea41709655d25679333bb54d862d99a53fc9d5beadaa9205f58494dd03152d',
        points: [
            [1.360788364276732, 2.6736220801843062, 0],
            [1.318694247364954, 2.590917257468537, 0.3],
            [1.2766001304531762, 2.5082124347527675, 0.6],
            [1.2345060135413986, 2.4255076120369985, 0.9],
            [1.2345018041297073, 2.4254993415547266, 0.90003],
            [1.2344975947180161, 2.425491071072455, 0.90006],
            [1.234493385306325, 2.4254828005901836, 0.90009]
        ]
    }
]

/** Hashes all reference pole scalars and exact knot/multiplicity data. */
function digest(curve) {
    const hash = createHash('sha256')
    hash.update(JSON.stringify({ degree: curve.degree, knots: curve.knots, multiplicities: curve.multiplicities }))
    const bytes = Buffer.alloc(curve.controlPoints.length * 16)
    curve.controlPoints.forEach((point, index) => {
        bytes.writeDoubleLE(point[0], index * 16)
        bytes.writeDoubleLE(point[1], index * 16 + 8)
    })
    hash.update(bytes)
    return hash.digest('hex')
}

/** Reads the stored working curve on a surface after transferring this synthetic cubic as a complete wire. */
function projectWireCurve(surface, points, lengthUnitScale = 1) {
    const pointIds = points.map((_, index) => '#' + (index + 2))
    const entities = points.map((point, index) => `${pointIds[index]}=CARTESIAN_POINT('',(${point.join(',')}));`)
    entities.push(`#1=B_SPLINE_CURVE_WITH_KNOTS('',3,(${pointIds.join(',')}),.UNSPECIFIED.,.F.,.F.,(4,3,4),(0.,1.,2.),.UNSPECIFIED.);`)
    const linked = StepEntityLinker.link(parseStep(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${entities.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`))
    const edge = {
        id: 1,
        curve: linked.entities.get(1),
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curveMatchesEdgeOrientation: true,
        start: points[0],
        end: points.at(-1),
        transferredParameterRange: [0, 2]
    }
    const wire = { id: 1, sameSense: true, bounds: [{ sameSense: true, edges: [edge] }] }
    return CylinderWirePcurveContext.buildContext(wire, surface, { lengthUnitScale }).entries[0].pcurve
}

for (const entry of cases) {
    test(`reference uneven B-spline cone projection: direction ${entry.theta}, angle ${entry.angle}`, () => {
        const surface = {
            type: 'cone',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius: 3,
            semiAngle: entry.angle
        }
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: entry.points,
            knotVector: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
            domain: [0, 2]
        }
        assert.equal(AnalyticCurveProjection.hasUnevenParameterization(curve, curve.domain), true)
        const actual = AnalyticCurveProjection.build(curve, surface, curve.domain)
        assert.ok(actual)
        assert.equal(digest(actual.workingUnitPcurve), entry.reference)
        assert.equal(digest(projectWireCurve(surface, entry.points)), entry.reference)
    })
}

test('ordinary B-spline parameter speed retains the existing projection path', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [
            [1, 1, 0],
            [2, 1, 0],
            [3, 1, 0]
        ],
        knotVector: [0, 0, 1, 2, 2],
        domain: [0, 2]
    }
    assert.equal(AnalyticCurveProjection.hasUnevenParameterization(curve, curve.domain), false)
})

// Synthetic cylinder references captured with the same reference projection diagnostics.
const cylinderCases = [
    {
        theta: 0.6,
        radius: 1,
        points: [
            [0.8253356149096783, 0.5646424733950354, 0],
            [0.8253356149096783, 0.5646424733950354, 0.3],
            [0.8253356149096783, 0.5646424733950354, 0.6],
            [0.8253356149096783, 0.5646424733950354, 0.9],
            [0.8253356149096783, 0.5646424733950354, 0.90003],
            [0.8253356149096783, 0.5646424733950354, 0.90006],
            [0.8253356149096783, 0.5646424733950354, 0.90009]
        ],
        reference: '41bf4416a8e9b93bd7d842e40cd1d259765613d7eeaa2cbf1aa8358a4105e003'
    },
    {
        theta: 0.6,
        radius: 3,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.476006844729035, 1.6939274201851062, 0.3],
            [2.476006844729035, 1.6939274201851062, 0.6],
            [2.476006844729035, 1.6939274201851062, 0.9],
            [2.476006844729035, 1.6939274201851062, 0.90003],
            [2.476006844729035, 1.6939274201851062, 0.90006],
            [2.476006844729035, 1.6939274201851062, 0.90009]
        ],
        reference: '41bf4416a8e9b93bd7d842e40cd1d259765613d7eeaa2cbf1aa8358a4105e003'
    },
    {
        theta: -0.7,
        radius: 1,
        points: [
            [0.7648421872844885, -0.644217687237691, 0],
            [0.7648421872844885, -0.644217687237691, 0.3],
            [0.7648421872844885, -0.644217687237691, 0.6],
            [0.7648421872844885, -0.644217687237691, 0.9],
            [0.7648421872844885, -0.644217687237691, 0.90003],
            [0.7648421872844885, -0.644217687237691, 0.90006],
            [0.7648421872844885, -0.644217687237691, 0.90009]
        ],
        reference: 'd77421b4811dd70995f8e1ef1be08fa22013a2eb6644043f4ff118c63275254b'
    },
    {
        theta: -0.7,
        radius: 3,
        points: [
            [2.2945265618534654, -1.932653061713073, 0],
            [2.2945265618534654, -1.932653061713073, 0.3],
            [2.2945265618534654, -1.932653061713073, 0.6],
            [2.2945265618534654, -1.932653061713073, 0.9],
            [2.2945265618534654, -1.932653061713073, 0.90003],
            [2.2945265618534654, -1.932653061713073, 0.90006],
            [2.2945265618534654, -1.932653061713073, 0.90009]
        ],
        reference: 'd77421b4811dd70995f8e1ef1be08fa22013a2eb6644043f4ff118c63275254b'
    },
    {
        theta: 1.1,
        radius: 1,
        points: [
            [0.4535961214255773, 0.8912073600614354, 0],
            [0.4535961214255773, 0.8912073600614354, 0.3],
            [0.4535961214255773, 0.8912073600614354, 0.6],
            [0.4535961214255773, 0.8912073600614354, 0.9],
            [0.4535961214255773, 0.8912073600614354, 0.90003],
            [0.4535961214255773, 0.8912073600614354, 0.90006],
            [0.4535961214255773, 0.8912073600614354, 0.90009]
        ],
        reference: '54ab86560f237897db1fc069da7499904ac434a066ffc95f5a6e0197185f5fcf'
    },
    {
        theta: 1.1,
        radius: 3,
        points: [
            [1.360788364276732, 2.6736220801843062, 0],
            [1.360788364276732, 2.6736220801843062, 0.3],
            [1.360788364276732, 2.6736220801843062, 0.6],
            [1.360788364276732, 2.6736220801843062, 0.9],
            [1.360788364276732, 2.6736220801843062, 0.90003],
            [1.360788364276732, 2.6736220801843062, 0.90006],
            [1.360788364276732, 2.6736220801843062, 0.90009]
        ],
        reference: '54ab86560f237897db1fc069da7499904ac434a066ffc95f5a6e0197185f5fcf'
    }
]

for (const entry of cylinderCases) {
    test(`reference uneven B-spline cylinder projection: direction ${entry.theta}, radius ${entry.radius}`, () => {
        const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: entry.radius }
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: entry.points,
            knotVector: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
            domain: [0, 2]
        }
        const actual = AnalyticCurveProjection.build(curve, surface, curve.domain)
        assert.ok(actual)
        assert.equal(digest(actual.workingUnitPcurve), entry.reference)
        assert.equal(digest(projectWireCurve(surface, entry.points)), entry.reference)
    })
}

test('uneven shared B-spline edges retain reference coarse-mesh normals and connectivity', { timeout: 240000 }, async () => {
    const bytes = buildSplineNeighbors({ speed: 4, height: 3 }).bytes
    const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 1 }
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const source = await ReadStepFile(bytes, parameters)
    const expected = reference.ReadStepFile(bytes, parameters)
    const comparison = compareReferenceResults(source, expected, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
})

// Each digest was captured from reference after applying the corresponding STEP unit scale.
const unitCases = [
    {
        type: 'cone',
        scale: 0.001,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.526197988270509, 1.72826502893459, 0.3],
            [2.5763891318119825, 1.7626026376840733, 0.6],
            [2.6265802753534566, 1.796940246433557, 0.9],
            [2.626597005734637, 1.7969516923031403, 0.9001],
            [2.6266137361158175, 1.7969631381727236, 0.9002],
            [2.626630466496998, 1.7969745840423066, 0.9003]
        ],
        reference: '78a32f158e900480c8ec2211805261daed1f8d26ab242f7340e263fd262556c9'
    },
    {
        type: 'cone',
        scale: 1,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.526197988270509, 1.72826502893459, 0.3],
            [2.5763891318119825, 1.7626026376840733, 0.6],
            [2.6265802753534566, 1.796940246433557, 0.9],
            [2.626597005734637, 1.7969516923031403, 0.9001],
            [2.6266137361158175, 1.7969631381727236, 0.9002],
            [2.626630466496998, 1.7969745840423066, 0.9003]
        ],
        reference: '9966a04ef1e393129353549aea262875275c46b1338d1f3f0cac497ed7775d7c'
    },
    {
        type: 'cone',
        scale: 25.4,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.526197988270509, 1.72826502893459, 0.3],
            [2.5763891318119825, 1.7626026376840733, 0.6],
            [2.6265802753534566, 1.796940246433557, 0.9],
            [2.626597005734637, 1.7969516923031403, 0.9001],
            [2.6266137361158175, 1.7969631381727236, 0.9002],
            [2.626630466496998, 1.7969745840423066, 0.9003]
        ],
        reference: 'aa145000b0387ce79b9a19f5d6cffab484ce20a5cbfe799216b81b10e53e004e'
    },
    {
        type: 'cylinder',
        scale: 0.001,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.476006844729035, 1.6939274201851062, 0.3],
            [2.476006844729035, 1.6939274201851062, 0.6],
            [2.476006844729035, 1.6939274201851062, 0.9],
            [2.476006844729035, 1.6939274201851062, 0.9001],
            [2.476006844729035, 1.6939274201851062, 0.9002],
            [2.476006844729035, 1.6939274201851062, 0.9003]
        ],
        reference: '57342662b2c61429b5788f730b968152305de3df97beb756ccaf7854c2462ce6'
    },
    {
        type: 'cylinder',
        scale: 1,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.476006844729035, 1.6939274201851062, 0.3],
            [2.476006844729035, 1.6939274201851062, 0.6],
            [2.476006844729035, 1.6939274201851062, 0.9],
            [2.476006844729035, 1.6939274201851062, 0.9001],
            [2.476006844729035, 1.6939274201851062, 0.9002],
            [2.476006844729035, 1.6939274201851062, 0.9003]
        ],
        reference: 'a7c97ed8f7df9993dadbf5d0443ee5c6575d34fef361166068411189bf23bb41'
    },
    {
        type: 'cylinder',
        scale: 25.4,
        points: [
            [2.476006844729035, 1.6939274201851062, 0],
            [2.476006844729035, 1.6939274201851062, 0.3],
            [2.476006844729035, 1.6939274201851062, 0.6],
            [2.476006844729035, 1.6939274201851062, 0.9],
            [2.476006844729035, 1.6939274201851062, 0.9001],
            [2.476006844729035, 1.6939274201851062, 0.9002],
            [2.476006844729035, 1.6939274201851062, 0.9003]
        ],
        reference: '390e2ea1b5ce6ae2218e1f9c9d0365733db3b98442ab20e1ad08387eefde40de'
    }
]

for (const entry of unitCases) {
    test(`reference ${entry.type} pcurve fitting in working scale ${entry.scale}`, () => {
        const surface = {
            type: entry.type,
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius: 3,
            ...(entry.type === 'cone' ? { semiAngle: 0.2 } : {})
        }
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: entry.points,
            knotVector: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
            domain: [0, 2]
        }
        const actual = AnalyticCurveProjection.build(curve, surface, curve.domain, { lengthUnitScale: entry.scale })
        assert.ok(actual)
        assert.equal(digest(actual.workingUnitPcurve), entry.reference)
        assert.equal(digest(projectWireCurve(surface, entry.points, entry.scale)), entry.reference)
    })
}

test('apex-crossing cone control hull retains the established projection path', () => {
    const surface = {
        type: 'cone',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 3,
        semiAngle: 0.2
    }
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [-20, -15, -10, -5, -4.9999, -4.9998, -4.9997].map((z) => [1, 1, z]),
        knotVector: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
        domain: [0, 2]
    }
    assert.equal(AnalyticCurveProjection.hasUnevenParameterization(curve, curve.domain), true)
    assert.equal(AnalyticCurveProjection.build(curve, surface, curve.domain), null)
})

test('reference analytic pcurve cache retains independent geometry for repeated owners', () => {
    const entry = cases[0]
    const surface = {
        type: 'cone',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 3,
        semiAngle: entry.angle
    }
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: entry.points.map((point) => point.slice()),
        knotVector: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
        domain: [0, 2]
    }
    PcurveCache.withScope(() => {
        const first = AnalyticCurveProjection.build(curve, surface, curve.domain)
        assert.equal(digest(first.workingUnitPcurve), entry.reference)
        first.workingUnitPcurve.controlPoints[0][0] = 999
        first.controlPoints[0][0] = 999
        const second = AnalyticCurveProjection.build(curve, surface, curve.domain)
        assert.equal(digest(second.workingUnitPcurve), entry.reference)
        assert.equal(second.usesAnalyticProjection, true)
        assert.notEqual(second.controlPoints[0][0], 999)
    })
})

test('reference speed decision cache respects geometry, interval and working scale', () => {
    const curve = { type: 'bspline_curve', controlPoints: [[1, 2, 3]] }
    let calls = 0
    const evaluate = () => {
        calls += 1
        return false
    }
    PcurveCache.withScope(() => {
        assert.equal(PcurveCache.resolveUnevenParameterization(curve, [0, 1], 1, evaluate), false)
        assert.equal(PcurveCache.resolveUnevenParameterization(curve, [0, 1], 1, evaluate), false)
        curve.controlPoints[0][0] = 2
        assert.equal(PcurveCache.resolveUnevenParameterization(curve, [0, 1], 1, evaluate), false)
        assert.equal(PcurveCache.resolveUnevenParameterization(curve, [0, 2], 1, evaluate), false)
        assert.equal(PcurveCache.resolveUnevenParameterization(curve, [0, 2], 0.001, evaluate), false)
        assert.equal(calls, 4)
    })
})
