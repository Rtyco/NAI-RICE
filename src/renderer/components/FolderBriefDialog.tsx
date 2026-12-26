import { appCapabilities } from '../desktop';
import { useState } from 'react';
import type { FolderBrief, RisuSheetDraft } from '../../core/domain/types';
import { setFolderBrief } from '../../core/model/folders';
import { mergeRisuCardIntoFolderBrief } from '../../core/risu/RisuSheetBridge';
import { createRisuCardFromFolder, useRisuStore } from '../risuStore';
import { toast, updateLibrary, useLibrary } from '../store';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { RisuSheetDraftEditor } from './RisuSheetDraftEditor';

export function FolderBriefDialog({
  folderName,
  close,
}: {
  folderName: string;
  close: () => void;
}) {
  const library = useLibrary();
  const openRisu = useRisuStore((state) => state.summary);
  const existing = library.folderBriefs?.[folderName];
  const memberProjects = library.projects.filter((project) => project.folder === folderName);
  const memberCharIds = new Set(
    memberProjects.flatMap((project) => project.characters.map((slot) => slot.characterId)),
  );
  const memberCharacters = library.characters.filter(
    (char) => char.folder === folderName || memberCharIds.has(char.id),
  );
  const memberCharNames = memberCharacters.map((char) => char.name);

  const [summary, setSummary] = useState(existing?.summary ?? '');
  const [styleGuide, setStyleGuide] = useState(existing?.styleGuide ?? '');
  const [avoid, setAvoid] = useState(existing?.avoid ?? '');
  const [preferredPresetId, setPreferredPresetId] = useState(existing?.preferredPresetId ?? '');
  const [preferredEmotionSetId, setPreferredEmotionSetId] = useState(
    existing?.preferredEmotionSetId ?? '',
  );
  const [sourceCardName, setSourceCardName] = useState(existing?.sourceCardName ?? '');
  const [risuDraft, setRisuDraft] = useState<RisuSheetDraft | undefined>(existing?.risuDraft);

  const buildBrief = (): FolderBrief => ({
    summary,
    styleGuide,
    avoid,
    preferredPresetId,
    preferredEmotionSetId,
    sourceCardName,
    ...(risuDraft ? { risuDraft } : {}),
    updatedAt: new Date().toISOString(),
  });

  const save = () => {
    updateLibrary((current) => setFolderBrief(current, folderName, buildBrief()));
    toast(`「${folderName}」 시리즈 시트를 저장했습니다.`);
    close();
  };

  const buildRisuCard = () => {
    const brief = buildBrief();
    updateLibrary((current) => setFolderBrief(current, folderName, brief));
    close();
    void createRisuCardFromFolder(folderName, brief, memberCharacters);
  };

  const importFromOpenRisu = () => {
    if (!openRisu) return;
    const merged = mergeRisuCardIntoFolderBrief(openRisu, buildBrief());
    if (!merged) return;
    setSummary(merged.summary ?? '');
    setSourceCardName(merged.sourceCardName ?? '');
    setRisuDraft(merged.risuDraft);
    toast(`열린 Risu 카드 「${openRisu.fields.name || openRisu.sourceName}」 정보를 가져왔습니다.`);
  };

  const clear = () => {
    updateLibrary((current) => setFolderBrief(current, folderName, undefined));
    toast(`「${folderName}」 시리즈 시트를 비웠습니다.`);
    close();
  };

  return (
    <Modal
      title={`시리즈 시트 · ${folderName}`}
      onClose={close}
      wide
      footer={
        <>
          {existing && (
            <button type="button" className="danger-quiet" onClick={clear}>
              비우기
            </button>
          )}
          {appCapabilities().risuAvailable && (
            <button type="button" className="with-icon" onClick={buildRisuCard}>
              <Icon name="card" size={13} /> Risu 카드 만들기
            </button>
          )}
          <div className="header-spacer" />
          <button type="button" onClick={close}>
            취소
          </button>
          <button type="button" className="accent" onClick={save}>
            저장
          </button>
        </>
      }
    >
      <div className="brief-form">
        <div className="brief-meta-row">
          <span className="pill">작업 {memberProjects.length}개</span>
          {memberCharNames.slice(0, 8).map((name) => (
            <span key={name} className="pill">
              {name}
            </span>
          ))}
        </div>

        <label className="field">
          <span>시리즈 · 세계관 요약</span>
          <textarea
            rows={3}
            value={summary}
            placeholder="세계관, 작품 분위기, 공통 설정"
            onChange={(event) => setSummary(event.target.value)}
          />
        </label>

        <label className="field">
          <span>공통 화풍 · 분위기</span>
          <textarea
            rows={3}
            value={styleGuide}
            placeholder="공통 조명, 색감, 배경, 구도 방향"
            onChange={(event) => setStyleGuide(event.target.value)}
          />
        </label>

        <label className="field">
          <span>공통 금지 사항</span>
          <textarea
            rows={2}
            value={avoid}
            placeholder="피해야 할 요소, 캐릭터 공통 주의점"
            onChange={(event) => setAvoid(event.target.value)}
          />
        </label>

        <div className="two-column-fields">
          <label className="field">
            <span>기본 생성 설정</span>
            <select
              value={preferredPresetId}
              onChange={(event) => setPreferredPresetId(event.target.value)}
            >
              <option value="">미지정</option>
              {library.presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>기본 씬 모음</span>
            <select
              value={preferredEmotionSetId}
              onChange={(event) => setPreferredEmotionSetId(event.target.value)}
            >
              <option value="">미지정</option>
              {library.emotionSets.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.name} ({set.emotions.length})
                </option>
              ))}
            </select>
          </label>
        </div>

        <RisuSheetDraftEditor
          draft={risuDraft}
          defaultLorebookName={`${folderName} 로어북`}
          onChange={setRisuDraft}
        />

        <div className="brief-footer-row">
          <label className="field">
            <span>출처 카드</span>
            <input
              type="text"
              value={sourceCardName}
              placeholder="예: luna_lapis.charx"
              onChange={(event) => setSourceCardName(event.target.value)}
            />
          </label>
          {openRisu && (
            <button type="button" className="link-button" onClick={importFromOpenRisu}>
              열린 카드에서 가져오기
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
