/**
 * Tracks oriented free edges during traversal of a connected shell.
 *
 * A face meeting both good and bad boundary orientations is added to the error
 * sequence. Orientation repair then returns without replacing the shell, so
 * the caller must keep the transferred shell, including its original face order.
 *
 * @param {{edges: {key: string, forward: boolean}[]}[]} records Faces in DFS order.
 * @param {Set<string>} multiConnectedEdges Edges excluded from the orientable shell scan.
 * @returns {{changed: boolean, failed: boolean, reversedRecords: Set<object>}} Successful reversals and failure status.
 */
export function inspectShellOrientation(records, multiConnectedEdges = new Set()) {
    const pending = records.slice()
    const processed = new Map()
    const reversedRecords = new Set()
    let changed = false
    let faceCount = 1
    let index = 0
    while (index < pending.length) {
        const temporary = new Map()
        let good = 0
        let bad = 0
        for (const edge of pending[index].edges) {
            if (multiConnectedEdges.has(edge.key)) {
                continue
            }
            const pair = processed.get(edge.key)
            if (!pair) {
                const orientations = temporary.get(edge.key) ?? [false, false]
                orientations[edge.forward ? 0 : 1] = true
                temporary.set(edge.key, orientations)
                continue
            }
            if (pair[edge.forward ? 0 : 1]) {
                bad += 1
            } else if (pair[edge.forward ? 1 : 0]) {
                good += 1
            }
            // The solver consumes the stored forward occurrence first, even when the
            // current occurrence is reversed. A repeated seam can store both flags.
            if (pair[0]) {
                pair[0] = false
            } else if (pair[1]) {
                pair[1] = false
            }
            if (!pair[0] && !pair[1]) {
                processed.delete(edge.key)
            }
        }
        if (records.length > 1 && globalThis.process?.env?.TRACE_CAD_SHELL_ORIENTATION === '1') {
            console.error('TRACE_SHELL_REPAIR', JSON.stringify({ faceId: pending[index].face?.id, good, bad }))
        }
        if (good && bad) {
            return { changed, failed: true, reversedRecords }
        }
        if (!good && !bad && temporary.size === 0) {
            index += 1
            continue
        }
        if (good || bad || faceCount === 1) {
            for (const [key, pair] of temporary) {
                processed.set(key, bad ? [!pair[0], !pair[1]] : pair)
            }
            changed ||= bad > 0
            if (bad > 0) {
                reversedRecords.add(pending[index])
            }
            pending.splice(index, 1)
            faceCount += 1
            index = 0
        } else {
            index += 1
        }
    }
    return { changed, failed: false, reversedRecords }
}
