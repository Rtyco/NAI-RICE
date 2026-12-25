import { useState } from 'react';
import { Modal } from '../components/Dialogs';
import { Icon, type IconName } from '../components/Icon';
import { appCapabilities } from '../desktop';
import { setSettingsOpen, useStore } from '../store';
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

const ALL_TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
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

export function SettingsModal() {
  const caps = appCapabilities();
  const tabs = ALL_TABS.filter((item) => {
    if (item.id === 'mcp' || item.id === 'agent') return caps.mcpAvailable;
    if (item.id === 'docker') return caps.dockerAvailable;
    if (item.id === 'security') return caps.hasAuth;
    return true;
  });
  const [tab, setTab] = useState<Tab>(() => {
    const initial = useStore.getState().settingsTab;
    return tabs.find((item) => item.id === initial)?.id ?? 'account';
  });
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
        <div className="settings-body">
          {tab === 'account' && <AccountTab />}
          {tab === 'security' && <SecurityTab />}
          {tab === 'agent' && <AiAgentTab />}
          {tab === 'mcp' && <McpTab />}
          {tab === 'docker' && <DockerTab />}
          {tab === 'output' && <OutputTab />}
          {tab === 'notify' && <NotifyTab />}
          {tab === 'tags' && <TagsTab />}
          {tab === 'storage' && <StorageTab />}
          {tab === 'appearance' && <AppearanceTab />}
          {tab === 'keys' && <ShortcutsTab />}
          {tab === 'info' && <InfoTab />}
        </div>
      </div>
    </Modal>
  );
}
