import { MarkdownPostProcessorContext, getIcon, Notice } from "obsidian";

// [PRD 4.1.1] 편집 모드(editor_extension.ts)와 동일한 태그 상수 사용
// -> 기존 "|> "(공백 필수)로 인해 |>#, |>제목, 빈 |> 등이 읽기 모드에서 무시되던 문제 해결
const START_TAG = "|>";
const END_TAG = "<|";

const HEADER_REGEX = /^\s*(#{1,6})(?:\s|$)/;
const CODEBLOCK_TOGGLE_REGEX = /^(?:```|~~~)(.*?)>\s*$/;
const FENCE_REGEX = /^(```|~~~)/;

interface ToggleRange {
    id: number; // 시작 줄 번호(0-based)를 결정적 ID로 사용하여 가상 스크롤 재렌더링 시에도 동일성 유지
    startLine: number;
    endLine: number;
    level: number;
    isHeader: boolean;
    headerLevel: number;
}

interface ParsedDocument {
    lines: string[];
    levels: number[];
    rangeByStartLine: Map<number, ToggleRange>;
    endLineLevel: Map<number, number>;
    ancestorBodyIds: number[][];
}

// [PRD 4.1.2] 문서 파싱 결과 경량 캐시
// -> 읽기 모드에서 섹션마다 PostProcessor가 반복 호출되므로 동일 원문 재파싱 비용(O(N*sections)) 제거
let lastParsedText = "";
let lastParsedResult: ParsedDocument | null = null;

// [PRD 4.2.1] 뷰(컨테이너) 단위 접힘 상태 저장소 (WeakMap)
// -> 탭/패널이 닫히면 GC로 자동 회수되며, 옵시디언 가상 스크롤로 지연 생성된 섹션도 즉시 접힘 상태를 복원함
const containerFoldStates = new WeakMap<HTMLElement, Set<number>>();

function getFoldState(root: HTMLElement): Set<number> {
    let set = containerFoldStates.get(root);
    if (!set) {
        set = new Set<number>();
        containerFoldStates.set(root, set);
    }
    return set;
}

// [PRD 4.1.2] 문서 전체의 토글 계층 및 포함 관계 계산 (코드블록 내부 |> 무시)
// -> 각 줄이 어떤 상위 토글들의 본문(body)에 속하는지(ancestorBodyIds) 미리 산출하여 중첩 접기/펼치기 지원
function parseDocumentToggles(text: string): ParsedDocument {
    if (text === lastParsedText && lastParsedResult) {
        return lastParsedResult;
    }

    const lines = text.split(/\r\n|\r|\n/);
    const lineCount = lines.length;
    const levels = new Array<number>(lineCount).fill(0);
    const ancestorBodyIds: number[][] = Array.from({ length: lineCount }, () => []);
    const rangeByStartLine = new Map<number, ToggleRange>();
    const endLineLevel = new Map<number, number>();

    const openStack: number[] = [];
    const validRanges: { start: number; end: number }[] = [];
    let inCodeBlock = false;
    let activeFence = "";

    for (let i = 0; i < lineCount; i++) {
        const lineText = lines[i];
        const trimmed = lineText.trimStart();
        const fenceMatch = trimmed.match(FENCE_REGEX);

        if (fenceMatch) {
            if (!inCodeBlock) {
                inCodeBlock = true;
                activeFence = fenceMatch[1];
            } else if (trimmed.startsWith(activeFence)) {
                inCodeBlock = false;
                activeFence = "";
            }
            continue;
        }

        if (inCodeBlock) continue;

        if (lineText.startsWith(START_TAG)) {
            openStack.push(i);
        } else if (lineText.startsWith(END_TAG)) {
            if (openStack.length > 0) {
                const start = openStack.pop()!;
                validRanges.push({ start, end: i });
            }
        }
    }

    // 시작 줄 기준 오름차순 정렬하여 바깥 토글부터 레벨 및 조상 ID를 순차 기록
    validRanges.sort((a, b) => a.start - b.start);

    const diff = new Int32Array(lineCount + 1);
    for (const r of validRanges) {
        diff[r.start]++;
        diff[r.end + 1]--;
    }

    let currentLevel = 0;
    for (let i = 0; i < lineCount; i++) {
        currentLevel += diff[i];
        levels[i] = currentLevel;
    }

    for (const r of validRanges) {
        const startText = lines[r.start];
        const contentAfter = startText.slice(START_TAG.length);
        const headerMatch = contentAfter.match(HEADER_REGEX);
        const level = Math.min(levels[r.start], 8);

        rangeByStartLine.set(r.start, {
            id: r.start,
            startLine: r.start,
            endLine: r.end,
            level,
            isHeader: !!headerMatch,
            headerLevel: headerMatch ? headerMatch[1].length : 0
        });
        endLineLevel.set(r.end, level);

        // 시작 줄 다음 줄부터 종료 줄까지를 이 토글의 본문(body)으로 등록
        for (let lineIdx = r.start + 1; lineIdx <= r.end; lineIdx++) {
            ancestorBodyIds[lineIdx].push(r.start);
        }
    }

    const result: ParsedDocument = {
        lines,
        levels,
        rangeByStartLine,
        endLineLevel,
        ancestorBodyIds
    };

    lastParsedText = text;
    lastParsedResult = result;
    return result;
}

// [PRD 4.2.1] 읽기 모드/미리보기 컨테이너의 최상위 스코프 루트 탐색
function findScopeRoot(el: HTMLElement): HTMLElement {
    const previewSizer = el.closest(".markdown-preview-sizer");
    if (previewSizer instanceof HTMLElement) return previewSizer;

    const rendered = el.closest(".markdown-rendered");
    if (rendered instanceof HTMLElement) return rendered;

    return el.parentElement ?? el;
}

// [PRD 4.2.1] 접힘 상태 집합(foldedSet)을 컨테이너 내 모든 토글 본문 요소에 동기화
// -> 중첩 토글에서 상위 토글을 접었다 펼쳐도 하위 접힘 상태가 보존되도록 조상 ID 교집합으로 판별
function syncFoldVisibility(root: HTMLElement, foldedSet: Set<number>): void {
    const bodyNodes = root.querySelectorAll<HTMLElement>("[data-toggle-ancestors]");
    bodyNodes.forEach((node) => {
        const raw = node.dataset.toggleAncestors;
        if (!raw) return;

        const ancestors = raw.split(",");
        let shouldHide = false;
        for (const idStr of ancestors) {
            if (foldedSet.has(Number(idStr))) {
                shouldHide = true;
                break;
            }
        }

        if (shouldHide) {
            node.classList.add("toggle-reading-hidden");
        } else {
            node.classList.remove("toggle-reading-hidden");
        }
    });
}

// [PRD 4.2.1] 단일 요소에 현재 접힘 상태 즉시 적용 (가상 스크롤 신규 마운트 시 깜빡임 방지)
// -> PostProcessor 실행 시점에는 el이 아직 DOM(.markdown-preview-sizer)에 부착 전(detached)일 수 있으므로
//    미부착 상태라면 다음 프레임(부착 직후)에 마운트된 루트의 접힘 상태를 재동기화함
function applyInitialFoldState(node: HTMLElement, ancestorIds: number[], foldedSet: Set<number>): void {
    if (ancestorIds.length === 0) return;
    node.dataset.toggleAncestors = ancestorIds.join(",");
    for (const id of ancestorIds) {
        if (foldedSet.has(id)) {
            node.classList.add("toggle-reading-hidden");
            return;
        }
    }

    if (!node.isConnected) {
        window.requestAnimationFrame(() => {
            if (!node.isConnected) return;
            const mountedRoot = findScopeRoot(node);
            const mountedFoldSet = containerFoldStates.get(mountedRoot);
            if (!mountedFoldSet || mountedFoldSet.size === 0) return;
            for (const id of ancestorIds) {
                if (mountedFoldSet.has(id)) {
                    node.classList.add("toggle-reading-hidden");
                    break;
                }
            }
        });
    }
}

// [PRD 4.1.3] 노드 트리 내 첫 번째 텍스트 노드에서 |> (및 헤더의 #) 접두어 제거
// -> **볼드**, [[링크]] 등 인라인 마크다운 자식을 보존하면서 앞쪽 태그 문자열만 정밀하게 제거함
function stripStartTagPrefix(container: HTMLElement, isHeader: boolean): void {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const firstTextNode = walker.nextNode();
    if (!firstTextNode || !firstTextNode.nodeValue) return;

    const val = firstTextNode.nodeValue;
    const tagIdx = val.indexOf(START_TAG);
    if (tagIdx === -1) return;

    let after = val.slice(tagIdx + START_TAG.length);
    if (isHeader) {
        after = after.replace(/^\s*#{1,6}\s*/, "");
    } else {
        // |> 뒤의 선행 공백 1칸만 정리하여 |>제목 과 |> 제목 의 삼각형 간격을 통일
        after = after.replace(/^ /, "");
    }

    firstTextNode.nodeValue = val.slice(0, tagIdx) + after;
}

// [PRD 4.1.3] 노드 내 모든 <|(종료 태그) 문자열 및 직전 불필요한 <br> 정리
// -> 빈 줄 없이 작성된 리스트(- item\n<|)에서 <|가 마지막 <li>에 흡수되어 남는 현상까지 함께 제거
function stripEndTagText(container: HTMLElement): void {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes: Node[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
        textNodes.push(node);
    }

    for (const textNode of textNodes) {
        if (textNode.nodeValue && textNode.nodeValue.includes(END_TAG)) {
            textNode.nodeValue = textNode.nodeValue.replace(/(^|\n)\s*<\|/g, "$1");
            // 텍스트 노드가 완전히 비었고 바로 앞 형제가 <br>이라면 빈 줄 잔여 <br> 제거
            if (textNode.nodeValue.trim() === "") {
                const prev = textNode.previousSibling;
                if (prev && prev.nodeType === Node.ELEMENT_NODE && (prev as HTMLElement).tagName === "BR") {
                    prev.parentNode?.removeChild(prev);
                }
            }
        }
    }
}

// [PRD 4.1.4] 토글 헤더 UI(삼각형/헤딩 스타일/복사 버튼/클릭 접기 핸들러) 구성
function decorateToggleHeader(
    headerEl: HTMLElement,
    targetContentEl: HTMLElement,
    toggleId: number,
    level: number,
    isHeader: boolean,
    headerLevel: number,
    getCopyText: () => string,
    getRoot: () => HTMLElement
): void {
    const safeLevel = Math.min(Math.max(level, 1), 8);
    headerEl.classList.add(
        "toggle-reading-block",
        "toggle-reading-header",
        "toggle-bg",
        `toggle-bg-level-${safeLevel}`,
        "toggle-round-top",
        "u-relative"
    );
    headerEl.dataset.toggleId = String(toggleId);

    stripStartTagPrefix(targetContentEl, isHeader);

    if (isHeader && headerLevel >= 1 && headerLevel <= 6) {
        headerEl.classList.add("toggle-header-line");
        targetContentEl.classList.add(`toggle-header-${headerLevel}`);
    } else {
        headerEl.classList.add("toggle-standard-line");
    }

    // [PRD 4.2.1] 읽기 모드 삼각형 위젯 생성 (헤더 토글도 읽기 모드에서는 <p>로 파싱되므로 클릭 접기용 삼각형 제공)
    const triangle = createSpan({
        cls: isHeader ? "toggle-widget toggle-reading-header-arrow" : "toggle-widget",
        text: "▶"
    });

    const initialRoot = getRoot();
    const initialFoldSet = getFoldState(initialRoot);
    if (initialFoldSet.has(toggleId)) {
        triangle.classList.add("is-folded");
        headerEl.classList.add("toggle-folded", "toggle-round-bot");
    } else if (!headerEl.isConnected) {
        // [PRD 4.2.1] 가상 스크롤로 접혀있던 헤더 섹션이 다시 DOM에 마운트될 때 접힘 시각 상태 복원
        window.requestAnimationFrame(() => {
            if (!headerEl.isConnected) return;
            const mountedFoldSet = containerFoldStates.get(getRoot());
            if (mountedFoldSet && mountedFoldSet.has(toggleId)) {
                triangle.classList.add("is-folded");
                headerEl.classList.add("toggle-folded", "toggle-round-bot");
            }
        });
    }

    triangle.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();

        const root = getRoot();
        const foldedSet = getFoldState(root);

        if (foldedSet.has(toggleId)) {
            foldedSet.delete(toggleId);
            triangle.classList.remove("is-folded");
            headerEl.classList.remove("toggle-folded", "toggle-round-bot");
        } else {
            foldedSet.add(toggleId);
            triangle.classList.add("is-folded");
            headerEl.classList.add("toggle-folded", "toggle-round-bot");
        }

        syncFoldVisibility(root, foldedSet);
    };

    targetContentEl.insertBefore(triangle, targetContentEl.firstChild);

    // [PRD 4.1.4] 복사 버튼 추가 (편집 모드와 동일한 클립보드 복사 및 Notice 피드백)
    const copyBtn = createSpan({ cls: "toggle-copy-btn" });
    const icon = getIcon("copy");
    if (icon) {
        copyBtn.appendChild(icon);
    } else {
        copyBtn.textContent = "Copy";
    }

    copyBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const textToCopy = getCopyText();
        void navigator.clipboard.writeText(textToCopy).then(() => {
            new Notice("Copied to clipboard");
        }).catch((err: unknown) => {
            console.error("Failed to copy: ", err);
            new Notice("Copy failed");
        });
    };

    headerEl.appendChild(copyBtn);
}

