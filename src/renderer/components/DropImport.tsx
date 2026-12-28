import { useEffect, useRef, useState } from 'react';
import { isRisuCardPng, parseRisuCardBytes } from '../../core/importers/RisuCard';
import { embeddedVibeFile, readImageMetadata } from '../../core/metadata/NaiMetadata';
import { readImageText } from '../../core/metadata/WebpMetadata';
import { VIBE_FILE_PATTERN } from '../../core/vibes/VibeFile';
import { importVibeFile } from '../aidImport';
import { appCapabilities, fileApi } from '../desktop';
import { importJsonText, importPackage } from '../importers';
import { blobToDataUrl, decodePixels } from '../lib/image';
import { openRisuCardFromFile } from '../risuStore';
import { run } from '../store';
import { isTypingTarget } from '../useShortcut';
import { openDialog } from './dialogStack';
import { ImageImportDialog } from './imageImport/ImageImportDialog';
import { PlainImageDialog } from './imageImport/PlainImageDialog';

async function importDroppedFile(file: File): Promise<void> {
  const name = file.name;
  if (VIBE_FILE_PATTERN.test(name)) {
    await importVibeFile(await file.text(), name);
    return;
  }
  if (/\.charx$/i.test(name)) {
    if (!appCapabilities().risuAvailable) {
      throw new Error('Risu 카드 편집을 사용할 수 없습니다.');
    }
    await openRisuCardFromFile(file);
    return;
  }
  if (/\.tar$/i.test(name)) {
    await importPackage(fileApi().pathForFile(file), name);
    return;
  }
  if (/\.json$/i.test(name) || file.type === 'application/json') {
    await importJsonText(await file.text(), name);
    return;
  }
  if (!file.type.startsWith('image/')) throw new Error(`지원하지 않는 파일입니다: ${name}`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // NovelAI 웹이 바이브 묶음을 넣어 내려받은 그림(`.naiv4vibebundle.png`)은 생성 정보 없이 바이브만 있다.
  const vibeFile = (() => {
    try {
      return embeddedVibeFile(readImageText(bytes));
    } catch {
      return undefined;
    }
  })();
  const dataUrl = await blobToDataUrl(file);
  const data = await readImageMetadata(bytes, () => decodePixels(file)).catch(() => null);
  if (vibeFile && !data) {
    await importVibeFile(vibeFile, name);
    return;
  }
  const image = { name, dataUrl };
  const risuCard =
    !data && appCapabilities().risuAvailable && isRisuCardPng(bytes)
      ? (() => {
          try {
            return parseRisuCardBytes(name, bytes);
          } catch {
            return undefined;
          }
        })()
      : undefined;
  if (data)
    void openDialog((close) => <ImageImportDialog data={data} image={image} close={close} />);
  else
    void openDialog((close) => (
      <PlainImageDialog
        image={image}
        risuCard={risuCard}
        rawBytes={risuCard ? bytes : undefined}
        close={close}
      />
    ));
}

/** 카드 정렬용 드래그는 무시한다. 입력 칸 밖의 Ctrl+V 이미지도 받는다. */
export function DropZone() {
  const [active, setActive] = useState(false);
  const depth = useRef(0);
  useEffect(() => {
    const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'));
    const inDedicatedOverlay = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('.ai-agent-drawer'));
    const reset = () => {
      depth.current = 0;
      setActive(false);
    };
    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth.current += 1;
      setActive(!inDedicatedOverlay(event.target));
    };
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      if (event.relatedTarget === null) {
        reset();
        return;
      }
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setActive(false);
    };
    const onOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setActive(!inDedicatedOverlay(event.target));
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      reset();
      const files = [...(event.dataTransfer?.files ?? [])];
      void (async () => {
        for (const file of files)
          await run(`${file.name} 가져오는 중`, () => importDroppedFile(file));
      })();
    };
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (document.querySelector('.modal-backdrop')) return;
      const files = [...(event.clipboardData?.files ?? [])].filter((file) =>
        file.type.startsWith('image/'),
      );
      if (!files.length) return;
      event.preventDefault();
      void (async () => {
        for (const file of files)
          await run('붙여 넣은 이미지를 읽는 중', () => importDroppedFile(file));
      })();
    };
    // 내부 드롭 영역(Risu 카드·AI 서랍 등)이 stopPropagation()을 불러도 오버레이는 반드시 닫는다.
    window.addEventListener('drop', reset, true);
    window.addEventListener('dragend', reset);
    window.addEventListener('blur', reset);
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('drop', reset, true);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('blur', reset);
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

  // OS 파일 드래그 중에는 일반 pointer 이벤트가 오지 않으므로, 드래그가 끝난 뒤 잔류가 남는 즉시 정리한다.
  useEffect(() => {
    if (!active) return;
    const clear = () => {
      depth.current = 0;
      setActive(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
    };
    window.addEventListener('pointermove', clear);
    window.addEventListener('pointerdown', clear);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', clear);
      window.removeEventListener('pointerdown', clear);
      window.removeEventListener('keydown', onKey);
    };
  }, [active]);

  if (!active) return null;
  return (
    <div className="drop-overlay">
      <div>
        <b>여기에 놓기</b>
        <p>
          NovelAI 이미지 → 설정 불러오기 · 일반 이미지 → 인페인트·캐릭터 레퍼런스·바이브 · Risu
          카드(.charx/.png) → Risu 카드 편집기 · 바이브 파일(.naiv4vibe) → 바이브 · JSON →
          백업/SDStudio 가져오기
        </p>
      </div>
    </div>
  );
}
