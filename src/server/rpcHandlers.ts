import { promises as fs } from 'node:fs';
import { imageMime } from '../../electron/services/fsUtils';
import {
  importPackageResults,
  importSDStudioResults,
  readPackageManifest,
} from '../../electron/services/PackageImport';
import type { Library as LibraryData, Reference, Vibe } from '../core/domain/types';
import { toQueueView } from '../core/jobs/QueueView';
import { toGenerationSummary } from '../core/model/generationSummary';
import type { BorderLineRequest } from '../core/model/lineFix';
import { findInRecord, type GenerationFindHit } from '../core/model/promptFields';
import {
  exportQualitySchema,
  exportRequestSchema,
  generationFindRequestSchema,
  packageResultsRequestSchema,
  projectPackageRequestSchema,
  queueJobIdsSchema,
  queueReorderRequestSchema,
  sdStudioPackageRequestSchema,
  sdStudioResultsRequestSchema,
} from '../core/validation/schemas';
import {
  GENERATION_FIND_LIMIT,
  type BorderLineMaskRequest,
  type ImageDataSource,
  type ImageInputRequest,
  type MetadataVibeImport,
  type ReferenceImageSave,
  type SourceImageAdd,
  type SourceInputRequest,
} from '../shared/ipc';
import { asObject } from '../core/domain/guards';
import type { WebServerServices } from './HttpServer';