// [PRD 4.1.5] 줄바꿈(<br> 또는 \n)으로 합쳐진 다중 줄 <p>를 논리적 줄 단위(Node[][])로 분할
// -> 빈 줄 없이 작성된 '|># 제목\n본문\n<|'에서 제목과 본문이 한 <p>에 뭉쳐 헤더 스타일이 본문까지 번지고 접기가 안 되던 문제 해결
function splitParagraphIntoLines(p: HTMLElement): Node[][] {
    const groups: Node[][] = [[]];
    const childNodes = Array.from(p.childNodes);

    for (const node of childNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR") {
            groups.push([]);
            continue;
        }

        if (node.nodeType === Node.TEXT_NODE && node.nodeValue && node.nodeValue.includes("\n")) {
            const parts = node.nodeValue.split("\n");
            for (let i = 0; i < parts.length; i++) {
                if (i > 0) groups.push([]);
                if (parts[i].length > 0) {
                    groups[groups.length - 1].push(document.createTextNode(parts[i]));
                }
            }
            continue;
        }

        groups[groups.length - 1].push(node);
    }

    return groups;
}

// [PRD 4.2.2] 읽기 모드 / 외부 미리보기용 코드블록 토글(```>, ```python>) UI 변환
function enhanceCodeBlockToggle(pre: HTMLElement, language: string): void {
    if (pre.classList.contains("toggle-reading-codeblock")) return;

    const codeEl = pre.querySelector("code");
    if (!codeEl) return;

    pre.classList.add("toggle-reading-codeblock", "u-relative");

    const headerBar = createDiv({ cls: "toggle-reading-codeblock-header" });
    const triangle = createSpan({
        cls: "toggle-widget toggle-codeblock",
        text: "▶"
    });

    triangle.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();

        const isNowFolded = !pre.classList.contains("is-folded");
        if (isNowFolded) {
            pre.classList.add("is-folded");
            triangle.classList.add("is-folded");
            copyBtn.classList.add("is-folded");
        } else {
            pre.classList.remove("is-folded");
            triangle.classList.remove("is-folded");
            copyBtn.classList.remove("is-folded");
        }
    };

    headerBar.appendChild(triangle);

    const copyBtn = createSpan();
    if (language) {
        copyBtn.className = "toggle-lang-badge";
        copyBtn.textContent = language;
        copyBtn.title = "Click to copy";
    } else {
        copyBtn.className = "toggle-copy-btn always-visible";
        const icon = getIcon("copy");
        if (icon) {
            copyBtn.appendChild(icon);
        } else {
            copyBtn.textContent = "Copy";
        }
    }

    copyBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const codeText = codeEl.textContent ?? "";
        void navigator.clipboard.writeText(codeText).then(() => {
            new Notice("Copied to clipboard");
        }).catch((err: unknown) => {
            console.error("Failed to copy: ", err);
            new Notice("Copy failed");
        });
    };

    headerBar.appendChild(copyBtn);
    pre.insertBefore(headerBar, pre.firstChild);
}

