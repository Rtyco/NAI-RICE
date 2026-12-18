import type {
  Character,
  CharacterReference,
  EmotionSet,
  Library,
  PieceSet,
  Preset,
  Project,
  Reference,
  Vibe,
} from '../../../core/domain/types';
import {
  exportCharacter,
  exportEmotionSet,
  exportPieceSet,
  exportPreset,
} from '../../../core/backup/Backups';
import {
  createCharacter,
  createCharacterReference,
  createEmotionSet,
  createPieceSet,
  createPreset,
  createReference,
  createVibe,
  newId,
  projectsUsing,
} from '../../../core/model/defaults';
import {
  cloneCharacter,
  cloneEmotionSet,
  clonePieceSet,
  clonePreset,
  cloneReferenceMeta,
  duplicateName,
  patchItem,
  removeItem,
  removeItemReassigning,
  renamePieceSet,
  uniqueName,
} from '../../../core/model/mutations';
import { modelInfo } from '../../../core/providers/NaiModels';
import { confirmDialog, openDialog } from '../../components/dialogStack';
import { DeleteUsedDialog } from './DeleteUsedDialog';
import { sectionInfo } from '../../sections';
import {
  openLibrary,
  run,
  toast,
  updateLibrary,
  useStore,
  type LibrarySection,
  type LibraryViewSection,
} from '../../store';
import { deleteProject, deleteProjects, duplicateProject } from '../../projectOps';
import { fileApi, libraryApi } from '../../desktop';
import { importVibeFile } from '../../aidImport';

export type Item = { id: string; name: string; folder?: string };

/** 조각 세트면 `<세트.조각>` 참조도 바꾼다. */
export function withName(
  library: Library,
  section: LibraryViewSection,
  id: string,
  name: string,
): Library {
  if (section === 'pieceSets') return renamePieceSet(library, id, name);
  if (section === 'projects')
    return patchItem(library, 'projects', id, (entry) => ({
      ...entry,
      name,
      updatedAt: new Date().toISOString(),
    }));
  return patchItem(library, section, id, (entry) => ({ ...entry, name }));
}

