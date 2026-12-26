import { createElement } from 'react';
import type { AgentContextRefTargetKind, AgentTargetKind } from '../core/ai/types';
import { openDialog } from './components/dialogStack';
import { FolderBriefDialog } from './components/FolderBriefDialog';
import type { IconName } from './components/Icon';
import { appCapabilities } from './desktop';
import { setWorkspaceMode } from './layout';
import { openMcpAgentSettings, setAiStudioSection } from './mcpStore';
import { openLibrary, openProject, toast, useStore } from './store';

const TARGET_ICONS: Record<AgentTargetKind, IconName> = {
  project: 'project',
  character: 'character',
  emotionSet: 'emotion',
  pieceSet: 'tag',
  folderBrief: 'folder',
  risu: 'card',
};

export function agentTargetIcon(kind: AgentTargetKind): IconName {
  return TARGET_ICONS[kind];
}

export function navigateToAgentTarget(target: {
  kind: AgentContextRefTargetKind;
  id?: string;
}): boolean {
  const library = useStore.getState().library;
  if (target.kind === 'settings') {
    void openMcpAgentSettings();
    return true;
  }
  if (target.kind === 'risu') {
    if (!appCapabilities().risuAvailable) return false;
    setWorkspaceMode('mcp');
    setAiStudioSection('risu');
    return true;
  }
  const id = target.id?.trim();
  if (!id) return false;

  if (target.kind === 'folderBrief') {
    void openDialog((close) => createElement(FolderBriefDialog, { folderName: id, close }));
    return true;
  }
  if (target.kind === 'project') {
    if (!library?.projects.some((item) => item.id === id)) {
      toast('해당 작업을 찾을 수 없습니다.', 'error');
      return false;
    }
    setWorkspaceMode('normal');
    openProject(id);
    return true;
  }
  if (target.kind === 'character') {
    if (!library?.characters.some((item) => item.id === id)) {
      toast('해당 캐릭터를 찾을 수 없습니다.', 'error');
      return false;
    }
    setWorkspaceMode('normal');
    openLibrary('characters', id);
    return true;
  }
  if (target.kind === 'emotionSet') {
    if (!library?.emotionSets.some((item) => item.id === id)) {
      toast('해당 씬 모음을 찾을 수 없습니다.', 'error');
      return false;
    }
    setWorkspaceMode('normal');
    openLibrary('emotionSets', id);
    return true;
  }
  if (target.kind === 'pieceSet') {
    if (!library?.pieceSets.some((item) => item.id === id)) {
      toast('해당 조각 모음을 찾을 수 없습니다.', 'error');
      return false;
    }
    setWorkspaceMode('normal');
    openLibrary('pieceSets', id);
    return true;
  }
  return false;
}