// [PRD 4.1.6] Fallback 프로세서: ctx.getSectionInfo(el)이 null인 외부 플러그인 미리보기(캘린더 노트, 호버, 임베드, 캔버스 등) 대응
// -> MarkdownRenderer.render()는 전체 노트를 단일 el 컨테이너에 렌더링하므로 DOM 자식들을 순회해 토글 계층을 복원함
function processWithoutSectionInfo(el: HTMLElement): void {
    const rawText = el.textContent ?? "";
    const hasToggleTag = rawText.includes(START_TAG) || rawText.includes(END_TAG);
    const codeBlockNodes = el.querySelectorAll<HTMLElement>("pre");

    // 빠른 가드: 토글 태그나 코드블록이 전혀 없으면 즉시 종료 (오버헤드 0)
    if (!hasToggleTag && codeBlockNodes.length === 0) return;

    // 1. 코드블록 토글 처리 (language-> 또는 language-python>)
    codeBlockNodes.forEach((pre) => {
        const codeEl = pre.querySelector("code");
        if (!codeEl) return;
        for (const cls of Array.from(codeEl.classList)) {
            const match = cls.match(/^language-(.*?)>$/);
            if (match) {
                enhanceCodeBlockToggle(pre, match[1].trim());
                break;
            }
        }
    });

    if (!hasToggleTag) return;

    // 2. 다중 줄 <p> 중 |> 또는 <|를 포함한 문단을 줄 단위 블록(div)으로 분할
    const initialChildren = Array.from(el.children) as HTMLElement[];
    for (const child of initialChildren) {
        if (child.tagName !== "P") continue;
        const txt = child.textContent ?? "";
        if (!txt.includes(START_TAG) && !txt.includes(END_TAG)) continue;

        const hasLineBreak = child.querySelector("br") !== null || txt.includes("\n");
        if (!hasLineBreak) continue;

        const lineGroups = splitParagraphIntoLines(child);
        if (lineGroups.length <= 1) continue;

        for (const nodes of lineGroups) {
            const lineDiv = createDiv({ cls: "toggle-reading-line" });
            const p = createEl("p");
            for (const n of nodes) p.appendChild(n);
            lineDiv.appendChild(p);
            el.insertBefore(lineDiv, child);
        }
        child.remove();
    }

    // 3. 분할된 자식들을 순회하며 스택 기반으로 토글 블록 구성
    // -> 카드 미리보기가 노트 중간에서 잘려 <|가 생략된 경우에도 열린 토글이 깔끔히 렌더링되도록 지원
    const blocks = Array.from(el.children) as HTMLElement[];
    interface OpenToggle {
        id: number;
        level: number;
        bodyNodes: HTMLElement[];
    }
    const openStack: OpenToggle[] = [];
    let nextLocalId = 1;

    for (const block of blocks) {
        const text = block.textContent ?? "";
        const isParagraphLike = block.tagName === "P" || block.classList.contains("toggle-reading-line");

        if (isParagraphLike && text.startsWith(START_TAG)) {
            const toggleId = nextLocalId++;
            const ancestorIds = openStack.map((t) => t.id);
            const level = openStack.length + 1;
            const contentAfter = text.slice(START_TAG.length);
            const headerMatch = contentAfter.match(HEADER_REGEX);
            const isHeader = !!headerMatch;
            const headerLevel = headerMatch ? headerMatch[1].length : 0;

            const openEntry: OpenToggle = { id: toggleId, level, bodyNodes: [] };
            for (const ancestor of openStack) {
                ancestor.bodyNodes.push(block);
            }
            openStack.push(openEntry);

            const contentTarget = block.tagName === "P" ? block : (block.querySelector("p") ?? block);
            decorateToggleHeader(
                block,
                contentTarget,
                toggleId,
                level,
                isHeader,
                headerLevel,
                () => openEntry.bodyNodes.map((n) => n.textContent ?? "").join("\n"),
                () => el
            );

            if (ancestorIds.length > 0) {
                block.dataset.toggleAncestors = ancestorIds.join(",");
            }
            continue;
        }

        if (isParagraphLike && text.trim() === END_TAG) {
            if (openStack.length > 0) {
                const ancestorIds = openStack.map((t) => t.id);
                const closed = openStack.pop()!;
                const safeLevel = Math.min(closed.level, 8);
                stripEndTagText(block);
                block.classList.add(
                    "toggle-reading-block",
                    "toggle-reading-end",
                    "toggle-bg",
                    `toggle-bg-level-${safeLevel}`,
                    "toggle-round-bot"
                );
                block.dataset.toggleAncestors = ancestorIds.join(",");
            }
            continue;
        }

        if (openStack.length > 0) {
            const current = openStack[openStack.length - 1];
            const safeLevel = Math.min(current.level, 8);
            const ancestorIds = openStack.map((t) => t.id);

            // [PRD 4.1.6] 외부 미리보기(MarkdownRenderer)에서는 <hr>이 래퍼 div 없이 직접 자식으로 오므로
            // 마진 영역까지 토글 배경으로 매끄럽게 채우기 위해 래퍼 div로 감싸서 스타일 적용
            let targetBlock = block;
            if (block.tagName === "HR") {
                const hrWrap = createDiv({ cls: "toggle-reading-hr-wrap" });
                block.replaceWith(hrWrap);
                hrWrap.appendChild(block);
                targetBlock = hrWrap;
            }

            targetBlock.classList.add(
                "toggle-reading-block",
                "toggle-bg",
                `toggle-bg-level-${safeLevel}`
            );
            targetBlock.dataset.toggleAncestors = ancestorIds.join(",");

            for (const ancestor of openStack) {
                ancestor.bodyNodes.push(targetBlock);
            }

            // [PRD 4.1.6] 빈 줄 없는 리스트(<ul>)나 인용문(<blockquote>) 마지막 줄에 <|가 흡수된 경우 자동 마감 처리
            if (targetBlock.tagName !== "PRE" && text.trimEnd().endsWith(END_TAG)) {
                stripEndTagText(targetBlock);
                targetBlock.classList.add("toggle-round-bot");
                openStack.pop();
            }
        }
    }

    // 미리보기 카드가 중간에 잘려 닫는 태그(<|)가 없는 열린 토글은 마지막 블록 하단을 둥글게 마감
    if (openStack.length > 0 && el.lastElementChild instanceof HTMLElement) {
        if (el.lastElementChild.classList.contains("toggle-reading-block")) {
            el.lastElementChild.classList.add("toggle-round-bot");
        }
    }
}

