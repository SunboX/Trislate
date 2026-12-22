// node examples/node/to-obj.mjs test/testfiles/step-scenes/gear.step > gear.obj
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'

// After running npm install trislate in your project, you can replace this block with one line.
// import { ReadFile } from 'trislate'
// The fallback also lets you run this script directly from the Trislate repository.
let entry
try {
    entry = import.meta.resolve('trislate')
} catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') {
        throw error
    }
    entry = new URL('../../dist/src/index.mjs', import.meta.url)
}
const { ReadFile } = await import(entry)

/**
 * Stream placed vertices and indexed triangles as one Wavefront OBJ object per mesh.
 * @param {{attributes: {position: {array: number[]}}, index: {array: number[]}}[]} meshes Imported meshes in output order.
 * @yields {string} A complete object, vertex or face record, including the newline.
 * @returns {Generator<string, void, unknown>} Geometry records without materials or normals.
 */
function* objRecords(meshes) {
    // OBJ counts vertices from 1 across the whole file. Trislate starts each mesh at 0.
    let first = 1
    for (const [index, mesh] of meshes.entries()) {
        const positions = mesh.attributes.position.array
        const indices = mesh.index.array
        // Each yield sends one line to the output stream. "o" names an object and "v" gives a vertex's x, y and z.
        yield `o mesh_${index + 1}\n`
        for (let i = 0; i < positions.length; i += 3) {
            yield `v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}\n`
        }
        // "f" joins three vertices into a triangle. Keep their order so the face still points the same way.
        for (let i = 0; i < indices.length; i += 3) {
            yield `f ${first + indices[i]} ${first + indices[i + 1]} ${first + indices[i + 2]}\n`
        }
        // If this mesh used vertices 1 through 8, index 0 in the next mesh must refer to OBJ vertex 9.
        first += positions.length / 3
    }
}

try {
    // The shell handles "> model.obj". Only the input path reaches this script as an argument.
    const path = process.argv[2]
    if (!path || process.argv.length !== 3) {
        throw new Error('Usage: node to-obj.mjs <model> > model.obj')
    }
    // readFile loads the bytes from disk. Pass the extension without its dot to choose the Trislate reader.
    const format = extname(path).slice(1)
    const model = await ReadFile(format, await readFile(path), { fileName: basename(path) })
    // A valid CAD file can contain only curves. This example exports triangles, so it needs at least one.
    if (!model.success || !model.meshes.some((mesh) => mesh.index.array.length)) {
        throw new Error(model.error ?? 'No triangles to export')
    }
    // Stream the records as the destination accepts them, avoiding a second full copy of the model as text.
    await pipeline(objRecords(model.meshes), process.stdout)
} catch (error) {
    // console.error writes to stderr, keeping error messages out of the OBJ file.
    console.error(error.message)
    process.exitCode = 1
}
