import { useState, type MouseEvent, type ReactNode } from 'react';
import type {
  CharacterReference,
  Library,
  Project,
  Reference,
  Vibe,
} from '../../core/domain/types';
import { projectsUsing } from '../../core/model/defaults';
import {
  groupIntoFolder,
  listRows,
  moveIntoFolder,
  moveNextTo,
  newFolderName,
  renameFolder,
  setFolder,
  ungroupFolder,
} from '../../core/model/folders';
import { showContextMenu } from '../components/contextMenuStore';
import { AccountMeter } from '../components/AccountMeter';
import { openDialog } from '../components/dialogStack';
import { Icon } from '../components/Icon';
import { PanelResizer } from '../components/PanelResizer';
import { usePanelCompact } from '../panelWidths';
import { NewProjectDialog } from '../components/Sidebar';
import { SidePanelToggle } from '../components/SidePanel';
import { Menu } from '../components/ui';
import { importFromPicker } from '../importers';
import { appCapabilities } from '../desktop';
import { openProjectFolder, projectAvatarUrl, projectExportMenu } from '../projectOps';
import { useBoxSelection } from '../components/useBoxSelection';
import { dragPayload } from '../components/listDrag';
import { IconFolder, ListFolder } from '../components/ListFolder';
import { ListRow } from '../components/ListRow';
import { folderKey, useFoldedFolders, useGroupTarget } from '../components/listFolders';
import { cycleLibraryList, libraryListStageOf, setPeek, stageTitle, useLayout } from '../layout';
import {
  openLibrary,
  openProject,
  pictureMedia,
  referenceMedia,
  toast,
  toggleFolder,
  updateLibrary,
  useLibrary,
  useStore,
  type LibraryViewSection,
} from '../store';
import {
  createItem,
  deleteItem,
  deleteItems,
  duplicateItem,
  exportItem,
  exportVibeItems,
  importVibeFromPicker,
  openReferenceFolder,
  itemSubtitle,
  withName,
  type Item,
} from './library/itemActions';
import { UsedBy } from './library/UsedBy';
import { LibraryItemEditor } from './library/LibraryEditorDialog';
import { exportable, sectionInfo } from '../sections';
import { useShortcut } from '../useShortcut';

const DRAG_TYPE = 'application/x-library-item';

function itemAvatar(
  section: LibraryViewSection,
  item: Item,
  library: Library,
  collapsed: boolean,
): ReactNode {
  if (section === 'projects') {
    const project = item as Project;
    const thumb = projectAvatarUrl(library, project);
    return (
      <span className="avatar">
        {thumb ? <img src={thumb} alt="" draggable={false} /> : project.name.slice(0, 1) || '?'}
      </span>
    );
  }
  const reference = section === 'references' ? (item as Reference) : undefined;
  const picture =
    section === 'characterReferences' || section === 'vibes'
      ? { image: (item as CharacterReference | Vibe).image }
      : undefined;
  const thumb = reference?.image
    ? referenceMedia(reference.id, reference.image.originalFile, reference.updatedAt)
    : picture?.image && pictureMedia(picture.image.file);
  if (reference || picture)
    return (
      <span className="avatar">{thumb ? <img src={thumb} alt="" draggable={false} /> : '?'}</span>
    );
  return collapsed && <span className="avatar">{item.name.slice(0, 1) || '?'}</span>;
}