export function buildWebRpcHandlers(
  services: WebServerServices,
): Record<string, (body: Record<string, unknown>) => Promise<unknown>> {
  const {
    library,
    librarySync,
    workspace,
    serverShell,
    exporter,
    account,
    queue,
    requests,
    vibes,
    updates,
    transfers,
    queueFile,
    version,
  } = services;

  return {
    'risu:list-cards': async (body) =>
      services.risu.list(typeof body.active === 'string' ? body.active : undefined),
    'risu:card': (body) => services.risu.handle(body),
    'library:load': () => librarySync.load(),
    'library:current': () => librarySync.current(),
    'library:save': (body) =>
      librarySync.save(
        body.library as LibraryData,
        typeof body.baseRevision === 'number' ? body.baseRevision : undefined,
        typeof body.clientId === 'string' ? body.clientId : undefined,
        typeof body.instanceId === 'string' ? body.instanceId : undefined,
      ),
    'reference:save-images': (body) => {
      const request = body.request as ReferenceImageSave;
      return library.saveReferenceImages(request.referenceId, request);
    },
    'reference:read-images': (body) => library.readReferenceImages(body.reference as Reference),
    'reference:copy-files': (body) =>
      library.copyReferenceFiles(String(body.fromId), String(body.toId)),
    'reference:delete-files': (body) => workspace.trashReference(String(body.id)),
    'project:prepare-inputs': (body) =>
      library.prepareInputs(String(body.projectId), body.reference as Reference),
    'project:prepare-aid-input': (body) => {
      if (body.kind !== 'character' && body.kind !== 'vibe') {
        throw new Error('참고 방식이 올바르지 않습니다.');
      }
      return library.prepareAidInput(String(body.projectId), String(body.file), body.kind);
    },
    'picture:add': (body) => library.addPicture(String(body.dataUrl)),
    'vibe:import-file': (body) => vibes.importText(String(body.text), String(body.name)),
    'vibe:import-metadata': (body) => vibes.importMetadata(body.request as MetadataVibeImport),
    'vibe:encodings': (body) => vibes.encodings(body.vibe as Pick<Vibe, 'image' | 'encodingId'>),
    'project:prepare-image-input': (body) =>
      library.prepareImageInput(body.request as ImageInputRequest),
    'source:add': (body) => library.addSourceImage(body.request as SourceImageAdd),
    'source:add-mask': (body) => library.addSourceMask(String(body.dataUrl)),
    'source:add-border-line-mask': (body) =>
      library.addBorderLineMask(body.request as BorderLineMaskRequest),
    'source:add-reference': (body) => library.addSourceFromReference(body.reference as Reference),
    'source:delete': (body) => library.deleteSource(String(body.file)),
    'image:read-data-url': (body) => library.readImageDataUrl(body.source as ImageDataSource),
    'source:prepare-input': (body) =>
      library.prepareSourceInput(body.request as SourceInputRequest),
    'source:prepare-border-line': (body) =>
      library.prepareBorderLineInput(body.request as BorderLineRequest),
    'project:delete-files': async (body) => {
      const id = String(body.id);
      await queue.cancelProject(id);
      await workspace.trashProject(id);
    },
    'generations:list': async (body) =>
      (await library.listGenerations(String(body.id))).map(toGenerationSummary),
    'generations:get': (body) => library.findGeneration(String(body.id), String(body.generationId)),
    'generations:find': async (body) => {
      const { projectIds, query } = generationFindRequestSchema.parse(body.request);
      const hits: GenerationFindHit[] = [];
      for (const id of projectIds) {
        for (const record of await library.listGenerations(id)) {
          const hit = findInRecord(record, query);
          if (hit) hits.push(hit);
        }
      }
      hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { hits: hits.slice(0, GENERATION_FIND_LIMIT), total: hits.length };
    },
    'generations:delete': (body) =>
      workspace.deleteGenerations(
        String(body.id),
        Array.isArray(body.generationIds) ? body.generationIds.map(String) : [],
        (body.options as { permanent?: boolean } | undefined)?.permanent === true,
      ),

    // Web downloads (built server-side, delivered via authenticated one-time URL)
    'file:save-image-as': async (body) => {
      const quality = exportQualitySchema.parse(body.quality);
      const format = body.format ? exportRequestSchema.shape.format.parse(body.format) : 'png';
      const built = await exporter.buildImageAs(
        String(body.projectId),
        String(body.generationId),
        String(body.suggestedName),
        quality,
        format,
      );
      return transfers.registerDownloadBuffer(
        built.filename,
        imageMime(built.filename),
        built.data,
      );
    },
    'file:export-images': async (body) => {
      const parsed = exportRequestSchema.parse({ ...asObject(body.request), mode: 'zip' });
      const built = await exporter.buildImagesZip(parsed);
      const download = await transfers.registerDownloadBuffer(
        built.filename,
        'application/zip',
        built.data,
      );
      return { ...download, count: built.count };
    },
    'file:export-sheet': async (body) => {
      const format = exportRequestSchema.shape.format.parse(body.format);
      const quality = exportQualitySchema.parse(body.quality);
      const name = String(body.name ?? 'sheet');
      const pngBase64 = String(body.pngBase64 ?? '');
      const built = await exporter.buildSheet({
        name,
        png: new Uint8Array(Buffer.from(pngBase64, 'base64')),
        format,
        quality,
      });
      return transfers.registerDownloadBuffer(
        built.filename,
        imageMime(built.filename),
        built.data,
      );
    },
    'file:export-project-package': async (body) => {
      const parsed = projectPackageRequestSchema.parse(body.request);
      const reserved = await transfers.reserveDownloadFile('project.tar', 'application/x-tar');
      try {
        const { filename } = await exporter.writeProjectPackageTo(
          { ...parsed, library: parsed.library as LibraryData },
          reserved.filePath,
        );
        return {
          downloadId: reserved.downloadId,
          filename: transfers.setDownloadFilename(reserved.downloadId, filename),
        };
      } catch (error) {
        transfers.takeDownload(reserved.downloadId);
        await transfers.removeFile(reserved.filePath);
        throw error;
      }
    },
    'file:export-sdstudio-package': async (body) => {
      const parsed = sdStudioPackageRequestSchema.parse(body.request);
      const reserved = await transfers.reserveDownloadFile('sdstudio.tar', 'application/x-tar');
      try {
        const { filename } = await exporter.writeSDStudioPackageTo(parsed, reserved.filePath);
        return {
          downloadId: reserved.downloadId,
          filename: transfers.setDownloadFilename(reserved.downloadId, filename),
        };
      } catch (error) {
        transfers.takeDownload(reserved.downloadId);
        await transfers.removeFile(reserved.filePath);
        throw error;
      }
    },
    'file:export-reference': async (body) => {
      const built = await exporter.buildReferenceJson(body.reference as Reference);
      return transfers.registerDownloadBuffer(
        built.filename,
        'application/json; charset=utf-8',
        `${JSON.stringify(built.data, null, 2)}\n`,
      );
    },
    'file:export-library': async (body) => {
      const built = await exporter.buildLibraryJson(body.library as LibraryData);
      return transfers.registerDownloadBuffer(
        built.filename,
        'application/json; charset=utf-8',
        `${JSON.stringify(built.data, null, 2)}\n`,
      );
    },
    'file:export-project': async (body) => {
      const built = await exporter.buildProjectJson(
        body.library as LibraryData,
        String(body.projectId),
      );
      return transfers.registerDownloadBuffer(
        built.filename,
        'application/json; charset=utf-8',
        `${JSON.stringify(built.data, null, 2)}\n`,
      );
    },
    'file:export-vibes': async (body) => {
      const built = await vibes.buildExport(body.vibes as Vibe[]);
      if (!built) return null;
      return transfers.registerDownloadBuffer(
        built.filename,
        'application/json; charset=utf-8',
        built.content,
      );
    },
    'file:read-package': (body) => {
      const filePath = transfers.resolveUpload(String(body.path));
      return readPackageManifest(filePath);
    },
    'file:import-package-results': async (body) => {
      const parsed = packageResultsRequestSchema.parse(body.request);
      const filePath = transfers.resolveUpload(parsed.path);
      try {
        return await importPackageResults(library, { ...parsed, path: filePath });
      } finally {
        await transfers.deleteUpload(parsed.path);
      }
    },
    'file:import-sdstudio-results': async (body) => {
      const parsed = sdStudioResultsRequestSchema.parse(body.request);
      const filePath = transfers.resolveUpload(parsed.path);
      try {
        return await importSDStudioResults(library, { ...parsed, path: filePath });
      } finally {
        await transfers.deleteUpload(parsed.path);
      }
    },

    // Account & tokens (tokens never leave the server)
    'token:status': () => account.status(),
    'token:add': (body) => account.addAccount(String(body.name ?? ''), String(body.token ?? '')),
    'token:validate': () => account.validateStored(),
    'token:rename': (body) => account.renameAccount(String(body.id), String(body.name ?? '')),
    'token:set-active': (body) => account.setActive(String(body.id)),
    'token:remove': (body) => account.removeAccount(String(body.id)),

    // Queue
    'generation:snapshot': () => Promise.resolve(toQueueView(queue.getSnapshot())),
    'generation:enqueue': (body) => requests.enqueue(body.request),
    'generation:estimate': (body) => requests.estimate(body.request),
    'generation:pause': async () => toQueueView(await queue.pause()),
    'generation:resume': async () => toQueueView(await queue.resume()),
    'generation:cancel': async (body) =>
      toQueueView(await queue.cancel(typeof body.jobId === 'string' ? body.jobId : undefined)),
    'generation:cancel-many': async (body) =>
      toQueueView(await queue.cancelMany(queueJobIdsSchema.parse(body.jobIds))),
    'generation:reorder': async (body) => {
      const { jobIds, beforeJobId } = queueReorderRequestSchema.parse(body.request);
      return toQueueView(await queue.reorder(jobIds, beforeJobId));
    },
    'generation:prioritize': async (body) =>
      toQueueView(await queue.prioritize(queueJobIdsSchema.parse(body.jobIds))),
    'generation:retry-failed': async () => toQueueView(await queue.retryFailed()),
    'generation:retry-jobs': async (body) =>
      toQueueView(await queue.retryJobs(queueJobIdsSchema.parse(body.jobIds))),
    'generation:clear-finished': async () => toQueueView(await queue.clearFinished()),

    // Storage
    'storage:usage': async () => {
      const queueSize = (await fs.stat(queueFile).catch(() => undefined))?.size ?? 0;
      return {
        ...(await library.usage()),
        app: {
          cache: 0,
          queue: queueSize,
          trash: await serverShell.trashBytes(),
        },
      };
    },
    'storage:measure': (body) =>
      library.measureGenerations(
        String(body.id),
        Array.isArray(body.generationIds) ? body.generationIds.map(String) : [],
      ),
    'storage:inspect': async (body) => {
      const { orphanFiles, orphanBytes, missingRecords } = await library.inspectProject(
        String(body.id),
      );
      return { orphanFiles, orphanBytes, missingRecords };
    },
    'storage:repair': (body) => workspace.repairProject(String(body.id)),
    'storage:empty-trash': () => serverShell.emptyTrash(),
    'storage:location': () =>
      Promise.resolve({ root: library.root, defaultRoot: library.root, movable: false }),

    // App
    'app:version': () => Promise.resolve(version),
    'app:check-update': () => updates.check(),
  };
}
