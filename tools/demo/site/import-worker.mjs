import { ReadFile, prepareImportResultTransfer } from 'https://cdn.jsdelivr.net/npm/trislate@1.0.0/dist/src/index.mjs'

// A dedicated worker keeps a large file from blocking camera interaction with other models.
// Only the local File crosses the worker boundary. Its name is never resolved as a URL.
self.onmessage = async ({ data: file }) => {
    try {
        const format = file.name.split('.').pop().toLowerCase()
        const bytes = await file.arrayBuffer()
        const start = performance.now()
        const result = await ReadFile(
            format,
            bytes,
            { fileName: file.name },
            {
                onProgress: ({ progress }) => self.postMessage({ progress })
            }
        )
        const duration = performance.now() - start
        if (!result.success || !result.meshes.some((mesh) => mesh.index.array.length)) {
            throw new Error('Empty model')
        }
        const payload = prepareImportResultTransfer(result)
        self.postMessage({ meshes: payload.result.meshes, duration }, payload.transfer)
    } catch {
        self.postMessage({ error: 'No triangles found. Check the file contents and format.' })
    }
}
