import { useEffect, useMemo, useRef, useState } from 'react';
import { projectsUsing } from '../../../core/model/defaults';
import { Icon } from '../../components/Icon';
import { selectRisuCard, useRisuStore } from '../../risuStore';
import { sectionInfo } from '../../sections';
import { openProject, useLibrary, type LibrarySection } from '../../store';

export function UsedBy({
  section,
  id,
  onNavigate,
}: {
  section: LibrarySection;
  id: string;
  onNavigate?: () => void;
}) {
  const library = useLibrary();
  const risuCards = useRisuStore((state) => state.cards);
  const kind = sectionInfo(section).kind as Exclude<
    ReturnType<typeof sectionInfo>['kind'],
    'project'
  >;
  const projects = useMemo(() => projectsUsing(library, kind, id), [library, kind, id]);

  const relatedCards = useMemo(() => {
    if (!risuCards.length) return [];
    const projectIds = new Set(projects.map((project) => project.id));
    if (section === 'characters') {
      const char = library.characters.find((item) => item.id === id);
      const lowerName = char?.name.trim().toLowerCase();
      const srcCard = char?.profile?.sourceCardName?.trim().toLowerCase();
      return risuCards.filter(
        (card) =>
          card.source?.characterId === id ||
          (Boolean(char?.folder) && card.source?.folder === char!.folder) ||
          (Boolean(srcCard) &&
            (card.sourceName.toLowerCase() === srcCard || card.name.toLowerCase() === srcCard)) ||
          (Boolean(lowerName) && card.name.trim().toLowerCase() === lowerName) ||
          (Boolean(card.source?.projectId) && projectIds.has(card.source!.projectId!)),
      );
    }
    return risuCards.filter(
      (card) => Boolean(card.source?.projectId) && projectIds.has(card.source!.projectId!),
    );
  }, [risuCards, projects, section, id, library.characters]);

  const [openMenu, setOpenMenu] = useState<'none' | 'projects' | 'risu'>('none');
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const [lastScope, setLastScope] = useState(`${section}:${id}`);
  if (lastScope !== `${section}:${id}`) {
    setLastScope(`${section}:${id}`);
    setOpenMenu('none');
    setQuery('');
    setActiveIndex(0);
  }

  useEffect(() => {
    if (openMenu === 'none') return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpenMenu('none');
        setQuery('');
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [openMenu]);

  useEffect(() => {
    if (openMenu !== 'none') {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [openMenu]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((project) =>
      `${project.name} ${project.folder ?? ''}`.toLowerCase().includes(q),
    );
  }, [projects, query]);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return relatedCards;
    return relatedCards.filter((card) =>
      `${card.name} ${card.sourceName} ${card.source?.folder ?? ''}`.toLowerCase().includes(q),
    );
  }, [relatedCards, query]);

  const toggleMenu = (target: 'projects' | 'risu') => {
    setQuery('');
    setActiveIndex(0);
    setOpenMenu((current) => (current === target ? 'none' : target));
  };

  const jumpProject = (projectId: string) => {
    setOpenMenu('none');
    setQuery('');
    openProject(projectId);
    onNavigate?.();
  };

  const jumpRisuCard = (cardId: string) => {
    setOpenMenu('none');
    setQuery('');
    void selectRisuCard(cardId, true);
    onNavigate?.();
  };

  if (!projects.length && !relatedCards.length) {
    return <p className="hint">이 항목을 사용 중인 작업이 없습니다.</p>;
  }

  const clampedProjectIdx = filteredProjects.length
    ? Math.min(activeIndex, filteredProjects.length - 1)
    : 0;
  const clampedCardIdx = filteredCards.length ? Math.min(activeIndex, filteredCards.length - 1) : 0;

  return (
    <div ref={rootRef} className="used-by">
      <div className="used-by-slot">
        {projects.length === 0 ? (
          <span className="used-by-muted">사용 중인 작업 없음</span>
        ) : projects.length === 1 ? (
          <button
            type="button"
            className="used-by-trigger"
            title={`${projects[0].name} 열기`}
            onClick={() => jumpProject(projects[0].id)}
          >
            <Icon name="project" size={13} />
            <span className="used-by-label">사용 중인 작업</span>
            <span className="used-by-preview">{projects[0].name}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className={`used-by-trigger ${openMenu === 'projects' ? 'open' : ''}`}
              aria-haspopup="listbox"
              aria-expanded={openMenu === 'projects'}
              title={`사용 중인 작업 ${projects.length}개`}
              onClick={() => toggleMenu('projects')}
            >
              <Icon name="project" size={13} />
              <span className="used-by-label">사용 중인 작업</span>
              <span className="pill">{projects.length}</span>
              <span className="used-by-preview">
                {projects[0].name} 외 {projects.length - 1}
              </span>
              <Icon name="chevron" size={12} className="used-by-caret" />
            </button>

            {openMenu === 'projects' && (
              <div
                className="used-by-popover"
                role="dialog"
                aria-label="사용 중인 작업 목록"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    if (query) {
                      setQuery('');
                      setActiveIndex(0);
                    } else {
                      setOpenMenu('none');
                    }
                  } else if (event.key === 'ArrowDown' && filteredProjects.length) {
                    event.preventDefault();
                    setActiveIndex((idx) => (idx + 1) % filteredProjects.length);
                  } else if (event.key === 'ArrowUp' && filteredProjects.length) {
                    event.preventDefault();
                    setActiveIndex(
                      (idx) => (idx - 1 + filteredProjects.length) % filteredProjects.length,
                    );
                  } else if (event.key === 'Enter' && filteredProjects[clampedProjectIdx]) {
                    event.preventDefault();
                    jumpProject(filteredProjects[clampedProjectIdx].id);
                  }
                }}
              >
                {projects.length >= 5 && (
                  <div className="used-by-search">
                    <input
                      ref={searchRef}
                      type="search"
                      value={query}
                      placeholder="작업 검색…"
                      aria-label="사용 중인 작업 검색"
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setActiveIndex(0);
                      }}
                    />
                  </div>
                )}
                <div className="used-by-list" role="listbox" aria-label="사용 중인 작업">
                  {filteredProjects.length ? (
                    filteredProjects.map((project, idx) => (
                      <button
                        key={project.id}
                        type="button"
                        role="option"
                        aria-selected={idx === clampedProjectIdx}
                        className={`used-by-item ${idx === clampedProjectIdx ? 'active' : ''}`}
                        onMouseMove={() => idx !== clampedProjectIdx && setActiveIndex(idx)}
                        onClick={() => jumpProject(project.id)}
                      >
                        <Icon name="project" size={12} />
                        <span className="used-by-item-name">{project.name}</span>
                        {project.folder && <span className="pill">{project.folder}</span>}
                        {project.mode === 'reference' && <small>인페인트</small>}
                      </button>
                    ))
                  ) : (
                    <p className="hint used-by-empty">일치하는 작업이 없습니다.</p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {relatedCards.length > 0 && (
        <div className="used-by-slot">
          {relatedCards.length === 1 ? (
            <button
              type="button"
              className="used-by-trigger"
              title={`Risu 카드 「${relatedCards[0].name}」 열기`}
              onClick={() => jumpRisuCard(relatedCards[0].id)}
            >
              <Icon name="card" size={13} />
              <span className="used-by-label">Risu 카드</span>
              <span className="used-by-preview">{relatedCards[0].name}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`used-by-trigger ${openMenu === 'risu' ? 'open' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={openMenu === 'risu'}
                title={`연결된 Risu 카드 ${relatedCards.length}개`}
                onClick={() => toggleMenu('risu')}
              >
                <Icon name="card" size={13} />
                <span className="used-by-label">Risu 카드</span>
                <span className="pill">{relatedCards.length}</span>
                <Icon name="chevron" size={12} className="used-by-caret" />
              </button>

              {openMenu === 'risu' && (
                <div
                  className="used-by-popover"
                  role="dialog"
                  aria-label="연결된 Risu 카드 목록"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      if (query) {
                        setQuery('');
                        setActiveIndex(0);
                      } else {
                        setOpenMenu('none');
                      }
                    } else if (event.key === 'ArrowDown' && filteredCards.length) {
                      event.preventDefault();
                      setActiveIndex((idx) => (idx + 1) % filteredCards.length);
                    } else if (event.key === 'ArrowUp' && filteredCards.length) {
                      event.preventDefault();
                      setActiveIndex(
                        (idx) => (idx - 1 + filteredCards.length) % filteredCards.length,
                      );
                    } else if (event.key === 'Enter' && filteredCards[clampedCardIdx]) {
                      event.preventDefault();
                      jumpRisuCard(filteredCards[clampedCardIdx].id);
                    }
                  }}
                >
                  {relatedCards.length >= 5 && (
                    <div className="used-by-search">
                      <input
                        ref={searchRef}
                        type="search"
                        value={query}
                        placeholder="카드 검색…"
                        aria-label="연결된 Risu 카드 검색"
                        onChange={(event) => {
                          setQuery(event.target.value);
                          setActiveIndex(0);
                        }}
                      />
                    </div>
                  )}
                  <div className="used-by-list" role="listbox" aria-label="연결된 Risu 카드">
                    {filteredCards.length ? (
                      filteredCards.map((card, idx) => (
                        <button
                          key={card.id}
                          type="button"
                          role="option"
                          aria-selected={idx === clampedCardIdx}
                          className={`used-by-item ${idx === clampedCardIdx ? 'active' : ''}`}
                          onMouseMove={() => idx !== clampedCardIdx && setActiveIndex(idx)}
                          onClick={() => jumpRisuCard(card.id)}
                        >
                          <Icon name="card" size={12} />
                          <span className="used-by-item-name">{card.name}</span>
                          <small>
                            로어 {card.loreCount} · 에셋 {card.imageAssetCount}
                          </small>
                        </button>
                      ))
                    ) : (
                      <p className="hint used-by-empty">일치하는 카드가 없습니다.</p>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
