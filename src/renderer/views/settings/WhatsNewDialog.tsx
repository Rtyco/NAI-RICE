import { Modal } from '../../components/Dialogs';
import { setSettingsOpen } from '../../store';

const ADDED: Array<{ title: string; lead: string; items: string[] }> = [
  {
    title: 'AI 에이전트 · MCP',
    lead: '내장 AI 에이전트와 외부 AI 도구로 캐릭터와 씬 모음을 만들고 이미지 생성을 요청할 수 있도록 바꿨습니다.',
    items: [
      'AI 에이전트 채팅 (Ctrl+Shift+A), 작업·카드 참조와 대화 기록 관리',
      'OpenAI 호환·Gemini·Vertex AI·Anthropic·GitHub Copilot 연결, 모델별 응답 설정과 스트리밍',
      '단계별 실행 계획, 도구별 승인과 실행 취소, 토큰·비용 한도와 계속 진행',
      '내장 태그 사전 검색과 프롬프트 저장 시 태그 검증',
      'AI · MCP 모드 (Ctrl+Shift+M), 외부 클라이언트 연결, 도구 관리와 이미지·에이전트 컨텍스트 접근 권한',
    ],
  },
  {
    title: 'Risu 카드 · 내보내기',
    lead: 'Risu 카드 편집과 선택한 이미지의 일괄 내보내기를 지원하게 바꿨습니다.',
    items: [
      'CHARX·PNG·JSON 카드 불러오기와 저장, 로어북 편집과 씬 이미지 담기',
      '캐릭터 시트·시리즈 시트, 작성 언어 개별 설정과 Risu 카드 작성 가이드',
      '자유 생성·히스토리에서 여러 이미지 선택과 일괄 내보내기',
    ],
  },
  {
    title: '모바일 · Docker',
    lead: 'Docker로 서버를 실행해 휴대폰에서도 작업을 이어갈 수 있도록 바꿨습니다.',
    items: [
      '프로그램 설정 › 모바일 · Docker에서 서버 관리',
      '휴대폰 홈 화면에 추가, 전체 화면, 터치용 하단 메뉴와 길게 눌러 드래그 다중 선택·두 손가락 확대/축소',
      '브라우저에서 이미지 생성, Risu 카드 편집과 AI 에이전트 사용',
      '여러 기기에서 작업 동기화와 동시 수정 시 편집본 별도 보관',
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
