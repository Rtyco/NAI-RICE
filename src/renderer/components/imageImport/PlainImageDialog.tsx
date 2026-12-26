import type { RisuCardAttachment } from '../../../core/ai/types';
import { createReference } from '../../../core/model/defaults';
import { patchItem } from '../../../core/model/mutations';
import { useAgentStore } from '../../agentStore';
import { addAidFromImage, type AidSection } from '../../aidImport';
import { risuApi, appCapabilities } from '../../desktop';
import { setAgentDrawerOpen } from '../../layout';
import { openRisuCardTab, useRisuStore } from '../../risuStore';
import { confirmRisuCardAiWarning, confirmRisuWorkspaceOpen } from '../../risuWarning';
import {
  currentProject,
  openLibrary,
  run,
  setPendingReference,
  toast,
  updateLibrary,
  useLibrary,
} from '../../store';
import { Modal } from '../Dialogs';
import type { DroppedImage } from './ImageImportDialog';

export function PlainImageDialog({
  image,
  risuCard,
  rawBytes,
  close,
}: {
  image: DroppedImage;
  risuCard?: RisuCardAttachment;
  rawBytes?: Uint8Array;
  close: () => void;
}) {
  const library = useLibrary();
  const project = currentProject();
  const reference = project
    ? library.references.find((item) => item.id === project.referenceId)
    : undefined;
  const stem = image.name.replace(/\.[^.]+$/, '');
  const assign = (mode: 'current' | 'new') => {
    let id = reference?.id;
    if (mode === 'new' || !id) {
      const created = createReference(stem);
      id = created.id;
      updateLibrary((current) => {
        let next = { ...current, references: [...current.references, created] };
        if (project)
          next = patchItem(next, 'projects', project.id, (item) => ({
            ...item,
            referenceId: created.id,
          }));
        return next;
      });
    }
    setPendingReference({ referenceId: id, dataUrl: image.dataUrl, name: image.name });
    openLibrary('references', id);
    close();
  };
  const addAid = (section: AidSection) =>
    void run('이미지를 추가하는 중', async () => {
      const id = await addAidFromImage(section, image, stem, project?.id);
      const label = section === 'characterReferences' ? '캐릭터 레퍼런스' : '바이브';
      if (project) toast(`새 ${label}를 만들어 작업 "${project.name}"에 넣었습니다.`);
      else openLibrary(section, id);
      close();
    });
  const linked = project ? ' (현재 작업에 연결)' : '';
  return (
    <Modal title="이미지 사용" onClose={close}>
      <div className="image-import">
        <img src={image.dataUrl} alt="" className="import-preview" />
        <div className="import-options">
          <p>
            {risuCard
              ? `Risu 캐릭터 카드 「${risuCard.name}」 메타데이터가 감지되었습니다.`
              : '이 이미지에는 NovelAI 생성 정보가 없습니다.'}
          </p>
          {risuCard && rawBytes && (
            <button
              className="accent"
              onClick={() =>
                void (async () => {
                  if (!(await confirmRisuWorkspaceOpen(image.name))) return;
                  await run('Risu 카드를 여는 중', async () => {
                    const summary = await risuApi().risuOpenBytes(image.name, rawBytes);
                    useRisuStore.setState({ summary, thumbs: {} });
                    openRisuCardTab();
                    toast(`Risu 카드 「${summary.fields.name || image.name}」을(를) 열었습니다.`);
                    close();
                  });
                })()
              }
            >
              Risu 카드 탭에서 편집
            </button>
          )}
          {risuCard && appCapabilities().agentAvailable && (
            <button
              className={rawBytes ? '' : 'accent'}
              onClick={() =>
                void (async () => {
                  const ok = await confirmRisuCardAiWarning({
                    channel: 'agent',
                    cardName: risuCard.name,
                    sourceName: risuCard.sourceName,
                  });
                  if (!ok) return;
                  useAgentStore.setState({ attachedCard: risuCard });
                  setAgentDrawerOpen(true);
                  toast(`Risu 카드 「${risuCard.name}」을(를) AI 에이전트에 첨부했습니다.`);
                  close();
                })()
              }
            >
              AI 에이전트에 Risu 카드로 첨부
            </button>
          )}
          {reference && (
            <button className={risuCard ? '' : 'accent'} onClick={() => assign('current')}>
              현재 인페인트 "{reference.name}"의 참고 이미지 교체
            </button>
          )}
          <button onClick={() => assign('new')}>새 인페인트로 추가{linked}</button>
          <button onClick={() => addAid('characterReferences')}>
            새 캐릭터 레퍼런스로 추가{linked}
          </button>
          <button onClick={() => addAid('vibes')}>새 바이브로 추가{linked}</button>
          <button onClick={close}>취소</button>
        </div>
      </div>
    </Modal>
  );
}