export function LibraryView({ section, itemId }: { section: LibraryViewSection; itemId?: string }) {
  const library = useLibrary();
  const items = library[section] as Item[];
  const selected = items.find((item) => item.id === itemId) ?? items[0];
  const info = sectionInfo(section);
  const [dragging, setDragging] = useState<string[]>([]);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const stage = useLayout(libraryListStageOf);
  const collapsed = usePanelCompact('library-list');
  const listTitle = stageTitle(`${info.label} 목록`, 'libraryListStage', stage, 'F7');
  const reopenList = stage === 'hidden' && (
    <button
      className="icon-button"
      title={listTitle}
      aria-label={listTitle}
      data-panel-toggle
      onClick={cycleLibraryList}
    >
      <Icon name={info.icon} size={18} />
    </button>
  );
  const removeMany = (ids: string[]) =>
    void deleteItems(
      section,
      items.filter((item) => ids.includes(item.id)),
    );
  const rows = listRows(items);
  const isFolded = useFoldedFolders(section);
  // 접힌 폴더 안은 건너뛴다.
  const visibleIds = rows.flatMap((row) =>
    row.kind === 'item'
      ? [row.item.id]
      : isFolded(row.name)
        ? []
        : row.items.map((item) => item.id),
  );
  const selection = useBoxSelection<HTMLElement>(visibleIds, removeMany, {
    selectAllKey: () => visibleIds,
  });
  const [renamingFolder, setRenamingFolder] = useState<string>();
  const group = (ids: string[]) => {
    const name = newFolderName(useStore.getState().library![section]);
    updateLibrary((current) => groupIntoFolder(current, section, ids, name));
    toggleFolder(folderKey(section, name), false);
    selection.clear();
    setRenamingFolder(name);
  };
  const touch = useGroupTarget({
    picked: () => (collapsed ? [] : [...selection.selected]),
    current: () => (collapsed ? undefined : selected?.id),
    group,
  });
  const step = (offset: number) => {
    const next = visibleIds[visibleIds.indexOf(selected?.id ?? '') + offset];
    if (next) openLibrary(section, next);
  };
  useShortcut('Alt+ArrowUp', () => step(-1));
  useShortcut('Alt+ArrowDown', () => step(1));
  const openNewProject = () =>
    void openDialog((close) => (
      <NewProjectDialog close={close} onCreated={(id) => openLibrary('projects', id)} />
    ));
  useShortcut('Ctrl+Shift+N', () =>
    section === 'projects'
      ? openNewProject()
      : openLibrary(section, createItem(section, useStore.getState().library!)),
  );
  const duplicateShown = () => selected && void duplicateItem(section, selected);
  useShortcut('Ctrl+Shift+D', duplicateShown);
  // 포토샵의 레이어 복제
  useShortcut('Ctrl+J', duplicateShown);
  // 여러 개를 고른 동안의 Delete는 useBoxSelection이 처리한다.
  useShortcut(
    'Delete',
    () => selected && void deleteItem(section, selected),
    !selection.selected.size,
  );
  const renderItem = (item: Item) => {
    const uses = info.kind === 'project' ? 0 : projectsUsing(library, info.kind, item.id).length;
    const picked = !collapsed && selection.isSelected(item.id);
    return (
      <ListRow
        key={item.id}
        id={item.id}
        name={item.name}
        avatar={itemAvatar(section, item, library, collapsed)}
        subtitle={`${itemSubtitle(section, item, library)}${uses ? ` · 작업 ${uses}` : ''}`}
        renameLabel="이름"
        deleteTitle="삭제"
        collapsed={collapsed}
        active={item.id === selected?.id}
        dragType={DRAG_TYPE}
        dragging={dragging.includes(item.id)}
        startDrag={(id) => {
          const payload = dragPayload(
            id,
            selection.selected,
            items.map((entry) => entry.id),
          );
          setDragging(payload.ids);
          return payload;
        }}
        endDrag={() => setDragging([])}
        dropHere={(payload) =>
          updateLibrary((current) =>
            moveNextTo(
              current,
              section,
              payload.ids,
              payload.grabbed,
              item.id,
              Boolean(payload.folder),
            ),
          )
        }
        picked={picked}
        onPick={(event) => selection.clickItem(event, item.id)}
        open={() => {
          openLibrary(section, item.id);
          if (useLayout.getState().peek === 'left') setPeek();
        }}
        rename={(name) => updateLibrary((current) => withName(current, section, item.id, name))}
        remove={() => void deleteItem(section, item)}
        menu={{
          duplicate: () => void duplicateItem(section, item),
          exportJson:
            section !== 'projects' && exportable(section)
              ? () => exportItem(section, item)
              : undefined,
          exports: section === 'projects' ? projectExportMenu(item as Project) : undefined,
          folder:
            section === 'projects' && appCapabilities().canOpenFolders
              ? () => openProjectFolder(item.id)
              : undefined,
          exportVibes:
            section === 'vibes'
              ? () => exportVibeItems(picked ? [...selection.selected] : [item.id])
              : undefined,
          pickedCount: selection.selected.size,
          removePicked: () => removeMany([...selection.selected]),
          group: () => group(picked ? [...selection.selected] : [item.id]),
          ungroup: item.folder
            ? () => updateLibrary((current) => setFolder(current, section, [item.id], undefined))
            : undefined,
          ...(() => {
            const touch =
              appCapabilities().runtime === 'web' ||
              window.matchMedia?.('(pointer: coarse)').matches;
            if (!touch || items.length < 2) return {};
            const index = items.findIndex((entry) => entry.id === item.id);
            const prev = index > 0 ? items[index - 1] : undefined;
            const next = index >= 0 && index < items.length - 1 ? items[index + 1] : undefined;
            return {
              moveUp: prev
                ? () =>
                    updateLibrary((current) =>
                      moveNextTo(current, section, [item.id], item.id, prev.id, false),
                    )
                : undefined,
              moveDown: next
                ? () =>
                    updateLibrary((current) =>
                      moveNextTo(current, section, [item.id], item.id, next.id, false),
                    )
                : undefined,
            };
          })(),
        }}
      />
    );
  };
  const add = (event: MouseEvent) => {
    if (section === 'projects') {
      openNewProject();
      return;
    }
    const target = section;
    const create = (empty: boolean) =>
      openLibrary(target, createItem(target, useStore.getState().library!, { empty }));
    if (target !== 'emotionSets') {
      create(false);
      return;
    }
    showContextMenu(event, [
      {
        label: '기본 씬 6개로 시작',
        accessKey: 'B',
        hint: '중립·기쁨·슬픔·분노·놀람·부끄러움',
        onSelect: () => create(false),
      },
      { label: '빈 상태로 시작', accessKey: 'E', onSelect: () => create(true) },
    ]);
  };

  return (
    <div className={`library-view list-${stage}`}>
      <aside
        className={`library-list ${collapsed ? 'collapsed' : ''} ${stage === 'hidden' ? 'stage-hidden' : ''}`}
      >
        <div className="library-list-head">
          <button
            className="icon-button library-list-toggle"
            title={listTitle}
            aria-label={listTitle}
            onClick={cycleLibraryList}
          >
            <Icon name="chevron-left" size={18} />
          </button>
          {!collapsed && (
            <>
              <div className="library-list-title">
                <b>{info.label}</b>
              </div>
              <button className="accent" onClick={add}>
                ＋ 추가
              </button>
            </>
          )}
        </div>
        <nav
          className={collapsed ? '' : 'selectable'}
          {...(collapsed ? {} : selection.containerProps)}
          onPointerDownCapture={touch}
        >
          {rows.map((row) => {
            if (row.kind === 'folder' && collapsed)
              return (
                <IconFolder
                  key={`folder:${row.name}`}
                  scope={section}
                  name={row.name}
                  count={row.items.length}
                  unit={info.label}
                  folded={isFolded(row.name)}
                  itemClass="library-item-main"
                >
                  {row.items.map(renderItem)}
                </IconFolder>
              );
            if (row.kind === 'folder')
              return (
                <ListFolder
                  key={`folder:${row.name}`}
                  scope={section}
                  name={row.name}
                  count={row.items.length}
                  dragType={DRAG_TYPE}
                  renaming={renamingFolder === row.name}
                  setRenaming={(on) => setRenamingFolder(on ? row.name : undefined)}
                  onRename={(name) => {
                    toggleFolder(folderKey(section, name), isFolded(row.name));
                    updateLibrary((current) => renameFolder(current, section, row.name, name));
                  }}
                  onUngroup={() => {
                    const before = useStore.getState().library!;
                    updateLibrary((current) => ungroupFolder(current, section, row.name));
                    toast(`「${row.name}」 폴더를 해제했습니다.`, 'info', {
                      label: '실행 취소',
                      onClick: () => updateLibrary(() => before),
                    });
                  }}
                  onPickAll={() => selection.selectAll(row.items.map((item) => item.id))}
                  startDrag={() => {
                    const ids = row.items.map((item) => item.id);
                    setDragging(ids);
                    return { ids, grabbed: ids[0], folder: row.name };
                  }}
                  endDrag={() => setDragging([])}
                  onDrop={(payload) =>
                    updateLibrary((current) =>
                      payload.folder
                        ? moveNextTo(
                            current,
                            section,
                            payload.ids,
                            payload.grabbed,
                            row.items[0].id,
                            true,
                          )
                        : moveIntoFolder(current, section, payload.ids, row.name),
                    )
                  }
                >
                  {row.items.map(renderItem)}
                </ListFolder>
              );
            return renderItem(row.item);
          })}
          {collapsed && (
            <button className="library-item-main add" title="추가" onClick={add}>
              <span className="avatar">
                <Icon name="plus" />
              </span>
            </button>
          )}
          {!items.length && !collapsed && <p className="hint pad-x">아직 없습니다.</p>}
          {!collapsed && selection.boxElement}
        </nav>
        {!collapsed && selection.selected.size > 0 && (
          <div className={`selection-bar ${section === 'vibes' ? 'wide' : ''}`}>
            <span className="selection-count">
              {selection.selected.size}개<span className="bar-label"> 선택</span>
            </span>
            <button
              className="with-icon"
              title="새 폴더로 묶기 (Ctrl+G)"
              onClick={() => group([...selection.selected])}
            >
              <Icon name="folder" size={14} />
              <span className="bar-label">묶기</span>
            </button>
            {section === 'vibes' && (
              <button
                className="with-icon"
                title="바이브 묶음으로 내보내기 (.naiv4vibeBundle)"
                onClick={() => exportVibeItems([...selection.selected])}
              >
                <Icon name="export" size={14} />
                <span className="bar-label">내보내기</span>
              </button>
            )}
            <button
              className="with-icon danger-quiet"
              title="선택한 항목 삭제"
              onClick={() => removeMany([...selection.selected])}
            >
              <Icon name="trash" size={14} />
              <span className="bar-label">삭제</span>
            </button>
            <button
              className="link-button"
              title="선택 반전"
              onClick={() =>
                selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id)))
              }
            >
              반전
            </button>
            <button
              className="link-button with-icon"
              title="선택 해제 (Esc)"
              onClick={selection.clear}
            >
              <Icon name="close" size={14} />
              <span className="bar-label">선택 해제</span>
            </button>
          </div>
        )}
        {!collapsed && section === 'vibes' && (
          <button className="link-button" onClick={importVibeFromPicker}>
            바이브 파일 가져오기
          </button>
        )}
        {!collapsed && (
          <button className="link-button" onClick={() => void importFromPicker()}>
            파일 가져오기
          </button>
        )}
      </aside>
      {stage === 'open' && <PanelResizer panel="library-list" />}
      <section className="library-editor animate-in" key={selected?.id ?? 'empty'}>
        {selected ? (
          <>
            <header className="library-editor-head">
              {reopenList}
              <input
                className="project-name-input"
                value={selected.name}
                aria-label="이름"
                onChange={(event) =>
                  updateLibrary((current) =>
                    withName(current, section, selected.id, event.target.value),
                  )
                }
              />
              {isPhone ? (
                <>
                  {section === 'projects' && (
                    <button
                      className="accent with-icon"
                      title="작업 화면 열기"
                      aria-label="작업 화면 열기"
                      onClick={() => openProject(selected.id)}
                    >
                      <Icon name="project" />
                    </button>
                  )}
                  <Menu
                    label="⋯"
                    items={[
                      ...(section === 'projects'
                        ? [
                            ...(appCapabilities().canOpenFolders
                              ? [
                                  {
                                    label: '폴더 열기',
                                    onSelect: () => openProjectFolder(selected.id),
                                  },
                                ]
                              : []),
                            ...projectExportMenu(selected as Project),
                            'divider' as const,
                          ]
                        : []),
                      ...(section === 'references' && appCapabilities().canOpenFolders
                        ? [
                            {
                              label: '폴더 열기',
                              onSelect: () => openReferenceFolder(selected),
                            },
                            'divider' as const,
                          ]
                        : []),
                      ...(section !== 'projects' && exportable(section)
                        ? [
                            {
                              label: 'JSON 내보내기',
                              onSelect: () => exportItem(section, selected),
                            },
                            'divider' as const,
                          ]
                        : []),
                      ...(section === 'vibes'
                        ? [
                            {
                              label: '바이브 파일로 내보내기',
                              onSelect: () => exportVibeItems([selected.id]),
                            },
                            'divider' as const,
                          ]
                        : []),
                      { label: '복제', onSelect: () => void duplicateItem(section, selected) },
                      {
                        label: '삭제',
                        danger: true,
                        onSelect: () => void deleteItem(section, selected),
                      },
                    ]}
                  />
                  {section === 'references' && <SidePanelToggle />}
                </>
              ) : (
                <>
                  <div className="header-spacer" />
                  <AccountMeter />
                  <span className="zone-divider" />
                  {section === 'projects' && (
                    <>
                      <button
                        className="accent with-icon"
                        title="작업 화면 열기"
                        onClick={() => openProject(selected.id)}
                      >
                        <Icon name="project" /> <span className="head-label">작업 열기</span>
                      </button>
                      {appCapabilities().canOpenFolders && (
                        <button
                          className="with-icon"
                          title="폴더 열기"
                          onClick={() => openProjectFolder(selected.id)}
                        >
                          <Icon name="folder" /> <span className="head-label">폴더 열기</span>
                        </button>
                      )}
                      <Menu label="내보내기" items={projectExportMenu(selected as Project)} />
                      <span className="zone-divider" />
                    </>
                  )}
                  {section === 'references' && (
                    <button
                      className="with-icon"
                      title="폴더 열기"
                      onClick={() => openReferenceFolder(selected)}
                    >
                      <Icon name="folder" /> <span className="head-label">폴더 열기</span>
                    </button>
                  )}
                  {section !== 'projects' && exportable(section) && (
                    <>
                      <button
                        className="with-icon"
                        title="JSON 내보내기"
                        onClick={() => exportItem(section, selected)}
                      >
                        <Icon name="export" /> <span className="head-label">JSON 내보내기</span>
                      </button>
                      <span className="zone-divider" />
                    </>
                  )}
                  {section === 'vibes' && (
                    <>
                      <button
                        className="with-icon"
                        title=".naiv4vibe로 내보내기"
                        onClick={() => exportVibeItems([selected.id])}
                      >
                        <Icon name="export" />{' '}
                        <span className="head-label">바이브 파일로 내보내기</span>
                      </button>
                      <span className="zone-divider" />
                    </>
                  )}
                  <button
                    className="with-icon"
                    title="복제"
                    onClick={() => void duplicateItem(section, selected)}
                  >
                    <Icon name="copy" /> <span className="head-label">복제</span>
                  </button>
                  <span className="zone-divider" />
                  <button
                    className="with-icon danger-quiet"
                    title="삭제"
                    onClick={() => void deleteItem(section, selected)}
                  >
                    <Icon name="trash" /> <span className="head-label">삭제</span>
                  </button>
                  {section === 'references' && <SidePanelToggle />}
                </>
              )}
            </header>
            {section !== 'projects' && <UsedBy section={section} id={selected.id} />}
            <div className={`library-editor-body ${section === 'references' ? 'fill' : ''}`}>
              <LibraryItemEditor section={section} item={selected} />
            </div>
          </>
        ) : (
          <div className="empty-state">
            {reopenList}
            <h2>{info.label}이(가) 없습니다</h2>
            <button className="accent" onClick={add}>
              ＋ 추가
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
