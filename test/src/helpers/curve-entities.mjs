import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Formats a coordinate triplet as a STEP aggregate.
 *
 * @param {number[]} values Coordinates.
 * @returns {string} STEP list with real literals.
 */
function formatTriplet(values) {
    return `(${values.map((value) => (Number.isInteger(value) ? `${value}.` : String(value).toUpperCase())).join(',')})`
}

/**
 * Creates linked STEP entities for circle and line descriptors, so synthetic edges own a transferable curve.
 *
 * @param {object[]} curves Circle descriptors (`origin`, `xAxis`, `zAxis`, `radius`) or line descriptors (`origin`, `direction`).
 * @returns {object[]} Linked curve entities in input order.
 */
export function linkCurveEntities(curves) {
    const rows = []
    for (const [index, curve] of curves.entries()) {
        const id = (index + 1) * 10
        rows.push(`#${id + 1}=CARTESIAN_POINT('',${formatTriplet(curve.origin)});`)
        if (curve.type === 'circle') {
            rows.push(`#${id + 2}=DIRECTION('',${formatTriplet(curve.zAxis)});`)
            rows.push(`#${id + 3}=DIRECTION('',${formatTriplet(curve.xAxis)});`)
            rows.push(`#${id + 4}=AXIS2_PLACEMENT_3D('',#${id + 1},#${id + 2},#${id + 3});`)
            rows.push(`#${id}=CIRCLE('',#${id + 4},${formatTriplet([curve.radius]).slice(1, -1)});`)
        } else {
            rows.push(`#${id + 2}=DIRECTION('',${formatTriplet(curve.direction)});`)
            rows.push(`#${id + 3}=VECTOR('',#${id + 2},1.);`)
            rows.push(`#${id}=LINE('',#${id + 1},#${id + 3});`)
        }
    }
    const header = [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION((''),'2;1');",
        "FILE_NAME('','',(''),(''),'','','');",
        "FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));",
        'ENDSEC;'
    ].join('\n')
    const linked = StepEntityLinker.link(parseStep(`${header}\nDATA;\n${rows.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`))
    return curves.map((unused, index) => linked.entities.get((index + 1) * 10))
}
