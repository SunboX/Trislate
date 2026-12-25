import { loadReader } from 'https://cdn.jsdelivr.net/npm/trislate@1.3.2/src/api/load-reader.mjs'
import { prepareImportResultTransfer } from 'https://cdn.jsdelivr.net/npm/trislate@1.3.2/src/browser/import-result-transfer.mjs'

// A dedicated worker keeps a large file from blocking camera interaction with other models.
// Only the local File crosses the worker boundary. Its name is never resolved as a URL.
self.onmessage = async ({ data: file }) => {
    let read
    try {
        // The page starts this worker together with its file, so only the modules for that format are loaded.
        read = await loadReader(file.name.split('.').pop())
    } catch {
        self.postMessage({ error: 'Could not start Trislate. Check your connection and reload.' })
        return
    }
    try {
        const bytes = await file.arrayBuffer()
        const start = performance.now()
        const result = await read(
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
