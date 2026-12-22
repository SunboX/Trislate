// node examples/node/inspect.mjs test/testfiles/step-scenes/gear-array.step
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'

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

try {
    // Node puts its own path and the script name first. The model path is the next argument.
    const path = process.argv[2]
    if (!path || process.argv.length !== 3) {
        throw new Error('Usage: node inspect.mjs <model>')
    }
    // readFile reads the bytes from disk. Trislate's ReadFile selects the parser using the extension without its dot.
    const format = extname(path).slice(1)
    const model = await ReadFile(format, await readFile(path), { fileName: basename(path) })
    if (!model.success) {
        throw new Error(model.error ?? 'Unsupported format or invalid model')
    }

    // Count each mesh once. Each vertex uses three coordinates and each triangle uses three vertex indices.
    // Count CAD faces separately because one face can span many triangles.
    let vertices = 0
    let triangles = 0
    let faces = 0
    for (const mesh of model.meshes) {
        vertices += mesh.attributes.position.array.length / 3
        triangles += mesh.index.array.length / 3
        faces += mesh.brep_faces.length
    }
    console.log(`Meshes     ${model.meshes.length}`)
    console.log(`Vertices   ${vertices}`)
    console.log(`Triangles  ${triangles}`)
    console.log(`CAD faces  ${faces}`)
    console.log('\nAssembly')

    // Start with the whole assembly. Indent each child one level farther to show which part it belongs to.
    const stack = [{ node: model.root, depth: 0 }]
    while (stack.length) {
        const { node, depth } = stack.pop()
        const indent = '  '.repeat(depth)
        const name = node.name || (depth === 0 ? basename(path) : 'Unnamed part')
        // Remove control characters so a name from the file cannot insert line breaks or terminal commands.
        console.log(indent + name.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '))
        // Each node stores indices into the model's shared mesh list. The first mesh is at index 0.
        for (const index of node.meshes) {
            const mesh = model.meshes[index]
            console.log(`${indent}  Mesh ${index + 1} · ${mesh.index.array.length / 3} triangles`)
        }
        // pop() removes the last item, so pushing children in reverse keeps the printed tree in file order.
        for (let i = node.children.length - 1; i >= 0; i--) {
            stack.push({ node: node.children[i], depth: depth + 1 })
        }
    }
} catch (error) {
    console.error(error.message)
    process.exitCode = 1
}
