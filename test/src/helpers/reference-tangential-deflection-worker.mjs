import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { parentPort } from 'node:worker_threads'

/** Runs reference-captured curve walks outside the test process so a refinement stall has an external deadline. */
function evaluateCurves(rows) {
    return rows.map(({ curve, domain, settings, minimumPointCount }) => {
        const before = structuredClone({ curve, domain, settings })
        const parameters = TangentialDeflection.resolveBsplineParameters(curve, ...domain, settings, { minimumPointCount })
        const digest = createHash('sha256')
            .update(JSON.stringify(parameters, (key, value) => (Object.is(value, -0) ? '__negative_zero__' : value)))
            .digest('hex')
        assert.deepEqual({ curve, domain, settings }, before)
        return { count: parameters.length, digest }
    })
}

parentPort.once('message', (rows) => parentPort.postMessage(evaluateCurves(rows)))