// [PRD 4.1.1] 읽기 모드 및 마크다운 미리보기 통합 후처리기
// -> sectionInfo가 있으면 원문 줄 기반 정밀 매핑(가상 스크롤 완벽 호환), 없으면 DOM Fallback으로 외부 플러그인 미리보기 대응
export function readingModeProcessor(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
    const sectionInfo = ctx.getSectionInfo(el);

    if (!sectionInfo) {
        processWithoutSectionInfo(el);
        return;
    }

    const parsed = parseDocumentToggles(sectionInfo.text);
    const { lines, levels, rangeByStartLine, endLineLevel, ancestorBodyIds } = parsed;
    const { lineStart, lineEnd } = sectionInfo;

    if (lineStart < 0 || lineStart >= lines.length) return;
    const clampedEnd = Math.min(lineEnd, lines.length - 1);

    // 1. 코드블록 토글 감지 (```>, ```python>, ~~~> 등)
    const firstLineTrimmed = lines[lineStart].trimStart();
    const codeMatch = firstLineTrimmed.match(CODEBLOCK_TOGGLE_REGEX);
    if (codeMatch) {
        const pre = el.querySelector<HTMLElement>("pre");
        if (pre) {
            enhanceCodeBlockToggle(pre, codeMatch[1].trim());
        }
    }

    // 2. 이 섹션이 토글과 전혀 관련 없는지 빠른 검사
    let hasAnyToggleContext = false;
    let hasBoundaryInsideSection = false;
    for (let ln = lineStart; ln <= clampedEnd; ln++) {
        if (levels[ln] > 0) hasAnyToggleContext = true;
        if (rangeByStartLine.has(ln) || endLineLevel.has(ln)) {
            hasBoundaryInsideSection = true;
        }
    }

    if (!hasAnyToggleContext) return;

    const getRoot = () => findScopeRoot(el);
    const root = getRoot();
    const foldedSet = getFoldState(root);

    // 3. 섹션 내부에 |> 또는 <| 경계가 섞여 있는 다중 줄 <p> 처리
    // -> 예: 빈 줄 없이 작성된 '|># 제목\n본문\n<|'
    const singleChild = el.children.length === 1 ? (el.children[0] as HTMLElement) : null;
    if (hasBoundaryInsideSection && singleChild && singleChild.tagName === "P" && lineEnd > lineStart) {
        const lineGroups = splitParagraphIntoLines(singleChild);

        // 분할된 줄 수가 소스 줄 수와 대응되는 경우 각 줄을 독립 블록으로 재구성
        if (lineGroups.length > 1) {
            const container = createDiv({ cls: "toggle-reading-split-group" });

            for (let idx = 0; idx < lineGroups.length; idx++) {
                const sourceLine = Math.min(lineStart + idx, clampedEnd);
                const lineDiv = createDiv({ cls: "toggle-reading-line" });
                const p = createEl("p");
                for (const n of lineGroups[idx]) p.appendChild(n);
                lineDiv.appendChild(p);

                const startRange = rangeByStartLine.get(sourceLine);
                const closedLevel = endLineLevel.get(sourceLine);
                const lineLevel = levels[sourceLine];
                const ancestors = ancestorBodyIds[sourceLine];

                if (startRange) {
                    decorateToggleHeader(
                        lineDiv,
                        p,
                        startRange.id,
                        startRange.level,
                        startRange.isHeader,
                        startRange.headerLevel,
                        () => lines.slice(startRange.startLine + 1, startRange.endLine).join("\n"),
                        getRoot
                    );
                } else if (closedLevel !== undefined) {
                    stripEndTagText(p);
                    lineDiv.classList.add(
                        "toggle-reading-block",
                        "toggle-reading-end",
                        "toggle-bg",
                        `toggle-bg-level-${Math.min(closedLevel, 8)}`,
                        "toggle-round-bot"
                    );
                } else if (lineLevel > 0) {
                    lineDiv.classList.add(
                        "toggle-reading-block",
                        "toggle-bg",
                        `toggle-bg-level-${Math.min(lineLevel, 8)}`
                    );
                }

                applyInitialFoldState(lineDiv, ancestors, foldedSet);
                container.appendChild(lineDiv);
            }

            singleChild.replaceWith(container);
            return;
        }
    }

    // 4. 단일 시작 태그 섹션 (|> 제목 / |># 제목 / |>)
    const startRange = rangeByStartLine.get(lineStart);
    if (startRange && singleChild) {
        decorateToggleHeader(
            el,
            singleChild,
            startRange.id,
            startRange.level,
            startRange.isHeader,
            startRange.headerLevel,
            () => lines.slice(startRange.startLine + 1, startRange.endLine).join("\n"),
            getRoot
        );
        applyInitialFoldState(el, ancestorBodyIds[lineStart], foldedSet);
        return;
    }

    // 5. 단일 종료 태그 섹션 (<|)
    const closedLevel = endLineLevel.get(lineStart);
    if (closedLevel !== undefined && lineStart === clampedEnd) {
        stripEndTagText(el);
        el.classList.add(
            "toggle-reading-block",
            "toggle-reading-end",
            "toggle-bg",
            `toggle-bg-level-${Math.min(closedLevel, 8)}`,
            "toggle-round-bot"
        );
        applyInitialFoldState(el, ancestorBodyIds[lineStart], foldedSet);
        return;
    }

    // 6. 일반 본문 섹션 (<p>, <ul>, <hr>, <pre>, <blockquote> 등)
    // -> el 래퍼 자체에 배경/레벨을 부여해 문단·체크리스트·구분선 사이의 여백 끊김을 원천 제거
    const sectionLevel = levels[lineStart];
    if (sectionLevel > 0) {
        el.classList.add(
            "toggle-reading-block",
            "toggle-bg",
            `toggle-bg-level-${Math.min(sectionLevel, 8)}`
        );

        // 만약 섹션 마지막 줄에 <|가 합쳐져 있는 특수 블록(예: blockquote 등)이라면 하단 라운딩 및 태그 정리
        const endLevel = endLineLevel.get(clampedEnd);
        if (endLevel !== undefined) {
            stripEndTagText(el);
            el.classList.add("toggle-round-bot");
        }

        applyInitialFoldState(el, ancestorBodyIds[lineStart], foldedSet);
    }
}
