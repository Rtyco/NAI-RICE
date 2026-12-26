import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GenerationSummary, Project } from '../../../core/domain/types';
import type {
  ProjectInspection,
  ProjectUsage,
  StorageUsage,
  WorkspaceLocationInfo,
} from '../../../shared/ipc';
import { Modal } from '../../components/Dialogs';
import { confirmDialog, openDialog } from '../../components/dialogStack';
import { rangeBetween } from '../../components/useBoxSelection';
import { FREE_PROJECT_ID } from '../../../core/model/defaults';
import { cleanupTargets } from '../../../core/model/resultCleanup';
import { Card, NumberField } from '../../components/ui';
import { appCapabilities, fileApi, libraryApi, queueApi, storageApi } from '../../desktop';
import { importFromPicker } from '../../importers';
import { useLayout } from '../../layout';
import { formatBytes } from '../../lib/bytes';
import { deleteProject } from '../../projectOps';
import { deleteGenerations, loadGenerations, run, toast, useLibrary, useStore } from '../../store';
import { moveWorkspaceTo } from '../../workspaceMove';
import { patchSettings } from './patchSettings';

/** 영구 삭제는 여기서만 고를 수 있다. */
function CleanupDialog({
  projectIds,
  close,
  onDone,
}: {
  projectIds: string[];
  close: () => void;
  onDone: () => void;
}) {
  const library = useLibrary();
  const projects = library.projects;
  const [records, setRecords] = useState<Record<string, GenerationSummary[]>>();
  const [useDate, setUseDate] = useState(false);
  const [before, setBefore] = useState(() => new Date().toISOString().slice(0, 10));
  const [permanent, setPermanent] = useState(false);
  const [measure, setMeasure] = useState<{ count: number; bytes: number }>();

  useEffect(() => {
    let alive = true;
    void Promise.all(
      projectIds.map(async (id) => [id, await libraryApi().listGenerations(id)] as const),
    ).then((entries) => alive && setRecords(Object.fromEntries(entries)));
    return () => {
      alive = false;
    };
  }, [projectIds]);

  const targets = useMemo(() => {
    if (!records) return undefined;
    return Object.fromEntries(
      projectIds.map((id) => {
        const project = projects.find((item) => item.id === id);
        const emotions = project
          ? library.emotionSets.find((set) => set.id === project.emotionSetId)?.emotions
          : undefined;
        return [
          id,
          cleanupTargets(records[id] ?? [], project, useDate ? before : undefined, emotions),
        ];
      }),
    );
  }, [records, projectIds, projects, library.emotionSets, useDate, before]);

  useEffect(() => {
    if (!targets) return;
    let alive = true;
    setMeasure(undefined);
    const timer = setTimeout(() => {
      void Promise.all(
        Object.entries(targets).map(([id, list]) =>
          list.length
            ? storageApi().measureGenerations(
                id,
                list.map((record) => record.id),
              )
            : Promise.resolve({ count: 0, bytes: 0 }),
        ),
      ).then((parts) => {
        if (!alive) return;
        setMeasure({
          count: parts.reduce((sum, part) => sum + part.count, 0),
          bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
        });
      });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [targets]);

  const total = records ? Object.values(records).reduce((sum, list) => sum + list.length, 0) : 0;
  const kept = measure ? total - measure.count : 0;
  const name =
    projectIds.length === 1
      ? (projects.find((project) => project.id === projectIds[0])?.name ?? projectIds[0])
      : `작업 ${projectIds.length}개`;

  const apply = async () => {
    if (!targets || !measure?.count) return;
    if (permanent) {
      const ok = await confirmDialog({
        title: '영구 삭제',
        message: (
          <p>
            결과 {measure.count}장({formatBytes(measure.bytes)})을 휴지통을 거치지 않고 바로
            지웁니다. 되돌릴 수 없습니다.
          </p>
        ),
        confirmLabel: '영구 삭제',
        danger: true,
      });
      if (!ok) return;
    }
    close();
    await run('결과를 정리하는 중', async () => {
      for (const [id, list] of Object.entries(targets)) {
        if (list.length)
          await deleteGenerations(
            id,
            list.map((record) => record.id),
            { permanent },
          );
      }
      toast(
        `결과 ${measure.count}장(${formatBytes(measure.bytes)})을 ${permanent ? '영구 삭제' : '휴지통으로 이동'}했습니다.`,
      );
    });
    onDone();
  };

  return (
    <Modal
      title={`결과 정리 · ${name}`}
      onClose={close}
      footer={
        <>
          <button onClick={close}>취소</button>
          <button className="danger-solid" disabled={!measure?.count} onClick={() => void apply()}>
            {measure ? `${measure.count}장 ${permanent ? '영구 삭제' : '삭제'}` : '계산 중…'}
          </button>
        </>
      }
    >
      <p>
        씬마다 대표(★) 이미지(없으면 최신 1장)를 제외한 생성 결과를 삭제합니다. 결과 이미지, 썸네일,
        해당 결과의 전체 캔버스가 함께 삭제됩니다.
      </p>
      <label className="toggle-field cleanup-date-field">
        <input
          type="checkbox"
          checked={useDate}
          onChange={(event) => setUseDate(event.target.checked)}
        />
        <span>이 날짜 이전 생성 결과만</span>
        <input
          type="date"
          value={before}
          disabled={!useDate}
          onChange={(event) => setBefore(event.target.value)}
        />
      </label>
      <label className="toggle-field">
        <input
          type="checkbox"
          checked={permanent}
          onChange={(event) => setPermanent(event.target.checked)}
        />
        <span>휴지통을 거치지 않고 영구 삭제 (되돌릴 수 없음)</span>
      </label>
      <p className="cleanup-preview">
        {!records || !measure
          ? '계산하는 중…'
          : measure.count
            ? `결과 ${total}장 중 ${measure.count}장(${formatBytes(measure.bytes)})을 삭제합니다. ${kept}장은 남습니다.`
            : '삭제할 결과가 없습니다.'}
      </p>
    </Modal>
  );
}

function useProjectInspection(projectId: string, onChanged: () => void) {
  const [inspection, setInspection] = useState<ProjectInspection>();
  const inspect = () =>
    void run('기록과 파일을 점검하는 중', async () =>
      setInspection(await storageApi().inspectProject(projectId)),
    );
  const repair = () =>
    void run('점검 결과를 정리하는 중', async () => {
      const fixed = await storageApi().repairProject(projectId);
      toast(
        `기록 없는 파일 ${fixed.orphanFiles}개를 휴지통으로 보내고, 이미지가 없는 기록 ${fixed.missingRecords}개를 정리했습니다.`,
      );
      setInspection(undefined);
      if (useStore.getState().generations[projectId]) await loadGenerations(projectId);
      onChanged();
    });
  const problems = inspection ? inspection.orphanFiles + inspection.missingRecords : 0;
  return { inspection, setInspection, inspect, repair, problems };
}

function ProjectRow({
  usage,
  project,
  selectable,
  checked,
  onToggle,
  onChanged,
}: {
  usage: ProjectUsage;
  project?: Project;
  selectable: boolean;
  checked: boolean;
  onToggle: (checked: boolean, range: boolean) => void;
  onChanged: () => void;
}) {
  const { inspection, setInspection, inspect, repair, problems } = useProjectInspection(
    usage.projectId,
    onChanged,
  );
  const { bytes } = usage;

  return (
    <>
      <tr>
        <td className="storage-check-col">
          <input
            type="checkbox"
            checked={checked}
            disabled={!selectable}
            aria-label={`${project?.name ?? (usage.projectId === FREE_PROJECT_ID ? '자유 생성' : usage.projectId)} 선택`}
            onChange={(event) =>
              onToggle(
                event.target.checked,
                (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
              )
            }
          />
        </td>
        <td>
          {project ? (
            <b>{project.name}</b>
          ) : usage.projectId === FREE_PROJECT_ID ? (
            <b>자유 생성</b>
          ) : (
            <span className="hint" title={usage.projectId}>
              라이브러리에 없는 폴더
            </span>
          )}
        </td>
        <td className="num">{usage.records.toLocaleString()}장</td>
        <td className="num">{formatBytes(bytes.outputs)}</td>
        <td className="num">{formatBytes(bytes.diagnostic)}</td>
        <td
          className="num"
          title={`썸네일 ${formatBytes(bytes.thumbs)} · 입력 ${formatBytes(bytes.inputs)}`}
        >
          {formatBytes(bytes.thumbs + bytes.inputs + bytes.other + bytes.trash)}
        </td>
        <td className="num">
          <b>{formatBytes(usage.total)}</b>
        </td>
        <td className="actions">
          {project || usage.projectId === FREE_PROJECT_ID ? (
            <>
              <button
                disabled={!usage.records}
                onClick={() =>
                  void openDialog((close) => (
                    <CleanupDialog
                      projectIds={[usage.projectId]}
                      close={close}
                      onDone={onChanged}
                    />
                  ))
                }
              >
                결과 정리…
              </button>
              <button onClick={inspect}>점검</button>
            </>
          ) : (
            <button
              className="danger-quiet"
              onClick={() =>
                void deleteProject({ id: usage.projectId, name: usage.projectId }).then(onChanged)
              }
            >
              휴지통으로
            </button>
          )}
        </td>
      </tr>
      {inspection && (
        <tr className="inspection-row">
          <td colSpan={8}>
            {problems ? (
              <>
                기록 없는 파일 {inspection.orphanFiles}개({formatBytes(inspection.orphanBytes)}) ·
                이미지가 없는 기록 {inspection.missingRecords}개{' '}
                <button onClick={repair}>정리</button>
              </>
            ) : (
              '기록과 파일이 모두 맞습니다.'
            )}
            <button className="link-button" onClick={() => setInspection(undefined)}>
              닫기
            </button>
          </td>
        </tr>
      )}
      {bytes.trash > 0 && (
        <tr className="inspection-row">
          <td colSpan={8}>
            휴지통으로 보내지 못한 결과 {formatBytes(bytes.trash)}가 남아 있습니다. 다음에
            프로그램을 열 때 다시 보냅니다.
          </td>
        </tr>
      )}
    </>
  );
}

function ProjectMobileCard({
  usage,
  project,
  selectable,
  checked,
  onToggle,
  onChanged,
}: {
  usage: ProjectUsage;
  project?: Project;
  selectable: boolean;
  checked: boolean;
  onToggle: (checked: boolean, range: boolean) => void;
  onChanged: () => void;
}) {
  const { inspection, setInspection, inspect, repair, problems } = useProjectInspection(
    usage.projectId,
    onChanged,
  );
  const { bytes } = usage;
  const label = project
    ? project.name
    : usage.projectId === FREE_PROJECT_ID
      ? '자유 생성'
      : '라이브러리에 없는 폴더';
  const otherBytes = bytes.thumbs + bytes.inputs + bytes.other + bytes.trash;

  return (
    <div className={`storage-mobile-card ${checked ? 'checked' : ''}`}>
      <div className="storage-mobile-card-head">
        <label className="storage-mobile-card-check">
          <input
            type="checkbox"
            checked={checked}
            disabled={!selectable}
            aria-label={`${label} 선택`}
            onChange={(event) =>
              onToggle(
                event.target.checked,
                (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
              )
            }
          />
          {project || usage.projectId === FREE_PROJECT_ID ? (
            <b>{label}</b>
          ) : (
            <span className="hint" title={usage.projectId}>
              {label}
            </span>
          )}
        </label>
        <strong className="storage-mobile-card-total">{formatBytes(usage.total)}</strong>
      </div>
      <div className="storage-mobile-card-meta">
        결과 {usage.records.toLocaleString()}장 · 이미지 {formatBytes(bytes.outputs)} · 전체 캔버스{' '}
        {formatBytes(bytes.diagnostic)} · 기타 {formatBytes(otherBytes)}
      </div>
      <div className="storage-mobile-card-actions">
        {project || usage.projectId === FREE_PROJECT_ID ? (
          <>
            <button
              type="button"
              disabled={!usage.records}
              onClick={() =>
                void openDialog((close) => (
                  <CleanupDialog projectIds={[usage.projectId]} close={close} onDone={onChanged} />
                ))
              }
            >
              결과 정리…
            </button>
            <button type="button" onClick={inspect}>
              점검
            </button>
          </>
        ) : (
          <button
            type="button"
            className="danger-quiet"
            onClick={() =>
              void deleteProject({ id: usage.projectId, name: usage.projectId }).then(onChanged)
            }
          >
            휴지통으로
          </button>
        )}
      </div>
      {inspection && (
        <div className="storage-mobile-notice">
          <span>
            {problems
              ? `기록 없는 파일 ${inspection.orphanFiles}개(${formatBytes(inspection.orphanBytes)}) · 이미지가 없는 기록 ${inspection.missingRecords}개`
              : '기록과 파일이 모두 맞습니다.'}
          </span>
          <div className="storage-mobile-notice-actions">
            {problems > 0 && (
              <button type="button" onClick={repair}>
                정리
              </button>
            )}
            <button type="button" className="link-button" onClick={() => setInspection(undefined)}>
              닫기
            </button>
          </div>
        </div>
      )}
      {bytes.trash > 0 && (
        <div className="storage-mobile-notice">
          휴지통으로 보내지 못한 결과 {formatBytes(bytes.trash)}가 남아 있습니다. 다음에 프로그램을
          열 때 다시 보냅니다.
        </div>
      )}
    </div>
  );
}

export function StorageTab() {
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const root = useStore((state) => state.root);
  const library = useLibrary();
  const [usage, setUsage] = useState<StorageUsage>();
  const [location, setLocation] = useState<WorkspaceLocationInfo>();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const pickAnchor = useRef<string>(undefined);
  useEffect(() => {
    void storageApi().workspaceLocation().then(setLocation);
  }, []);
  const refresh = useCallback(() => {
    setUsage(undefined);
    setPicked(new Set());
    storageApi()
      .storageUsage()
      .then(setUsage)
      .catch((error: unknown) => toast(`사용량을 계산하지 못했습니다: ${String(error)}`, 'error'));
  }, []);
  useEffect(refresh, [refresh]);

  const projectTotal = usage?.projects.reduce((sum, item) => sum + item.total, 0) ?? 0;
  const sortedProjects = useMemo(
    () => (usage ? [...usage.projects].sort((a, b) => b.total - a.total) : []),
    [usage],
  );
  const isKnownProject = useCallback(
    (id: string) => id === FREE_PROJECT_ID || library.projects.some((project) => project.id === id),
    [library.projects],
  );
  const known = sortedProjects.filter((item) => isKnownProject(item.projectId));
  const cleanableIds = known.filter((item) => item.records > 0).map((item) => item.projectId);
  const pickedIds = cleanableIds.filter((id) => picked.has(id));
  const allPicked = cleanableIds.length > 0 && pickedIds.length === cleanableIds.length;
  const somePicked = pickedIds.length > 0 && pickedIds.length < cleanableIds.length;
  const toggleProject = (id: string, checked: boolean, range: boolean) => {
    const ids = (range && rangeBetween(cleanableIds, pickAnchor.current, id)) || [id];
    pickAnchor.current = id;
    setPicked((current) => {
      const next = new Set(current);
      for (const target of ids) {
        if (checked) next.add(target);
        else next.delete(target);
      }
      return next;
    });
  };

  return (
    <>
      <Card title="작업 폴더">
        <div className="path-row">
          <code>{root}</code>
          {appCapabilities().canOpenFolders && (
            <button
              onClick={() =>
                void run('폴더를 여는 중', () => libraryApi().openInExplorer({ kind: 'root' }))
              }
            >
              폴더 열기
            </button>
          )}
        </div>
        {location?.movable && (
          <div className="button-row">
            <button
              onClick={() =>
                void storageApi()
                  .pickWorkspaceFolder()
                  .then((folder) => (folder ? moveWorkspaceTo(folder) : undefined))
              }
            >
              위치 변경…
            </button>
            {location.root !== location.defaultRoot && (
              <button
                className="link-button"
                onClick={() => void moveWorkspaceTo(location.defaultRoot)}
              >
                기본 위치로 ({location.defaultRoot})
              </button>
            )}
          </div>
        )}
      </Card>
      <Card title="사용량">
        {!usage ? (
          <p className="hint">계산하는 중…</p>
        ) : (
          <>
            <p className="storage-summary">
              생성 결과 <b>{formatBytes(projectTotal)}</b> · 인페인트{' '}
              {formatBytes(usage.references)} · 백업 {formatBytes(usage.backups)} · 내보내기{' '}
              {formatBytes(usage.exports)}
            </p>
            {usage.projects.length ? (
              isPhone ? (
                <div className="storage-mobile-list">
                  {cleanableIds.length > 0 && (
                    <label className="toggle-field storage-mobile-select-all">
                      <input
                        type="checkbox"
                        checked={allPicked}
                        ref={(node) => {
                          if (node) node.indeterminate = somePicked;
                        }}
                        onChange={() => setPicked(allPicked ? new Set() : new Set(cleanableIds))}
                      />
                      <span>
                        결과 있는 작업 모두 선택 ({pickedIds.length}/{cleanableIds.length})
                      </span>
                    </label>
                  )}
                  {sortedProjects.map((item) => {
                    const selectable = item.records > 0 && isKnownProject(item.projectId);
                    return (
                      <ProjectMobileCard
                        key={item.projectId}
                        usage={item}
                        project={library.projects.find((project) => project.id === item.projectId)}
                        selectable={selectable}
                        checked={selectable && picked.has(item.projectId)}
                        onToggle={(checked, range) => toggleProject(item.projectId, checked, range)}
                        onChanged={refresh}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="storage-table-wrap">
                  <table className="storage-table">
                    <thead>
                      <tr>
                        <th className="storage-check-col">
                          <input
                            type="checkbox"
                            checked={allPicked}
                            disabled={!cleanableIds.length}
                            ref={(node) => {
                              if (node) node.indeterminate = somePicked;
                            }}
                            aria-label="결과 있는 작업 모두 선택"
                            title={allPicked ? '모두 해제' : '모두 선택'}
                            onChange={() =>
                              setPicked(allPicked ? new Set() : new Set(cleanableIds))
                            }
                          />
                        </th>
                        <th>작업</th>
                        <th className="num">결과</th>
                        <th className="num">이미지</th>
                        <th className="num">전체 캔버스</th>
                        <th className="num">기타</th>
                        <th className="num">합계</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {sortedProjects.map((item) => {
                        const selectable = item.records > 0 && isKnownProject(item.projectId);
                        return (
                          <ProjectRow
                            key={item.projectId}
                            usage={item}
                            project={library.projects.find(
                              (project) => project.id === item.projectId,
                            )}
                            selectable={selectable}
                            checked={selectable && picked.has(item.projectId)}
                            onToggle={(checked, range) =>
                              toggleProject(item.projectId, checked, range)
                            }
                            onChanged={refresh}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              <p className="hint">아직 생성 결과가 없습니다.</p>
            )}
            <div className="button-row">
              {pickedIds.length > 0 && (
                <>
                  <button
                    className="accent"
                    onClick={() =>
                      void openDialog((close) => (
                        <CleanupDialog projectIds={pickedIds} close={close} onDone={refresh} />
                      ))
                    }
                  >
                    선택한 {pickedIds.length}개 작업 결과 정리…
                  </button>
                  <button className="link-button" onClick={() => setPicked(new Set())}>
                    선택 해제
                  </button>
                </>
              )}
              <button
                disabled={!cleanableIds.length}
                onClick={() =>
                  void openDialog((close) => (
                    <CleanupDialog projectIds={cleanableIds} close={close} onDone={refresh} />
                  ))
                }
              >
                모든 작업 결과 정리…
              </button>
              <button className="link-button" onClick={refresh}>
                다시 계산
              </button>
            </div>
          </>
        )}
      </Card>
      <Card title="앱 캐시 · 생성 큐">
        {appCapabilities().runtime === 'electron' ? (
          <div className="storage-line">
            <span>
              화면 캐시 <b>{usage ? formatBytes(usage.app.cache) : '…'}</b>
            </span>
            <button
              onClick={() =>
                void run('캐시를 비우는 중', async () => {
                  const freed = await storageApi().clearAppCache();
                  toast(`캐시 ${formatBytes(freed)}를 비웠습니다.`);
                  refresh();
                })
              }
            >
              캐시 비우기
            </button>
          </div>
        ) : (
          <div className="storage-line">
            <span>
              서버 휴지통 (.trash) <b>{usage ? formatBytes(usage.app.trash ?? 0) : '…'}</b>
            </span>
            <button
              disabled={!usage?.app.trash}
              onClick={() =>
                void run('휴지통을 비우는 중', async () => {
                  const freed = (await storageApi().emptyTrash?.()) ?? 0;
                  toast(`휴지통 ${formatBytes(freed)}를 비웠습니다.`);
                  refresh();
                })
              }
            >
              휴지통 비우기
            </button>
          </div>
        )}
        <div className="storage-line">
          <span>
            생성 큐 기록 <b>{usage ? formatBytes(usage.app.queue) : '…'}</b>
          </span>
          <button
            onClick={() =>
              void run('큐 기록을 비우는 중', async () => {
                await queueApi().clearFinished();
                toast('완료·취소·실패한 큐 기록을 비웠습니다.');
                refresh();
              })
            }
          >
            끝난 기록 비우기
          </button>
        </div>
        <div className="four-column-fields">
          <NumberField
            label="끝난 큐 기록 보관"
            value={library.settings.keepFinishedJobs}
            min={10}
            max={2000}
            integer
            suffix="개"
            onChange={(keepFinishedJobs) =>
              patchSettings((current) => ({ ...current, keepFinishedJobs }))
            }
          />
        </div>
      </Card>
      <Card title="백업 · 공유">
        <div className="button-row">
          <button
            className="accent"
            onClick={() =>
              void run('전체 백업을 만드는 중', async () => {
                const saved = await fileApi().exportLibrary(library);
                if (saved) toast(`전체 백업을 저장했습니다: ${saved}`);
              })
            }
          >
            전체 백업 (생성 설정·캐릭터·씬 모음·인페인트·작업)
          </button>
          <button onClick={() => void importFromPicker()}>파일 가져오기</button>
        </div>
        <p className="hint">생성 이미지는 JSON에 포함되지 않습니다.</p>
        <div className="four-column-fields">
          <NumberField
            label="자동 백업 보관 (backups 폴더)"
            value={library.settings.keepBackups}
            min={1}
            max={200}
            integer
            suffix="개"
            onChange={(keepBackups) => patchSettings((current) => ({ ...current, keepBackups }))}
          />
        </div>
      </Card>
    </>
  );
}
