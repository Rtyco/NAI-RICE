import { useEffect, useRef, useState } from 'react';
import { shownV5Quota } from '../../core/providers/NaiCost';
import { Modal } from '../components/Dialogs';
import { Icon, type IconName } from '../components/Icon';
import { appCapabilities } from '../desktop';
import { useLayout } from '../layout';
import { useMcpStore } from '../mcpStore';
import { usePwaState } from '../pwaInstall';
import { setSettingsOpen, useLibrary, useStore } from '../store';
import { MODE_LABELS, THEMES } from '../theme';
import { AccountTab } from './settings/AccountTab';
import { AiAgentTab } from './settings/AiAgentTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { DockerTab } from './settings/DockerTab';
import { InfoTab } from './settings/InfoTab';
import { McpTab } from './settings/McpTab';
import { NotifyTab } from './settings/NotifyTab';
import { OutputTab } from './settings/OutputTab';
import { SecurityTab } from './settings/SecurityTab';
import { ShortcutsTab } from './settings/ShortcutsTab';
import { StorageTab } from './settings/StorageTab';
import { TagsTab } from './settings/TagsTab';

type Tab =
  | 'account'
  | 'security'
  | 'agent'
  | 'mcp'
  | 'docker'
  | 'output'
  | 'notify'
  | 'tags'
  | 'appearance'
  | 'storage'
  | 'keys'
  | 'info';

type TabMeta = { id: Tab; label: string; icon: IconName };

const ALL_TABS: TabMeta[] = [
  { id: 'account', label: 'NovelAI 계정 · 요청', icon: 'account' },
  { id: 'security', label: '접속 보안', icon: 'shield' },
  { id: 'agent', label: 'AI 에이전트', icon: 'agent' },
  { id: 'mcp', label: 'MCP 서버', icon: 'mcp' },
  { id: 'docker', label: '모바일 · Docker', icon: 'mobile' },
  { id: 'output', label: '결과 · 내보내기', icon: 'output' },
  { id: 'notify', label: '알림', icon: 'bell' },
  { id: 'tags', label: '태그', icon: 'tag' },
  { id: 'appearance', label: '화면 · 테마', icon: 'palette' },
  { id: 'storage', label: '저장 공간 · 백업', icon: 'storage' },
  { id: 'keys', label: '단축키', icon: 'keyboard' },
  { id: 'info', label: '정보 · 업데이트', icon: 'info' },
];

const MOBILE_GROUPS: Array<{ title: string; ids: Tab[] }> = [
  { title: '계정 · 보안', ids: ['account', 'security'] },
  { title: 'AI · 원격', ids: ['agent', 'mcp', 'docker'] },
  { title: '생성 · 화면', ids: ['output', 'notify', 'tags', 'appearance'] },
  { title: '저장 · 정보', ids: ['storage', 'keys', 'info'] },
];

function renderTabBody(tab: Tab) {
  switch (tab) {
    case 'account':
      return <AccountTab />;
    case 'security':
      return <SecurityTab />;
    case 'agent':
      return <AiAgentTab />;
    case 'mcp':
      return <McpTab />;
    case 'docker':
      return <DockerTab />;
    case 'output':
      return <OutputTab />;
    case 'notify':
      return <NotifyTab />;
    case 'tags':
      return <TagsTab />;
    case 'storage':
      return <StorageTab />;
    case 'appearance':
      return <AppearanceTab />;
    case 'keys':
      return <ShortcutsTab />;
    case 'info':
      return <InfoTab />;
  }
}

