import { parentPort, workerData } from 'node:worker_threads'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'

const { bytes, parameters, cloneJobs, sourceFaceId = null } = workerData
const options = cloneJobs
    ? {
          parallelMesh: {
              /** Reconstructs all topology and geometry through the supported independent-job boundary. */
              async runMeshJobs(jobs, runJob) {
                  if (sourceFaceId !== null) {
                      const owner = jobs.find((job) => job.faces.some((face) => face.id === sourceFaceId))
                      return await Promise.all(
                          jobs.map(async (job) =>
                              job === owner
                                  ? structuredClone(
                                        await runJob(
                                            structuredClone({ ...job, faces: job.faces.filter((face) => face.id === sourceFaceId) })
                                        )
                                    )
                                  : { ...job, mesh: null }
                          )
                      )
                  }
                  return await Promise.all(jobs.toReversed().map(async (job) => structuredClone(await runJob(structuredClone(job)))))
              }
          }
      }
    : undefined
parentPort.postMessage(await ReadStepFile(bytes, parameters, options))
