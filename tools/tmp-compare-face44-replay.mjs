import fs from 'node:fs'

/**
 * Returns a canonical orientation-independent triangle key.
 *
 * @param {number[]} triangle Triangle node indices.
 * @returns {string} Canonical triangle key.
 */
function triangleKey(triangle) {
    return triangle.slice().sort((left, right) => left - right).join(':')
}

/**
 * Chunks a flat index array into triangles.
 *
 * @param {number[]} indices Flat triangle indices.
 * @returns {number[][]} Triangle triplets.
 */
function triangles(indices) {
    return Array.from({ length: indices.length / 3 }, (_, index) => indices.slice(index * 3, index * 3 + 3))
}

/**
 * Converts a raw JS UV position to the scaled reference meshing coordinates.
 *
 * @param {number[]} uv Raw UV coordinates.
 * @param {object} scale Reference range scale.
 * @returns {number[]} Scaled coordinates.
 */
function scaleUv(uv, scale) {
    return [(uv[0] - scale.rangeU[0]) / scale.gridStepU, (uv[1] - scale.rangeV[0]) / scale.gridStepV]
}

/**
 * Finds the nearest reference node for a scaled JS node.
 *
 * @param {number[]} position Scaled JS position.
 * @param {number[][]} referenceNodes Reference UV nodes.
 * @returns {{ index: number, distance: number }} Nearest reference node and distance.
 */
function nearestNode(position, referenceNodes) {
    return referenceNodes
        .map((node, index) => ({ index, distance: Math.hypot(node[0] - position[0], node[1] - position[1]) }))
        .sort((left, right) => left.distance - right.distance)[0]
}

const reference = JSON.parse(fs.readFileSync('/tmp/reference-face44-replay.json', 'utf8'))
const js = JSON.parse(fs.readFileSync('/tmp/js-face44-replay.json', 'utf8'))

for (let stepIndex = 0; stepIndex < reference.surfaceNodeReplay.length; stepIndex += 1) {
    const referenceStep = reference.surfaceNodeReplay[stepIndex]
    const jsStep = js.preControlReplay[stepIndex]
    const mappings = jsStep.positions.map((uv) => nearestNode(scaleUv(uv, js.rangeScale), referenceStep.uvNodes))
    const referenceKeys = new Set(triangles(referenceStep.triangles).map(triangleKey))
    const jsKeys = new Set(triangles(jsStep.indices).map((triangle) => triangleKey(triangle.map((index) => mappings[index].index))))
    const referenceOnly = [...referenceKeys].filter((key) => !jsKeys.has(key)).sort()
    const jsOnly = [...jsKeys].filter((key) => !referenceKeys.has(key)).sort()

    process.stdout.write(
        `${JSON.stringify(
            {
                step: stepIndex + 1,
                referenceUv: referenceStep.uv,
                jsUv: jsStep.uv,
                maxNodeDistance: Math.max(...mappings.map((mapping) => mapping.distance)),
                mappings,
                nodeDeltas:
                    stepIndex === 0
                        ? jsStep.positions.map((uv, index) => {
                              const referenceNode = referenceStep.uvNodes[mappings[index].index]
                              const referenceUv = [
                                  referenceNode[0] * reference.rangeSplitterDelta[0] + reference.rangeSplitterRangeMin[0],
                                  referenceNode[1] * reference.rangeSplitterDelta[1] + reference.rangeSplitterRangeMin[1]
                              ]
                              return {
                                  jsIndex: index,
                                  referenceIndex: mappings[index].index,
                                  jsUv: uv,
                                  referenceUv,
                                  delta: [uv[0] - referenceUv[0], uv[1] - referenceUv[1]]
                              }
                          })
                        : undefined,
                referenceOnly,
                jsOnly,
                referenceShotTriangles: referenceStep.shotTriangleUvs,
                referenceDeletedTriangles: referenceStep.deletedTriangleUvs,
                jsReplayOutcomes: jsStep.replayOutcomes
            },
            null,
            2
        )}\n`
    )
}