export function SettingsModal() {
  const caps = appCapabilities();
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const settings = useLibrary().settings;
  const token = useStore((state) => state.token);
  const version = useStore((state) => state.version);
  const update = useStore((state) => state.update);
  const mcpStatus = useMcpStore((state) => state.status);
  const pwaStandalone = usePwaState((state) => state.standalone);

  const tabs = ALL_TABS.filter((item) => {
    if (item.id === 'mcp') return caps.mcpAvailable;
    if (item.id === 'agent') return caps.agentAvailable;
    if (item.id === 'docker') return caps.dockerAvailable;
    if (item.id === 'security') return caps.hasAuth;
    return true;
  });

  const [tab, setTab] = useState<Tab>(() => {
    const initial = useStore.getState().settingsTab;
    return tabs.find((item) => item.id === initial)?.id ?? 'account';
  });
  const [mobileView, setMobileView] = useState<'list' | 'detail'>(() => {
    const initial = useStore.getState().settingsTab;
    return initial && tabs.some((item) => item.id === initial) ? 'detail' : 'list';
  });
  const [sectionSheetOpen, setSectionSheetOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [tab, mobileView]);

  useEffect(() => {
    if (!isPhone) setSectionSheetOpen(false);
  }, [isPhone]);

  const activeMeta = tabs.find((item) => item.id === tab) ?? tabs[0];

  const summaryOf = (id: Tab): string => {
    switch (id) {
      case 'account': {
        if (token.valid) {
          const quota = shownV5Quota(token);
          const anlas = `${token.anlas?.toLocaleString() ?? '—'} Anlas`;
          return quota === undefined ? anlas : `${anlas} · V5 ${quota}%`;
        }
        return token.stored ? '토큰 저장됨' : '미설정';
      }
      case 'security': {
        const authLabel =
          caps.authMode === 'tailscale'
            ? 'Tailscale 인증'
            : caps.authMode === 'proxy'
              ? '리버스 프록시'
              : caps.authMode === 'password'
                ? '비밀번호'
                : '';
        const displayLabel = pwaStandalone ? '독립 앱' : '브라우저 탭';
        return authLabel ? `${authLabel} · ${displayLabel}` : displayLabel;
      }
      case 'agent':
        return settings.agent.model.trim() || '미설정';
      case 'mcp':
        return mcpStatus.running ? `실행 중 (:${mcpStatus.port})` : '중지됨';
      case 'docker':
        return '';
      case 'output':
        return `${settings.storageFormat === 'png' ? 'PNG' : 'WebP 무손실'} · ${settings.export.format.toUpperCase()}`;
      case 'notify':
        return settings.anlasConfirm.mode === 'any'
          ? 'Anlas 항상 확인'
          : settings.anlasConfirm.mode === 'over'
            ? `Anlas ${settings.anlasConfirm.over} 이상 확인`
            : 'Anlas 확인 끔';
      case 'tags':
        return settings.tagAutocomplete ? '자동완성 켬' : '자동완성 끔';
      case 'appearance':
        return `${MODE_LABELS[settings.appearance.mode]} · ${THEMES[settings.appearance.theme].label} · ${settings.appearance.promptFontSize}px`;
      case 'storage':
        return `자동 백업 ${settings.keepBackups}개`;
      case 'keys':
        return '';
      case 'info':
        return update?.newer
          ? `v${version} · 새 버전 ${update.latest}`
          : version
            ? `v${version}`
            : '';
    }
  };

  if (!isPhone) {
    return (
      <Modal title="프로그램 설정" onClose={() => setSettingsOpen(false)} wide>
        <div className="settings-layout">
          <nav className="settings-tabs">
            {tabs.map((item) => (
              <button
                key={item.id}
                className={tab === item.id ? 'active' : ''}
                onClick={() => setTab(item.id)}
              >
                <Icon name={item.icon} />
                {item.label}
              </button>
            ))}
          </nav>
          <div className="settings-body" ref={bodyRef}>
            {renderTabBody(tab)}
          </div>
        </div>
      </Modal>
    );
  }

  const handleClose = () => {
    if (sectionSheetOpen) {
      setSectionSheetOpen(false);
      return;
    }
    setSettingsOpen(false);
  };

  const openSection = (id: Tab) => {
    setTab(id);
    setMobileView('detail');
    setSectionSheetOpen(false);
  };

  const tabMap = new Map(tabs.map((item) => [item.id, item]));
  const groupedTabs = MOBILE_GROUPS.map((group) => ({
    title: group.title,
    items: group.ids.map((id) => tabMap.get(id)).filter((item): item is TabMeta => Boolean(item)),
  })).filter((group) => group.items.length > 0);

  return (
    <Modal
      title={mobileView === 'detail' ? activeMeta.label : '프로그램 설정'}
      onClose={handleClose}
      wide
      hideHeader
      className="settings-mobile-modal"
    >
      <div className="settings-mobile-shell">
        <header className="settings-mobile-head">
          {mobileView === 'detail' && (
            <button
              type="button"
              className="icon-button"
              aria-label="설정 목록"
              title="설정 목록"
              onClick={() => {
                setSectionSheetOpen(false);
                setMobileView('list');
              }}
            >
              <Icon name="chevron-left" size={18} />
            </button>
          )}
          <div className="settings-mobile-title">
            {mobileView === 'detail' && <Icon name={activeMeta.icon} size={16} />}
            <b>{mobileView === 'detail' ? activeMeta.label : '프로그램 설정'}</b>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="닫기"
            title="닫기"
            onClick={() => setSettingsOpen(false)}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="settings-body settings-mobile-scroll" ref={bodyRef}>
          {mobileView === 'list' ? (
            <nav className="settings-mobile-list" aria-label="설정 항목">
              {groupedTabs.map((group) => (
                <section key={group.title} className="settings-mobile-group">
                  <h3 className="settings-mobile-group-title">{group.title}</h3>
                  <div className="settings-mobile-group-card">
                    {group.items.map((item) => {
                      const summary = summaryOf(item.id);
                      const hasUpdate = item.id === 'info' && Boolean(update?.newer);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="settings-mobile-row"
                          onClick={() => openSection(item.id)}
                        >
                          <span className="settings-mobile-row-icon">
                            <Icon name={item.icon} size={16} />
                          </span>
                          <span className="settings-mobile-row-text">
                            <b>{item.label}</b>
                            {summary && (
                              <small className={hasUpdate ? 'accent' : ''}>{summary}</small>
                            )}
                          </span>
                          <Icon name="chevron" size={14} className="settings-mobile-row-chevron" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </nav>
          ) : (
            <div key={tab} className="settings-mobile-detail animate-in">
              {renderTabBody(tab)}
            </div>
          )}
        </div>

        <footer className="settings-mobile-dock" role="toolbar" aria-label="설정 이동">
          {mobileView === 'detail' ? (
            <>
              <button
                type="button"
                className="mobile-dock-btn"
                onClick={() => {
                  setSectionSheetOpen(false);
                  setMobileView('list');
                }}
              >
                <Icon name="chevron-left" size={16} />
                <span>목록</span>
              </button>
              <button
                type="button"
                className={`mobile-dock-btn settings-dock-jump ${sectionSheetOpen ? 'active' : ''}`}
                aria-expanded={sectionSheetOpen}
                onClick={() => setSectionSheetOpen((open) => !open)}
              >
                <Icon name={activeMeta.icon} size={15} />
                <span>{activeMeta.label}</span>
                <Icon name="chevron" size={13} className="settings-dock-caret" />
              </button>
            </>
          ) : (
            version && <span className="settings-mobile-dock-ver">NAI RICE v{version}</span>
          )}
          <div className="header-spacer" />
          <button type="button" className="mobile-dock-btn" onClick={() => setSettingsOpen(false)}>
            <Icon name="close" size={15} />
            <span>닫기</span>
          </button>
        </footer>

        {sectionSheetOpen && (
          <>
            <div
              className="settings-sheet-backdrop"
              aria-hidden="true"
              onClick={() => setSectionSheetOpen(false)}
            />
            <section
              className="mobile-bottom-sheet settings-section-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="설정 이동"
            >
              <div className="mobile-sheet-handle" aria-hidden="true" />
              <header className="mobile-sheet-head">
                <b>설정 이동</b>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="닫기"
                  onClick={() => setSectionSheetOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </header>
              <div className="mobile-sheet-body">
                <div className="settings-sheet-list">
                  {tabs.map((item) => {
                    const summary = summaryOf(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`settings-sheet-item ${item.id === tab ? 'active' : ''}`}
                        onClick={() => openSection(item.id)}
                      >
                        <Icon name={item.icon} size={16} />
                        <span>
                          <b>{item.label}</b>
                          {summary && <small>{summary}</small>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
