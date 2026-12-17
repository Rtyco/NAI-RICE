import { Modal } from '../../components/Dialogs';
import { setSettingsOpen } from '../../store';

const ADDED: Array<{ title: string; lead: string; items: string[] }> = [
  {
    title: '갤러리 · 결과 · 비교',
    lead: '갤러리 상태 필터와 조합별 대표 이미지, A/B 이미지 비교 보기를 지원하게 바꿨습니다.',
    items: [
      '갤러리 상태 필터(미생성·대표 미지정·실패·생성 포함·생성 제외) 및 진행률 표시',
      '조합 칸이 있는 씬의 조합별 대표 이미지 지정 및 조합별 내보내기 반영',
      '씬 상세·자유 생성의 A/B 이미지 비교 보기 (C): 나란히 보기·겹쳐 보기, 기준 이미지 고정 및 즐겨찾기 비교',
      '자유 생성 결과 즐겨찾기 (F)',
    ],
  },
  {
    title: '프롬프트 · 내보내기',
    lead: '프롬프트 조각 자동완성과 가중치 조절, 내보내기 후처리를 지원하게 바꿨습니다.',
    items: [
      '프롬프트 입력창의 <세트.조각> 자동완성 및 Ctrl+↑/↓ 가중치 조절',
      '이미지 내보내기 후처리: 크기 조절, 투명 여백 자르기, 메타데이터·스텔스 알파 제거',
    ],
  },
  {
    title: '생성 큐 · 작업',
    lead: '생성 큐 순서 변경과 다중 선택 취소·재시도, 다중 작업 일괄 생성을 지원하게 바꿨습니다.',
    items: [
      '생성 큐 드래그 순서 변경, 「맨 앞으로 이동」, 「큐 맨 앞에 생성」',
      '생성 큐 다중 선택(드래그 선택·체크박스) 일괄 취소 및 선택 재시도',
      '사이드바 다중 작업·폴더 일괄 생성',
    ],
  },
];

export function WhatsNewDialog({ version, close }: { version: string; close: () => void }) {
  return (
    <Modal
      wide
      title={`${version}에서 바뀐 점`}
      onClose={close}
      footer={
        <>
          <button
            className="link-button"
            onClick={() => {
              close();
              setSettingsOpen(true, 'keys');
            }}
          >
            단축키 전체 보기 (F1)
          </button>
          <div className="header-spacer" />
          <button className="accent" onClick={close}>
            확인
          </button>
        </>
      }
    >
      <div className="whats-new">
        {ADDED.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <p className="whats-new-lead">{group.lead}</p>
            <ul className="whats-new-list">
              {group.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}
