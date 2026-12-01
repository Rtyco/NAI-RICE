import { Modal } from '../../components/Dialogs';
import { setSettingsOpen } from '../../store';

const ADDED: Array<{ title: string; lead: string; items: string[] }> = [
  {
    title: 'NovelAI V5 · 프롬프트',
    lead: 'V5 투명 배경 자동 추가와 최신 단부루·V5 태그 자동완성 및 문법 검사를 지원하게 바꿨습니다.',
    items: [
      'V5 전용 transparent background 프롬프트 자동 추가 및 위치 설정',
      '단부루 태그 목록 갱신(작가 태그 확대) 및 NovelAI V5 특수 태그 자동완성',
      '프롬프트 문법 검사기에 NovelAI 문법(||a|b||, artist:, rating:, Text:, V5 특수 태그) 추가',
      '프로그램 설정 › 태그의 「NovelAI V5 지원 태그 · 문법」 안내',
    ],
  },
  {
    title: '결과 · 화면',
    lead: '대표(없으면 최신) 이미지를 남기고 결과를 한꺼번에 비우며, 설정 줄 칩 선택을 바로 해제할 수 있게 바꿨습니다.',
    items: [
      '결과 삭제·정리 시 대표 이미지가 없는 씬도 최신 1장 유지',
      '작업 메뉴의 「대표 외 결과 삭제」와 씬 상세 메뉴의 「결과만 삭제」',
      '상단 설정 줄 칩 고르기 창의 「전체 해제」 버튼',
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
