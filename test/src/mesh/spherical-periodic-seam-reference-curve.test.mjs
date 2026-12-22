import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildSphericalPoleMeridian } from '../../../src/mesh/sampler/sphere/patches/boundaries/pole-meridian.mjs'
import { SphericalPoleSeam } from '../../../src/mesh/sampler/sphere/patches/boundaries/pole-seam-anchor.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Tessellates the generated seam through the north pole and reads its classifier walk.
 *
 * @param {object} surface Spherical surface descriptor.
 * @param {object} settings Reference edge meshing settings.
 * @param {number[]} startUv First seam branch and latitude.
 * @returns {{position: number[], uv: number[]}[]} Ordered seam samples excluding the first point of each chain.
 */
function samplePoleSeam(surface, settings, startUv) {
    const end = { uv: startUv, position: AnalyticGeometry.evaluateSurface(surface, startUv).position }
    const start = { uv: [0, startUv[1]], position: end.position }
    const seam = SphericalPoleSeam.resolvePoleSeamAnchor(startUv[0])
    const meridian = buildSphericalPoleMeridian(surface, settings, seam, end, start, Math.PI / 2)
    return meridian.classifier.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(1))
}

test('reference meridian approximation tolerance is measured in transferred working units', () => {
    const lengthUnitScale = 25.4
    const surface = {
        type: 'sphere',
        origin: [0, 0, 0],
        xAxis: [0, 0, -1],
        yAxis: [1, 0, 0],
        zAxis: [0, -1, 0],
        radius: 0.325 / lengthUnitScale
    }
    const samples = samplePoleSeam(surface, {
        lengthUnitScale,
        linearDeflection: 0.00734121719713452 / lengthUnitScale,
        angularDeflection: 0.5,
        minimumCurveLength: 0.000734121719713452 / lengthUnitScale
    }, [Math.PI * 2, -8.881784197001252e-16]).filter((sample) => sample.uv[0] === Math.PI * 2)
    assert.equal(samples.length, 7, 'Reference retained meridian points')
    assert.ok(Math.abs(samples[0].uv[1] - 0.24350483331293282) < 1e-10, 'Reference meridian parameter in either STEP unit')
    const evaluatedPosition = [0, -0.0783589062502252, -0.31541251372810797]
    assert.ok(Math.hypot(...samples[0].position.map((value, axis) => value * lengthUnitScale - evaluatedPosition[axis])) < 1e-10)
})

test('generated sphere seams retain the reference approximated meridian at default deflection', () => {
    const surface = {
        type: 'sphere',
        origin: [-0.9250000000000008, 0.6250000000000001, 0],
        xAxis: [0, 0, -1],
        yAxis: [1, 0, 0],
        zAxis: [0, -1, 0],
        radius: 0.325
    }
    const expected = [
        {
            uv: [6.283185307179586, 0.24350483331293282],
            position: [-0.9250000000000006, 0.5466410937497749, -0.31541251372810797]
        },
        {
            uv: [6.283185307179586, 0.48700966662586653],
            position: [-0.9250000000000004, 0.47290456117211777, -0.28721409318422114]
        },
        {
            uv: [6.283185307179586, 0.7305144999388001],
            position: [-0.9250000000000007, 0.40814267687722317, -0.24207000020914632]
        },
        {
            uv: [6.283185307179586, 0.9740193332517337],
            position: [-0.9250000000000008, 0.35617617003517693, -0.18264363910553968]
        },
        {
            uv: [6.283185307179586, 1.2175241665646672],
            position: [-0.9250000000000008, 0.3200699931893462, -0.11244001366186498]
        },
        {
            uv: [6.283185307179586, 1.3941602466797818],
            position: [-0.9250000000000008, 0.305056523323798, -0.05710828076655389]
        },
        {
            uv: [6.283185307179586, 1.5707963267948966],
            position: [-0.9250000000000008, 0.3000000000000002, -2.0920291861780675e-18]
        }
    ]
    const meshing = { linearDeflection: 0.00734121719713452, angularDeflection: 0.5, minimumCurveLength: 0.000734121719713452 }
    const samples = samplePoleSeam(surface, meshing, [Math.PI * 2, -8.881784197001252e-16])
        .filter((sample) => sample.uv[0] === Math.PI * 2)
    assert.equal(samples.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Math.abs(samples[index].uv[1] - expected[index].uv[1]) < 1e-10, 'Reference meridian parameter')
        assert.ok(Math.hypot(...samples[index].position.map((value, axis) => value - expected[index].position[axis])) < 1e-10, 'Reference approximated meridian point')
    }
})

