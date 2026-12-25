import type { MenuItem } from './contextMenuStore';

export type ListMenuActions = {
  open: () => void;
  /** 작업만 */
  batchGenerate?: () => void;
  /** 열기 바로 아래 추가 동작(예: 에이전트에 첨부) */
  extraTop?: Array<{ label: string; accessKey: string; onSelect: () => void }>;
  /** 없으면 이름 바꾸기를 막는다(사이드바를 접었을 때). */
  rename?: () => void;
  duplicate: () => void;
  exportJson?: () => void;
  /** 작업만 */
  exports?: Array<{ label: string; accessKey: string; onSelect: () => void }>;
  /** 바이브만 */
  exportVibes?: () => void;
  folder?: () => void;
  remove: () => void;
  pickedCount: number;
  removePicked: () => void;
  /** 없으면 폴더 메뉴를 숨긴다(사이드바를 접었을 때). */
  group?: () => void;
  /** 폴더 안 항목일 때만 */
  ungroup?: () => void;
  /** 터치/웹 환경 순서 이동 */
  moveUp?: () => void;
  moveDown?: () => void;
};

/** 고른 것 중 하나에서 우클릭하면 묶기·삭제는 고른 것 모두에 한다. */
export function listMenu(actions: ListMenuActions): MenuItem[] {
  return [
    { label: '열기', accessKey: 'O', onSelect: actions.open },
    ...(actions.batchGenerate
      ? [
          {
            label:
              actions.pickedCount > 1
                ? `선택한 ${actions.pickedCount}개 작업 일괄 생성`
                : '이 작업 생성',
            accessKey: 'B',
            onSelect: actions.batchGenerate,
          },
        ]
      : []),
    ...(actions.extraTop ?? []),
    {
      label: '이름 바꾸기',
      accessKey: 'M',
      disabled: !actions.rename,
      onSelect: () => actions.rename?.(),
    },
    { label: '복제', accessKey: 'U', onSelect: actions.duplicate },
    ...(actions.exportJson
      ? [{ label: 'JSON 내보내기', accessKey: 'J', onSelect: actions.exportJson }]
      : []),
    ...(actions.exports ?? []),
    ...(actions.exportVibes
      ? [
          {
            label:
              actions.pickedCount > 1
                ? `선택한 ${actions.pickedCount}개를 바이브 묶음으로 내보내기`
                : '바이브 파일로 내보내기',
            accessKey: 'V',
            onSelect: actions.exportVibes,
          },
        ]
      : []),
    ...(actions.folder ? [{ label: '폴더 열기', accessKey: 'E', onSelect: actions.folder }] : []),
    ...(actions.group
      ? [
          'divider' as const,
          {
            label:
              actions.pickedCount > 1
                ? `선택한 ${actions.pickedCount}개를 폴더로 묶기`
                : '폴더로 묶기',
            accessKey: 'G',
            hint: 'Ctrl+G',
            onSelect: actions.group,
          },
        ]
      : []),
    ...(actions.ungroup
      ? [{ label: '폴더에서 빼기', accessKey: 'N', onSelect: actions.ungroup }]
      : []),
    ...(actions.moveUp || actions.moveDown
      ? [
          'divider' as const,
          { label: '위로 이동', disabled: !actions.moveUp, onSelect: () => actions.moveUp?.() },
          {
            label: '아래로 이동',
            disabled: !actions.moveDown,
            onSelect: () => actions.moveDown?.(),
          },
        ]
      : []),
    'divider',
    actions.pickedCount > 1
      ? {
          label: `선택한 ${actions.pickedCount}개 삭제`,
          accessKey: 'D',
          danger: true,
          onSelect: actions.removePicked,
        }
      : { label: '삭제', accessKey: 'D', danger: true, onSelect: actions.remove },
  ];
}