export async function deleteItem(section: LibraryViewSection, item: Item) {
  if (section === 'projects') {
    await deleteProject(item);
    openLibrary('projects');
    return;
  }
  const library = useStore.getState().library!;
  if (section === 'presets' && library.presets.length <= 1) {
    toast('생성 설정은 최소 하나가 있어야 합니다.', 'error');
    return;
  }
  if (section === 'pieceSets') {
    const users = projectsUsing(library, 'pieceSet', item.id);
    const ok = await confirmDialog({
      title: '프롬프트 조각 삭제',
      message: (
        <p>
          "{item.name}"을(를) 삭제합니다.
          {users.length
            ? ` 이 조각을 참조하는 작업 ${users.length}개(${users.map((project) => project.name).join(', ')})는 조각을 다시 만들기 전까지 생성할 수 없습니다.`
            : ''}
        </p>
      ),
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    const before = useStore.getState().library!;
    updateLibrary((current) => removeItem(current, 'pieceSets', item.id));
    openLibrary(section);
    toast(`「${item.name}」을(를) 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => {
        updateLibrary(() => before);
        openLibrary(section, item.id);
      },
    });
    return;
  }
  const kind = sectionInfo(section).kind as Exclude<
    ReturnType<typeof sectionInfo>['kind'],
    'project'
  >;
  const users = projectsUsing(library, kind, item.id);
  let replacementId: string | undefined;
  if (users.length) {
    let result: { replacementId: string } | null = null;
    await openDialog((close) => (
      <DeleteUsedDialog
        section={section}
        item={item}
        users={users}
        close={(value) => {
          result = value;
          close();
        }}
      />
    ));
    if (!result) return;
    replacementId = (result as { replacementId: string }).replacementId || undefined;
  } else {
    const ok = await confirmDialog({
      title: `${sectionInfo(section).label} 삭제`,
      message: (
        <p>
          "{item.name}"을(를) 삭제합니다.
          {section === 'references' ? ' 이미지 폴더는 휴지통으로 이동합니다.' : ''}
        </p>
      ),
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
  }
  const before = section === 'references' ? undefined : useStore.getState().library!;
  await run('삭제하는 중', async () => {
    if (section === 'references') await libraryApi().deleteReferenceFiles(item.id);
    updateLibrary((current) => removeItemReassigning(current, section, item.id, replacementId));
    openLibrary(section);
  });
  if (before) {
    toast(`「${item.name}」을(를) 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => {
        updateLibrary(() => before);
        openLibrary(section, item.id);
      },
    });
  }
}

/** 작업이 쓰던 항목은 대신할 항목을 묻지 않고 연결을 비운다. */
export async function deleteItems(section: LibraryViewSection, items: Item[]): Promise<boolean> {
  if (!items.length) return false;
  if (section === 'projects') {
    await deleteProjects(items);
    openLibrary('projects');
    return true;
  }
  if (items.length === 1) {
    await deleteItem(section, items[0]);
    return true;
  }
  const library = useStore.getState().library!;
  if (section === 'presets' && library.presets.length <= items.length) {
    toast('생성 설정은 최소 하나가 있어야 합니다.', 'error');
    return false;
  }
  const kind = sectionInfo(section).kind as Exclude<
    ReturnType<typeof sectionInfo>['kind'],
    'project'
  >;
  const users = new Map<string, string>();
  for (const item of items)
    for (const project of projectsUsing(library, kind, item.id))
      users.set(project.id, project.name);
  const ok = await confirmDialog({
    title: `${sectionInfo(section).label} ${items.length}개 삭제`,
    message: (
      <>
        <p>
          {items
            .slice(0, 5)
            .map((item) => `"${item.name}"`)
            .join(', ')}
          {items.length > 5 ? ` 외 ${items.length - 5}개` : ''}을(를) 삭제합니다.
          {section === 'references' ? ' 이미지 폴더는 휴지통으로 이동합니다.' : ''}
        </p>
        {users.size > 0 && (
          <p className="hint">
            작업 {users.size}개({[...users.values()].join(', ')})가 이 항목을 사용 중입니다. 다른
            항목을 선택하기 전까지 생성할 수 없습니다.
          </p>
        )}
      </>
    ),
    confirmLabel: '삭제',
    danger: true,
  });
  if (!ok) return false;
  const before = section === 'references' ? undefined : useStore.getState().library!;
  await run('삭제하는 중', async () => {
    const ids = items.map((item) => item.id);
    if (section === 'references') for (const id of ids) await libraryApi().deleteReferenceFiles(id);
    updateLibrary((current) =>
      ids.reduce(
        (next, id) =>
          section === 'pieceSets'
            ? removeItem(next, 'pieceSets', id)
            : removeItemReassigning(next, section, id),
        current,
      ),
    );
    openLibrary(section);
  });
  if (before) {
    toast(`${sectionInfo(section).label} ${items.length}개를 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => updateLibrary(() => before),
    });
  }
  return true;
}

export async function duplicateItem(section: LibraryViewSection, item: Item) {
  if (section === 'projects') {
    const copy = duplicateProject(item as Project, { open: false });
    openLibrary('projects', copy.id);
    return;
  }
  const library = useStore.getState().library!;
  const name = duplicateName(library, section, item.name);
  let id = '';
  if (section === 'presets') {
    const copy = clonePreset(item as Preset, name);
    id = copy.id;
    updateLibrary((current) => ({ ...current, presets: [...current.presets, copy] }));
  } else if (section === 'characters') {
    const copy = cloneCharacter(item as Character, name);
    id = copy.id;
    updateLibrary((current) => ({ ...current, characters: [...current.characters, copy] }));
  } else if (section === 'emotionSets') {
    const copy = cloneEmotionSet(item as EmotionSet, name);
    id = copy.id;
    updateLibrary((current) => ({ ...current, emotionSets: [...current.emotionSets, copy] }));
  } else if (section === 'pieceSets') {
    const copy = clonePieceSet(item as PieceSet, name);
    id = copy.id;
    updateLibrary((current) => ({ ...current, pieceSets: [...current.pieceSets, copy] }));
  } else if (section === 'characterReferences') {
    // 그림은 내용 해시 이름이라 같은 파일을 함께 쓴다.
    const copy = { ...(item as CharacterReference), id: newId(), name };
    id = copy.id;
    updateLibrary((current) => ({
      ...current,
      characterReferences: [...current.characterReferences, copy],
    }));
  } else if (section === 'vibes') {
    const copy = { ...(item as Vibe), id: newId(), name };
    id = copy.id;
    updateLibrary((current) => ({ ...current, vibes: [...current.vibes, copy] }));
  } else {
    const copy = cloneReferenceMeta(item as Reference, name);
    id = copy.id;
    await run('인페인트를 복제하는 중', () => libraryApi().copyReferenceFiles(item.id, copy.id));
    updateLibrary((current) => ({ ...current, references: [...current.references, copy] }));
  }
  openLibrary(section, id);
}

export function exportItem(section: LibrarySection, item: Item) {
  void run('내보내는 중', async () => {
    let saved: string | null = null;
    if (section === 'references') saved = await fileApi().exportReference(item as Reference);
    else {
      const data =
        section === 'presets'
          ? exportPreset(item as Preset)
          : section === 'characters'
            ? exportCharacter(item as Character)
            : section === 'pieceSets'
              ? exportPieceSet(item as PieceSet)
              : exportEmotionSet(item as EmotionSet, useStore.getState().library?.pieceSets ?? []);
      saved = await fileApi().saveJsonFile(
        data,
        `${item.name}.json`,
        `${sectionInfo(section).label} 내보내기`,
      );
    }
    if (saved) toast(`저장했습니다: ${saved}`);
  });
}

export function openReferenceFolder(item: Item) {
  void run('폴더를 여는 중', () =>
    libraryApi().openInExplorer({ kind: 'reference', referenceId: item.id }),
  );
}

/** 씬 모음은 empty가 아니면 기본 씬 6개로 시작한다. */
export function createItem(
  section: LibrarySection,
  library: Library,
  options: { empty?: boolean } = {},
): string {
  const taken = (library[section] as Item[]).map((item) => item.name);
  if (section === 'presets') {
    const item = createPreset(uniqueName('새 생성 설정', taken));
    updateLibrary((current) => ({ ...current, presets: [...current.presets, item] }));
    return item.id;
  }
  if (section === 'characters') {
    const item = createCharacter(uniqueName('새 캐릭터', taken));
    updateLibrary((current) => ({ ...current, characters: [...current.characters, item] }));
    return item.id;
  }
  if (section === 'emotionSets') {
    const item = createEmotionSet(uniqueName('새 씬 모음', taken), options.empty ? [] : undefined);
    updateLibrary((current) => ({ ...current, emotionSets: [...current.emotionSets, item] }));
    return item.id;
  }
  if (section === 'pieceSets') {
    const item = createPieceSet(uniqueName('새 프롬프트 조각', taken), [
      { name: '새 조각', prompt: '' },
    ]);
    updateLibrary((current) => ({ ...current, pieceSets: [...current.pieceSets, item] }));
    return item.id;
  }
  if (section === 'characterReferences') {
    const item = createCharacterReference(uniqueName('새 캐릭터 레퍼런스', taken));
    updateLibrary((current) => ({
      ...current,
      characterReferences: [...current.characterReferences, item],
    }));
    return item.id;
  }
  if (section === 'vibes') {
    const item = createVibe(uniqueName('새 바이브', taken));
    updateLibrary((current) => ({ ...current, vibes: [...current.vibes, item] }));
    return item.id;
  }
  const item = createReference(uniqueName('새 인페인트', taken));
  updateLibrary((current) => ({ ...current, references: [...current.references, item] }));
  return item.id;
}

export function itemSubtitle(section: LibraryViewSection, item: Item, library?: Library): string {
  if (section === 'projects') {
    const project = item as Project;
    const mode = project.mode === 'reference' ? '인페인트' : '일반 생성';
    const characterId = project.characters[0]?.characterId;
    const character =
      library?.characters.find((entry) => entry.id === characterId)?.name ?? '캐릭터 없음';
    return `${mode} · ${character}`;
  }
  if (section === 'presets') {
    const preset = item as Preset;
    return `${modelInfo(preset.generation.model)?.label.replace('NAI Diffusion ', '') ?? preset.generation.model} · ${preset.generation.steps} steps`;
  }
  if (section === 'characters') return `프롬프트 세트 ${(item as Character).promptSets.length}개`;
  if (section === 'emotionSets') return `씬 ${(item as EmotionSet).emotions.length}개`;
  if (section === 'pieceSets') return `조각 ${(item as PieceSet).pieces.length}개`;
  if (section === 'characterReferences' || section === 'vibes') {
    const image = (item as CharacterReference | Vibe).image;
    return image ? `${image.width}×${image.height}` : '이미지 없음';
  }
  const reference = item as Reference;
  return reference.image
    ? `${reference.image.canvasWidth}×${reference.image.canvasHeight}`
    : '이미지 없음';
}

/** 여럿이면 묶음 하나로 저장한다. */
export function exportVibeItems(ids: string[]): void {
  void run('바이브를 내보내는 중', async () => {
    const vibes = useStore.getState().library?.vibes.filter((vibe) => ids.includes(vibe.id)) ?? [];
    const saved = await fileApi().exportVibes(vibes);
    if (saved) toast(`저장했습니다: ${saved}`);
  });
}

export function importVibeFromPicker(): void {
  void run('바이브 파일을 가져오는 중', async () => {
    const file = await fileApi().openVibeFile();
    if (file) await importVibeFile(file.text, file.name);
  });
}
