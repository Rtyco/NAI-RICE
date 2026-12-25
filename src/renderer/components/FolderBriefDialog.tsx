import { useState } from 'react';
import type { FolderBrief } from '../../core/domain/types';
import { setFolderBrief } from '../../core/model/folders';
import { toast, updateLibrary, useLibrary } from '../store';
import { Modal } from './Dialogs';

export function FolderBriefDialog({
  folderName,
  close,
}: {
  folderName: string;
  close: () => void;
}) {
  const library = useLibrary();
  const existing = library.folderBriefs?.[folderName];
  const memberProjects = library.projects.filter((project) => project.folder === folderName);
  const memberCharNames = [
    ...new Set(
      memberProjects.flatMap((project) =>
        project.characters
          .map((slot) => library.characters.find((c) => c.id === slot.characterId)?.name)
          .filter((name): name is string => Boolean(name)),
      ),
    ),
  ];

  const [summary, setSummary] = useState(existing?.summary ?? '');
  const [styleGuide, setStyleGuide] = useState(existing?.styleGuide ?? '');
  const [avoid, setAvoid] = useState(existing?.avoid ?? '');
  const [preferredPresetId, setPreferredPresetId] = useState(existing?.preferredPresetId ?? '');
  const [preferredEmotionSetId, setPreferredEmotionSetId] = useState(
    existing?.preferredEmotionSetId ?? '',
  );
  const [sourceCardName, setSourceCardName] = useState(existing?.sourceCardName ?? '');

  const save = () => {
    const brief: FolderBrief = {
      summary,
      styleGuide,
      avoid,
      preferredPresetId,
      preferredEmotionSetId,
      sourceCardName,
      updatedAt: new Date().toISOString(),
    };
    updateLibrary((current) => setFolderBrief(current, folderName, brief));
    toast(`「${folderName}」 시리즈 시트를 저장했습니다.`);
    close();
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

        <label className="field">
          <span>출처 카드</span>
          <input
            type="text"
            value={sourceCardName}
            placeholder="예: luna_lapis.charx"
            onChange={(event) => setSourceCardName(event.target.value)}
          />
        </label>
      </div>
    </Modal>
  );
}