test('generated sphere seams retain the reference approximated meridian at fine deflection', () => {
    const surface = {
        type: 'sphere',
        origin: [-0.9250000000000008, 0.6250000000000001, 0],
        xAxis: [0, 0, -1],
        yAxis: [1, 0, 0],
        zAxis: [0, -1, 0],
        radius: 0.325
    }
    const expected = [
        {
            uv: [6.283185307179586, 0.110952867409099],
            position: [-0.9250000000000008, 0.5890145188779538, -0.3230018200230307]
        },
        {
            uv: [6.283185307179586, 0.21081044807728888],
            position: [-0.9250000000000007, 0.5569933563221301, -0.31780541533668794]
        },
        {
            uv: [6.283185307179586, 0.3217468849100528],
            position: [-0.9250000000000005, 0.52222734952435, -0.3083226928107848]
        },
        {
            uv: [6.283185307179586, 0.43268539014117535],
            position: [-0.9250000000000004, 0.48872409641937187, -0.2950489238247705]
        },
        {
            uv: [6.283185307179586, 0.5436258474665053],
            position: [-0.9250000000000005, 0.45689588775704637, -0.27814735906813326]
        },
        {
            uv: [6.283185307179586, 0.6545668683066451],
            position: [-0.9250000000000006, 0.4271346406714828, -0.2578260352996904]
        },
        {
            uv: [6.283185307179586, 0.7655075359221346],
            position: [-0.9250000000000007, 0.3998064773287029, -0.23433494236439717]
        },
        {
            uv: [6.283185307179586, 0.8764478584606518],
            position: [-0.9250000000000008, 0.3752472097452747, -0.20796278397767137]
        },
        {
            uv: [6.283185307179586, 0.9873883598303326],
            position: [-0.9250000000000008, 0.3537585008870079, -0.17903350909806473]
        },
        {
            uv: [6.283185307179586, 1.0983293101574338],
            position: [-0.9250000000000008, 0.3356044566977078, -0.14790261599974255]
        },
        {
            uv: [6.283185307179586, 1.2092701272457516],
            position: [-0.9250000000000008, 0.32100847776969077, -0.11495308227525955]
        },
        {
            uv: [6.283185307179586, 1.3202094664033912],
            position: [-0.9250000000000008, 0.3101503398840855, -0.08059068771320765]
        },
        {
            uv: [6.283185307179586, 1.4311464586178588],
            position: [-0.9250000000000008, 0.30316364389584194, -0.04523849765329063]
        },
        {
            uv: [6.283185307179586, 1.5009713927063777],
            position: [-0.9250000000000008, 0.3007918299652313, -0.022674530170636146]
        },
        {
            uv: [6.283185307179586, 1.5707963267948966],
            position: [-0.9250000000000008, 0.3000000000000002, -2.0920291861780675e-18]
        }
    ]
    const meshing = { linearDeflection: 0.001, angularDeflection: 0.5, minimumCurveLength: 0.0001 }
    const samples = samplePoleSeam(surface, meshing, [Math.PI * 2, -8.881784197001252e-16])
        .filter((sample) => sample.uv[0] === Math.PI * 2)
    assert.equal(samples.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Math.abs(samples[index].uv[1] - expected[index].uv[1]) < 1e-10, 'Reference meridian parameter')
        assert.ok(Math.hypot(...samples[index].position.map((value, axis) => value - expected[index].position[axis])) < 1e-10, 'Reference approximated meridian point')
    }
})
