import {
    EditorView,
    Decoration,
    DecorationSet,
    WidgetType,
    ViewPlugin,
    ViewUpdate,
    keymap
} from "@codemirror/view";
import {
    RangeSetBuilder,
    Extension,
    EditorState,
    Text,
    Line,
    StateEffect,
    Prec,
    Transaction
} from "@codemirror/state";
import {
    foldService,
    foldEffect,
    unfoldEffect,
    foldedRanges
} from "@codemirror/language";
import { getIcon, Notice } from "obsidian";

// Constants
const START_TAG = "|>"; // [Reverted] 엄격한 공백 요구 제거
const END_TAG = "<|";
// const INDENT_STEP Removed

// [PRD 3.1.1] 시작 위젯 (삼각형)
class ToggleWidget extends WidgetType {
    constructor(
        readonly isFolded: boolean,
        readonly foldStart: number,
        readonly foldEnd: number,
        readonly invisible: boolean = false, // [New] 삼각형 숨김 옵션 (Header Toggle 등)
        readonly isCodeBlock: boolean = false, // [New] 코드 블록 전용 확인
        readonly isFocused: boolean = false // [PRD 3.1.4] 커서가 세모 포커스 존에 위치해 스페이스바 토글 대기 중인지 여부
    ) {
        super();
    }

    eq(other: ToggleWidget): boolean {
        return this.isFolded === other.isFolded &&
            this.foldStart === other.foldStart &&
            this.foldEnd === other.foldEnd &&
            this.invisible === other.invisible &&
            this.isCodeBlock === other.isCodeBlock &&
            this.isFocused === other.isFocused;
    }

    toDOM(view: EditorView): HTMLElement {
        const span = createSpan({ cls: "toggle-widget" });
        if (this.isCodeBlock) {
            span.classList.add("toggle-codeblock");
        }
        if (this.isFocused) {
            span.classList.add("is-focused");
        }

        if (this.invisible) {
            span.classList.add("u-hidden"); // [Refactor] 인라인 스타일 대신 클래스 사용
        } else {
            // [PRD 3.1.1] 글자 교체 대신 고정 심볼 + CSS 회전으로 부드러운 애니메이션 구현
            span.textContent = "▶";
            if (this.isFolded) {
                if (ToggleWidget.animatingFoldStart === this.foldStart) {
                    // [PRD 3.1.1] 첫 줄 전체가 치환된 토글(내용 없는 '|>' 및 모든 코드블록 토글 '```>')을 접을 때,
                    // [line.from, line.to] 위젯 범위와 [line.to, foldEnd] 접힘 범위가 맞닿아([line.from, foldEnd])
                    // CodeMirror가 첫 줄 DOM을 새로 생성(toDOM)하더라도 회전 애니메이션(90deg -> 0deg)이 작동하도록
                    // 펼침 상태(90deg)로 먼저 마운트한 뒤 첫 페인트 직후(30ms)에 is-folded(0deg) 부여.
                    // -> 옵시디언이 foldEffect 직후 1~2프레임에 걸쳐 내부 커서 이동 및 Live Preview 재렌더링을 수행할 때도
                    //    중간에 애니메이션이 끊기지 않도록 30ms 타이머로 초기 페인트를 보장함.
                    window.setTimeout(() => {
                        span.classList.add("is-folded");
                    }, 30);
                } else {
                    span.classList.add("is-folded");
                }
            } else if (ToggleWidget.animatingUnfoldStart === this.foldStart) {
                // [PRD 3.1.1] 첫 줄 전체가 치환된 토글(내용 없는 '|>' 및 모든 코드블록 토글 '```>')을 펼칠 때,
                // CodeMirror가 첫 줄 DOM을 새로 생성(toDOM)하더라도 회전 애니메이션(0deg -> 90deg)이 작동하도록
                // 접힘 상태(is-folded)로 먼저 마운트한 뒤 첫 페인트 직후(30ms)에 클래스를 제거하여 부드러운 회전 유도
                span.classList.add("is-folded");
                window.setTimeout(() => {
                    span.classList.remove("is-folded");
                }, 30);
            }
            this.setupClickHandler(span, view);
        }
        return span;
    }

    // [PRD 3.1.1] 방금 클릭하여 접기/펼치기를 트리거한 토글의 foldStart 위치 기록 (DOM 재생성 시 회전 애니메이션 보장용)
    private static animatingFoldStart = -1;
    private static animatingUnfoldStart = -1;

    // [PRD 3.1.1] 부드러운 CSS 회전 애니메이션을 위해 DOM 재성성 대신 클래스 토글 및 핸들러 갱신
    updateDOM(dom: HTMLElement, view: EditorView): boolean {
        if (this.invisible) {
            dom.classList.add("u-hidden");
        } else {
            dom.classList.remove("u-hidden");
        }

        if (this.isCodeBlock) {
            dom.classList.add("toggle-codeblock");
        } else {
            dom.classList.remove("toggle-codeblock");
        }

        if (this.isFocused) {
            dom.classList.add("is-focused");
        } else {
            dom.classList.remove("is-focused");
        }

        if (this.isFolded) {
            // [PRD 3.1.1] 방금 toDOM에서 90deg -> 0deg 회전 애니메이션을 예약한 직후,
            // 옵시디언의 연쇄 트랜잭션(내부 본문/커서 숨김 및 Live Preview 갱신)으로 updateDOM이 즉시 호출되면
            // 타이머가 실행되기도 전에 is-folded가 즉시 붙어 애니메이션이 씹히는 현상을 방어
            if (ToggleWidget.animatingFoldStart !== this.foldStart) {
                dom.classList.add("is-folded");
            } else {
                window.setTimeout(() => {
                    dom.classList.add("is-folded");
                }, 30);
            }
        } else {
            if (ToggleWidget.animatingUnfoldStart !== this.foldStart) {
                dom.classList.remove("is-folded");
            } else {
                window.setTimeout(() => {
                    dom.classList.remove("is-folded");
                }, 30);
            }
        }

        // [Fix] 새 위젯 인스턴스의 접힘 상태 및 위치 정보로 클릭 핸들러 갱신
        this.setupClickHandler(dom, view);

        return true;
    }

    // [PRD 3.1.4] 마우스 클릭 및 스페이스바 단축키가 공유하는 단일 접기/펼치기 실행기
    // -> 클릭과 스페이스바 양쪽 모두에서 동일한 회전 애니메이션 및 HyperMD 재파싱 보장
    static toggleFold(view: EditorView, foldStart: number, foldEnd: number): void {
        const ranges = foldedRanges(view.state);
        let isCurrentlyFolded = false;
        ranges.between(foldStart, foldEnd, (from, to) => {
            if (from === foldStart && to === foldEnd) {
                isCurrentlyFolded = true;
            }
        });

        if (isCurrentlyFolded) {
            ToggleWidget.animatingUnfoldStart = foldStart;
            view.dispatch({
                effects: unfoldEffect.of({ from: foldStart, to: foldEnd })
            });
            window.setTimeout(() => {
                ToggleWidget.animatingUnfoldStart = -1;
            }, 50);

            // [PRD 3.1.1] 펼침 시 첫 줄 전체 치환 토글(|> 단독, ```> 코드블록)의 회전 애니메이션(0deg -> 90deg)을
            // 도중에 끊어버리지 않도록 CSS 회전 트랜지션(200ms) 완료 직후에 HyperMD 재파싱 더미 수정을 실행
            // [Fix] 더미 수정: 공백 삽입 후 즉시 삭제하여 HyperMD 재파싱 유도 (Syntax Highlighting 깨짐 방지)
            window.setTimeout(() => {
                const pos = foldEnd;
                if (pos <= view.state.doc.length) {
                    view.dispatch({
                        changes: { from: pos, insert: " " },
                        annotations: Transaction.addToHistory.of(false)
                    });

                    window.setTimeout(() => {
                        if (pos + 1 <= view.state.doc.length) {
                            view.dispatch({
                                changes: { from: pos, to: pos + 1, insert: "" },
                                annotations: Transaction.addToHistory.of(false)
                            });
                        }
                    }, 5);
                }
            }, 200);
        } else {
            ToggleWidget.animatingFoldStart = foldStart;
            view.dispatch({
                effects: foldEffect.of({ from: foldStart, to: foldEnd })
            });
            window.setTimeout(() => {
                ToggleWidget.animatingFoldStart = -1;
            }, 50);
        }
    }

    // [PRD 3.1.1] 클릭 순간의 실제 에디터 접힘 상태(foldedRanges)를 실시간 확인하여 정확한 fold/unfold 수행
    private setupClickHandler(span: HTMLElement, view: EditorView): void {
        span.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            ToggleWidget.toggleFold(view, this.foldStart, this.foldEnd);
        };
    }

    ignoreEvent(): boolean { return true; }
}

// [PRD 3.1.3] 복사 위젯 (우상단)
// -> 접힘 상태(isFolded)를 받아 접혔을 때는 크기를 줄이고 한 줄 높이 중앙에 정렬
class CopyWidget extends WidgetType {
    constructor(
        readonly startLineNo: number,
        readonly endLineNo: number,
        readonly alwaysVisible: boolean = false,
        readonly language: string = "", // [New] 언어 라벨 (예: "python")
        readonly isFolded: boolean = false // [PRD 3.1.3] 접힘 상태 (컴팩트 복사 버튼 스타일 적용용)
    ) {
        super();
    }

    eq(other: CopyWidget): boolean {
        return this.startLineNo === other.startLineNo &&
            this.endLineNo === other.endLineNo &&
            this.alwaysVisible === other.alwaysVisible &&
            this.language === other.language &&
            this.isFolded === other.isFolded;
    }

    toDOM(view: EditorView): HTMLElement {
        const span = createSpan();

        // [New] 언어 뱃지 스타일링 분기
        if (this.language) {
            span.className = "toggle-lang-badge"; // 네모난 뱃지 스타일
            if (this.isFolded) {
                span.classList.add("is-folded");
            }
            span.textContent = this.language;
            span.title = "Click to copy"; // 툴팁 추가
        } else {
            span.className = "toggle-copy-btn";
            if (this.alwaysVisible) {
                span.classList.add("always-visible");
            }
            if (this.isFolded) {
                span.classList.add("is-folded");
            }

            // Obsidian 네이티브 아이콘 사용
            const iconInfo = getIcon("copy");
            if (iconInfo) {
                span.appendChild(iconInfo);
            } else {
                span.textContent = "Copy";
            }
        }


        span.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();

            // 로직: 시작 태그와 종료 태그 사이의 내용을 복사
            const doc = view.state.doc;

            // 안전 검사: 비어있거나 즉시 닫힌 경우
            if (this.endLineNo <= this.startLineNo + 1) {
                void navigator.clipboard.writeText("");
                return;
            }

            // 내용은 startLine + 1 부터 시작
            // 내용은 endLine - 1 에서 종료
            const fromPos = doc.line(this.startLineNo + 1).from;
            const toPos = doc.line(this.endLineNo - 1).to;

            // sliceString은 줄바꿈을 보존함
            const text = doc.sliceString(fromPos, toPos);
            void navigator.clipboard.writeText(text).then(() => {
                new Notice("Copied to clipboard");
            }).catch((err) => {
                console.error("Failed to copy: ", err);
                new Notice("Copy failed");
            });
        };
        return span;
    }

    ignoreEvent(): boolean { return true; }
}

// [Updated] 종료 위젯 (가로선 또는 에러 표시)
class EndTagWidget extends WidgetType {
    constructor(readonly pos: number, readonly indentPx: number, readonly isError: boolean = false) {
        super();
    }

    toDOM(view: EditorView): HTMLElement {
        const span = createSpan();

        if (this.isError) {
            span.className = "toggle-end-error";
            span.textContent = "<| (unmatched)";
        } else {
            span.className = "toggle-end-widget";
            // 정상: CSS로 처리되어 보임 (가로선)
        }

        // 클릭 시 커서 위치 설정을 허용
        span.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            view.dispatch({
                selection: { anchor: this.pos }
            });
            view.focus();
        };
        return span;
    }

    ignoreEvent(): boolean { return false; }
}

class HeaderHashWidget extends WidgetType {
    toDOM(view: EditorView): HTMLElement {
        return createSpan({ cls: "toggle-header-hash-widget" });
    }
}

// [Refactor] SpacerWidget 제거됨
// class SpacerWidget extends WidgetType { ... }

// Helper: 스택 카운팅 (Stack Counting)
function findMatchingEndLine(doc: Text, startLineNo: number): number {
    let stack = 1;
    for (let i = startLineNo + 1; i <= doc.lines; i++) {
        const lineText = doc.line(i).text; // [PRD 2.1.1] 공백 없는 엄격한 줄 시작 검사
        if (lineText.startsWith(START_TAG)) {
            stack++;
        } else if (lineText.startsWith(END_TAG)) {
            stack--;
            if (stack === 0) {
                return i;
            }
        }
    }
    return -1;
}

// [PRD 3.1.3] 특정 줄이 토글 블록 내부에 속하는지 검사
// -> 위쪽으로 스캔하여 닫히지 않은 START_TAG가 있는지 탐색 (Eco-Friendly)
function isLineInsideToggle(state: EditorState, lineNo: number): boolean {
    let stack = 0;
    const minLine = Math.max(1, lineNo - 500);
    for (let i = lineNo; i >= minLine; i--) {
        const text = state.doc.line(i).text; // [PRD 2.1.1] 공백 없는 엄격한 줄 시작 검사
        if (text.startsWith(END_TAG)) {
            if (i !== lineNo) stack++;
        } else if (text.startsWith(START_TAG)) {
            if (stack === 0) return true;
            stack--;
        }
    }
    return false;
}

// [PRD 3.1.3] 특정 줄이 코드블록 토글 내부에 속하는지 검사
// -> 위쪽으로 스캔하여 가장 가까운 펜스가 코드블록 토글 시작(```> 등)인지 확인 (Eco-Friendly)
function isLineInsideCodeBlockToggle(state: EditorState, lineNo: number): boolean {
    const minLine = Math.max(1, lineNo - 300);
    for (let i = lineNo; i >= minLine; i--) {
        const text = state.doc.line(i).text.trimStart();
        if (text.startsWith("```") || text.startsWith("~~~")) {
            return /^(?:```|~~~).*>\s*$/.test(text);
        }
    }
    return false;
}

// 1. 접기 서비스 (Fold Service) - 범위 제한 헤더 지원 강화
const notionFoldService = foldService.of((state: EditorState, lineStart: number, lineEnd: number) => {
    const line = state.doc.lineAt(lineStart);
    const text = line.text;

    // Case 1: 토글 접기 (|> ...)
    if (text.startsWith(START_TAG)) {
        const endLineNo = findMatchingEndLine(state.doc, line.number);
        if (endLineNo !== -1) {
            const nextLine = state.doc.line(endLineNo);
            return { from: line.to, to: nextLine.to };
        }
    }

    // Case 2: 제한된 헤더 접기 (|> 내부의 ## ...)
    // 목표: 헤더 접기가 토글의 종료 태그(<|)를 먹어버리지 않도록 방지
    if (text.trimStart().startsWith("#")) {
        // 1. 헤더 레벨 식별
        const match = text.match(/^(#+)\s/);
        if (!match) return null;
        const headerLevel = match[1].length;

        // 2. 접기 끝지점을 찾기 위해 아래로 스캔
        const doc = state.doc;
        let endLineNo = -1;

        // 현재 스코프(토글) 내에서의 짝을 찾기 위해 Stack 추적
        // 단순 스캔:
        // - 같은 레벨 이하의 헤더를 만나면 -> 중단 (기본 헤더 동작)
        // - <| 를 만나면 -> 이 <| 가 현재 헤더 내부에서 열린 토글을 닫는 것이 아니라면, 상위 토글 종료임.

        let toggleStack = 0; // 이 헤더 블록 내부에서 시작된 토글 개수 추적

        for (let i = line.number + 1; i <= doc.lines; i++) {
            const nextLineText = doc.line(i).text;

            // A. 중첩 토글 확인
            if (nextLineText.startsWith(START_TAG)) {
                toggleStack++;
            }
            else if (nextLineText.startsWith(END_TAG)) {
                if (toggleStack > 0) {
                    toggleStack--; // 중첩된 토글 종료, 계속 진행
                } else {
                    // B. 상위 문맥을 종료하는 <| 발견
                    // 하드 스탑. 헤더는 부모 토글을 침범할 수 없음.
                    endLineNo = i - 1; // 종료 태그 바로 윗줄에서 멈춤
                    break;
                }
            }

            // C. 다음 헤더 확인
            // 중첩 토글 내부가 아닐 때만 유효함
            // CodeMirror 표준: 헤더는 동일 레벨 이상의 다음 헤더에서 멈춤
            const nextHeaderMatch = nextLineText.match(/^(#+)\s/);
            if (nextHeaderMatch) {
                const nextLevel = nextHeaderMatch[1].length;
                if (nextLevel <= headerLevel) {
                    endLineNo = i - 1;
                    break;
                }
            }
        }

        // 유효한 끝 지점을 찾았다면 (헤더 자신만이 아닐 경우)
        if (endLineNo > line.number) {
            return { from: line.to, to: doc.line(endLineNo).to };
        }
    }

    // Case 3: 코드 블록 토글 (Toggle Code Block)
    // 요구사항: "```>", "```python>", "```python >" (끝이 >) 지원
    const trimmed = text.trimStart();

    // 정규식: 백틱/틸드 3개 시작, 내용 불문, 끝이 > (공백 허용)
    const backtickMatch = trimmed.match(/^`{3}.*>\s*$/);
    const tildeMatch = trimmed.match(/^~{3}.*>\s*$/);

    if (backtickMatch || tildeMatch) {
        const isBacktick = !!backtickMatch;
        // isTilde 제거됨 (미사용)
        const endToken = isBacktick ? "```" : "~~~";

        let codeBlockEndLine = -1;
        for (let i = line.number + 1; i <= state.doc.lines; i++) {
            const nextLineText = state.doc.line(i).text.trimStart();
            // 닫는 펜스 시작 확인 (주로 ``` 또는 ~~~)
            // 구분자 타입이 일치해야 함
            if (nextLineText.startsWith(endToken)) {
                codeBlockEndLine = i;
                break;
            }
        }

        if (codeBlockEndLine !== -1) {
            const endLine = state.doc.line(codeBlockEndLine);
            return { from: line.to, to: endLine.to };
        }
    }

    return null;
});



// [Simplified] 토글 플러그인 (들여쓰기 로직 제외됨)
const togglePlugin = ViewPlugin.fromClass(
    class {
        decorations: DecorationSet;

        constructor(view: EditorView) {
            this.decorations = this.buildDecorations(view);
        }

        update(update: ViewUpdate) {
            let shouldUpdate = update.docChanged || update.viewportChanged || update.transactions.some(tr => tr.effects.some((e: StateEffect<unknown>) => e.is(foldEffect) || e.is(unfoldEffect)));

            // [PRD 3.1.3] 선택 영역 변경 시 토글 및 복사 버튼 상태 업데이트 (네이티브 코드블록 통일)
            // -> 토글 태그 터치 시 원본 텍스트 전환 및 토글 내부 편집/작성 시 복사 버튼 숨김 제어
            if (!shouldUpdate && update.selectionSet) {
                const hasOverlap = (state: EditorState) => {
                    for (const range of state.selection.ranges) {
                        const line = state.doc.lineAt(range.head);
                        const text = line.text;
                        // START_TAG를 터치하면 원본 텍스트를 보여주기 위해 리렌더링 필요
                        if (text.startsWith(START_TAG)) return true;
                        // 코드 블록 토글 확인 (들여쓰기된 코드블록 토글의 포커스 강조 갱신 포함)
                        const trimmed = text.trimStart();
                        if ((trimmed.startsWith("```") || trimmed.startsWith("~~~")) && /^(?:```|~~~).*>\s*$/.test(trimmed)) return true;
                        // 종료 태그도 JS 교체를 사용하므로 모니터링 필요
                        if (text.startsWith(END_TAG)) return true;
                        // 토글 내부 편집/작성 감지 -> 복사 버튼 실시간 표시/숨김 반응
                        if (isLineInsideToggle(state, line.number)) return true;
                        // [PRD 3.1.3] 코드블록 토글 내부 편집/작성 감지 -> 복사 버튼 실시간 표시/숨김 반응
                        if (isLineInsideCodeBlockToggle(state, line.number)) return true;
                    }
                    return false;
                };

                const prevOverlap = hasOverlap(update.startState);
                const currOverlap = hasOverlap(update.state);

                if (prevOverlap !== currOverlap || currOverlap) {
                    shouldUpdate = true;
                }
            }

            if (shouldUpdate) {
                this.decorations = this.buildDecorations(update.view);
            }
        }

        buildDecorations(view: EditorView): DecorationSet {
            const doc = view.state.doc;
            const lineCount = doc.lines;
            const ranges = foldedRanges(view.state);
            const selection = view.state.selection;

            interface DecoSpec {
                from: number;
                to: number;
                deco: Decoration;
            }
            const decos: DecoSpec[] = [];

            // --- A. 들여쓰기 로직 (Indentation Logic O(N)) ---
            const openStack: number[] = [];
            const validRanges: { start: number, end: number }[] = [];

            for (let i = 1; i <= lineCount; i++) {
                const lineText = doc.line(i).text;
                if (lineText.startsWith(START_TAG)) {
                    openStack.push(i);
                } else if (lineText.startsWith(END_TAG)) {
                    if (openStack.length > 0) {
                        const start = openStack.pop()!;
                        validRanges.push({ start, end: i });
                    }
                }
            }

            const diff = new Int32Array(lineCount + 2);
            for (const range of validRanges) {
                if (range.end >= range.start) {
                    diff[range.start]++;
                    diff[range.end + 1]--;
                }
            }

            // --- B. 데코레이션 생성 (Build Decorations) ---
            let currentLevel = 0;
            // prevLevel 제거됨 (미사용)
            // 고아 태그(Orphan) 감지 스택
            let runningStack = 0;
            let inCodeBlock = false; // [New] 코드 블록 상태 추적

            for (let i = 1; i <= lineCount; i++) {
                currentLevel += diff[i];
                const line = doc.line(i);
                const text = line.text;
                const trimmedText = text.trimStart(); // [Updated] 견고한 검사

                // 1. 배경 강조 (Notion Callout 스타일)
                if (currentLevel > 0) {
                    const safeLevel = Math.min(currentLevel, 8); // [Updated] 최대 8레벨 제한
                    let classNames = `toggle-bg toggle-bg-level-${safeLevel}`;

                    // [PRD 2.1.1] 줄 첫 시작에 공백 없이 |> 가 올 때만 토글 상단 라운딩
                    if (text.startsWith(START_TAG)) {
                        classNames += " toggle-round-top";

                        // [PRD 2.4.1] 접힘 상태 시 첫 줄 4면 라운딩 (캡슐 형태)
                        // -> 접혔을 때는 첫 줄만 남으므로 toggle-round-bot을 함께 적용해 아래쪽 모서리도 둥글게 처리
                        const endLineNo = findMatchingEndLine(doc, i);
                        if (endLineNo !== -1) {
                            const foldStart = line.to;
                            const foldEnd = doc.line(endLineNo).to;
                            let isFolded = false;
                            ranges.between(foldStart, foldEnd, (from, to) => {
                                if (from === foldStart && to === foldEnd) isFolded = true;
                            });
                            if (isFolded) {
                                classNames += " toggle-round-bot toggle-folded";
                            }
                        }

                        // [PRD 2.5.1] 헤더 지원 (예: |> # 제목 또는 |># 제목)
                        // -> 헤더 토글은 toggle-header-line, 일반 토글은 toggle-standard-line 부여
                        try {
                            const contentAfter = text.slice(START_TAG.length);
                            // 정규식: 선택적 공백으로 시작, 1-6개 샵, 그 다음 공백 또는 줄 끝
                            const headerMatch = contentAfter.match(/^\s*(#{1,6})(?:\s|$)/);

                            if (headerMatch) {
                                const level = headerMatch[1].length;
                                // 옵시디언 네이티브 헤더 클래스 + 헤더 토글 식별 클래스
                                classNames += ` toggle-header-line cm-header cm-header-${level} HyperMD-header HyperMD-header-${level}`;

                                // [Refined] 선택되지 않았을 때만 샵(#) 숨기기 (줄 단위 검사)
                                // "커서가 다른 곳에 있을 때만 숨김" -> IME 입력 시 안전함
                                let isLineSelected = false;
                                for (const r of selection.ranges) {
                                    // 전체 줄 범위와의 겹침 확인
                                    if (r.to >= line.from && r.from <= line.to) {
                                        isLineSelected = true;
                                        break;
                                    }
                                }

                                if (!isLineSelected) {
                                    // 교체를 위한 정확한 범위 계산 (줄 시작 공백 없음)
                                    const hashStart = line.from + START_TAG.length + headerMatch.index!;
                                    const hashEnd = hashStart + headerMatch[0].length;

                                    // 경계 안전 검사
                                    if (hashEnd <= line.to) {
                                        decos.push({
                                            from: hashStart,
                                            to: hashEnd,
                                            deco: Decoration.replace({
                                                widget: new HeaderHashWidget(),
                                                inclusive: true
                                            })
                                        });
                                    }
                                }
                            } else {
                                // [PRD 3.1.3] 일반 토글 식별 클래스 (자체 삼각형 사용 -> > 및 ... 숨김 대상)
                                classNames += " toggle-standard-line";
                            }
                        } catch {
                            // 에디터 안정성을 위해 조용히 실패
                            classNames += " toggle-standard-line";
                        }
                    }

                    // [PRD 2.1.3] 줄 첫 시작에 공백 없이 <| 가 올 때만 토글 하단 라운딩
                    if (text.startsWith(END_TAG)) {
                        classNames += " toggle-round-bot";
                    }

                    decos.push({
                        from: line.from,
                        to: line.from,
                        deco: Decoration.line({
                            class: classNames
                        })
                    });
                }

                // 다음 반복을 위해 prevLevel 업데이트 (제거됨)

                // [Modified] 코드 블록 추적 (가드 전용)
                // 코드 블록 내부의 |> 무시를 위해 상태만 추적.
                // 시각화/접기는 옵시디언 네이티브 기능에 맡김.
                // [Modified] 코드 블록 추적 및 토글 위젯
                if (trimmedText.startsWith("```") || trimmedText.startsWith("~~~")) {
                    // [Updated] 정규식: 언어 이름 캡처 그룹 추가 (.*?)
                    const match = trimmedText.match(/^(?:```|~~~)(.*?)>\s*$/);
                    const isCodeBlockToggle = !!match;

                    if (!inCodeBlock && isCodeBlockToggle && match) {
                        // 언어 추출 및 정제
                        const language = match[1].trim();

                        // Key: 접기를 활성화하려면 닫는 펜스를 찾아야 함
                        // foldService와 유사한 로직 재사용
                        const endToken = trimmedText.startsWith("```") ? "```" : "~~~";
                        let codeBlockEndLine = -1;

                        // 닫는 펜스를 찾기 위해 전방 탐색
                        for (let k = i + 1; k <= lineCount; k++) {
                            const nextLineText = doc.line(k).text.trimStart();
                            if (nextLineText.startsWith(endToken)) {
                                codeBlockEndLine = k;
                                break;
                            }
                        }

                        let isFolded = false;
                        if (codeBlockEndLine !== -1) {
                            const foldStart = line.to;
                            const foldEnd = doc.line(codeBlockEndLine).to;
                            ranges.between(foldStart, foldEnd, (from, to) => {
                                if (from === foldStart && to === foldEnd) isFolded = true;
                            });
                        }

                        // [PRD 3.1.3] 코드블록 토글 라인 식별 클래스
                        // [PRD 2.4.1] 접힘 상태일 때 아래쪽 모서리도 둥글게(toggle-round-bot) 처리
                        let codeBlockClass = "toggle-codeblock-line";
                        if (isFolded) {
                            codeBlockClass += " toggle-round-bot toggle-folded";
                        }

                        decos.push({
                            from: line.from,
                            to: line.from,
                            deco: Decoration.line({
                                class: codeBlockClass
                            })
                        });

                        // [New Feature] 코드 블록 토글용 삼각형 렌더링
                        const indentLen = text.length - trimmedText.length;
                        const rangeFrom = line.from + indentLen;
                        const rangeTo = rangeFrom + trimmedText.length; // 태그 범위

                        if (codeBlockEndLine !== -1) {
                            const foldStart = line.to;
                            const foldEnd = doc.line(codeBlockEndLine).to;

                            // [PRD 3.1.3] 코드 블록 토글용 복사 버튼: 네이티브 코드블록 및 일반 토글과 동일한 동작
                            // -> 평소(접힘/펼침)에는 보이고, 코드블록 토글 내부(시작줄~닫는줄)를 편집(작성)할 때는 숨김
                            const codeBlockFrom = line.from;
                            const codeBlockTo = doc.line(codeBlockEndLine).to;

                            let isEditingCodeBlock = false;
                            for (const r of selection.ranges) {
                                if (r.to >= codeBlockFrom && r.from <= codeBlockTo) {
                                    isEditingCodeBlock = true;
                                    break;
                                }
                            }

                            // 접혀있을 때는 항상 표시(접힌 상태에서도 복사 가능),
                            // 펼쳐져 있을 때는 내부를 편집(작성) 중이 아닐 때만 표시
                            const shouldShowCodeBlockCopy = isFolded || !isEditingCodeBlock;

                            if (shouldShowCodeBlockCopy) {
                                decos.push({
                                    from: line.to,
                                    to: line.to,
                                    deco: Decoration.widget({
                                        widget: new CopyWidget(i, codeBlockEndLine, true, language, isFolded),
                                        side: 1
                                    })
                                });
                            }

                            // [PRD 2.5.2] 코드블록 토글 Reveal 체크:
                            // -> 커서가 첫 번째 백틱과 '>' 사이(내부)에 포커스되거나, 드래그 선택 영역이 태그 내부와 겹칠 때만 원본 텍스트 노출
                            // -> 세모 바로 왼쪽(rangeFrom)이나 바로 오른쪽(rangeTo) 클릭/포커스 시에는 세모 모양 유지
                            let isSelected = false;
                            let isFocused = false;
                            for (const r of selection.ranges) {
                                if (r.empty) {
                                    // 커서(캐럿)인 경우: 첫 번째 백틱(`)과 마지막(>)의 사이 내부를 포커스할 때만 모양 변환
                                    if (r.head > rangeFrom && r.head < rangeTo) {
                                        isSelected = true;
                                        break;
                                    }
                                    // [PRD 3.1.4] 코드블록 토글은 오른쪽에 제목 입력이 없으므로 세모 양쪽 경계(rangeFrom / rangeTo)에서 포커스 강조
                                    if (r.head === rangeFrom || r.head === rangeTo) {
                                        isFocused = true;
                                    }
                                } else {
                                    // 드래그 선택인 경우: 태그 내부 영역과 겹칠 때 노출
                                    if (r.from < rangeTo && r.to > rangeFrom) {
                                        isSelected = true;
                                        break;
                                    }
                                }
                            }

                            if (!isSelected) {
                                decos.push({
                                    from: rangeFrom,
                                    to: rangeTo,
                                    deco: Decoration.replace({
                                        widget: new ToggleWidget(isFolded, foldStart, foldEnd, false, true, isFocused), // isCodeBlock = true
                                        inclusive: true // [PRD 3.1.1] 옵시디언 Live Preview 기본 펜스/복사버튼 치환보다 넓은 경계(startSide=-2, endSide=2)를 유지해 삼각형 소실 및 복사버튼 중첩 방지
                                    })
                                });
                            }
                        }
                    }

                    inCodeBlock = !inCodeBlock;
                    continue;
                }

                // 코드 블록 내부라면 처리 건너뛰기 (|>가 토글로 작동하는 것 방지)
                if (inCodeBlock) continue;

                // 2. 시작 위젯 ("|>" -> 삼각형, 줄 맨 처음에 공백 없이 시작해야 함)
                if (text.startsWith(START_TAG)) {
                    runningStack++; // 스택 푸시

                    const rangeFrom = line.from;
                    const rangeTo = rangeFrom + START_TAG.length;

                    // [PRD 2.2.1] 세모 위젯 Reveal 체크:
                    // -> 커서가 정확히 '|'와 '>' 사이(중간)에 있거나, 드래그 선택 영역이 태그 내부와 겹칠 때만 원본 |> 노출
                    // -> 세모 바로 왼쪽(line.from)이나 바로 오른쪽(line.from + 2) 클릭 시에는 세모 모양 유지
                    let isSelected = false;
                    let isFocused = false;
                    for (const r of selection.ranges) {
                        if (r.empty) {
                            // 커서(캐럿)인 경우: 정확히 '|'와 '>' 사이(rangeFrom + 1)에 있을 때만 모양 변환
                            if (r.head === rangeFrom + 1) {
                                isSelected = true;
                                break;
                            }
                            // [PRD 3.1.4] 세모 바로 왼쪽(rangeFrom, 줄 맨 앞)에 커서가 있을 때만 포커스 강조 (오른쪽은 제목 입력 충돌 방지를 위해 제외)
                            if (r.head === rangeFrom) {
                                isFocused = true;
                            }
                        } else {
                            // 드래그 선택인 경우: 태그 내부 영역과 겹칠 때 노출
                            if (r.from < rangeTo && r.to > rangeFrom) {
                                isSelected = true;
                                break;
                            }
                        }
                    }

                    // [New Feature] 헤더 지원: 헤더인 경우 삼각형 숨기기
                    // |> 뒤 내용을 파싱하여 헤더 확인
                    const contentAfter = text.slice(START_TAG.length);
                    const isHeader = /^\s*(#{1,6})(?:\s|$)/.test(contentAfter);

                    // 선택되지 않았을 때만 교체
                    if (!isSelected) {
                        const endLineNo = findMatchingEndLine(doc, i);
                        if (endLineNo !== -1) {
                            const foldStart = line.to;
                            const foldEnd = doc.line(endLineNo).to;

                            let isFolded = false;
                            ranges.between(foldStart, foldEnd, (from, to) => {
                                if (from === foldStart && to === foldEnd) isFolded = true;
                            });

                            decos.push({
                                from: rangeFrom,
                                to: rangeTo,
                                deco: Decoration.replace({
                                    widget: new ToggleWidget(isFolded, foldStart, foldEnd, isHeader, false, isFocused && !isHeader), // isHeader를 invisible 플래그로 전달, isCodeBlock = false
                                    inclusive: true
                                })
                            });
                        }
                    }
                }

                // 3. 종료 위젯 ("<|" -> 스마트 표시, 줄 맨 처음에 공백 없이 시작해야 함)
                if (text.startsWith(END_TAG)) {
                    const rangeFrom = line.from;
                    const rangeTo = rangeFrom + END_TAG.length;

                    // 고아 확인
                    const isOrphan = (runningStack === 0);
                    if (!isOrphan) {
                        runningStack--;
                    }

                    // 클릭/선택 시 보이기
                    let isSelected = false;
                    for (const r of selection.ranges) {
                        if (r.to >= rangeFrom && r.from <= rangeTo) {
                            isSelected = true;
                            break;
                        }
                    }

                    if (!isSelected && !isOrphan) {
                        decos.push({
                            from: rangeFrom,
                            to: rangeTo,
                            deco: Decoration.replace({
                                widget: new EndTagWidget(rangeFrom, 0),
                                inclusive: true
                            })
                        });
                    }
                }

                // [PRD 3.1.3] 복사 위젯: 네이티브 코드블록과 동일한 동작
                // -> 평소(접힘/펼침)에는 보이고, 토글 블록 내부를 편집(작성)할 때는 숨김
                if (text.startsWith(START_TAG)) {
                    const endLineNo = findMatchingEndLine(doc, i);

                    if (endLineNo !== -1) {
                        const foldStart = line.to;
                        const foldEnd = doc.line(endLineNo).to;

                        let isFolded = false;
                        ranges.between(foldStart, foldEnd, (from, to) => {
                            if (from === foldStart && to === foldEnd) isFolded = true;
                        });

                        // [PRD 3.1.3] 일반/제목 토글 복사 위젯:
                        // -> 편집 여부와 무관하게 항상 생성하여, 편집 중이라도 마우스를 1~2번째 줄에 올리면 복사 버튼이 뜨도록 CSS(:hover)에 위임
                        decos.push({
                            from: line.to, // 줄 끝에 추가
                            to: line.to,
                            deco: Decoration.widget({
                                widget: new CopyWidget(i, endLineNo, true, "", isFolded),
                                side: 1
                            })
                        });
                    }
                }

            }

            // [PRD 3.1.3] 데코레이션 정렬 (Line Decoration 우선 정렬로 RangeSetBuilder 오류 방지)
            decos.sort((a, b) => {
                if (a.from !== b.from) return a.from - b.from;
                const aSpec = a.deco.spec as { class?: string } | undefined;
                const bSpec = b.deco.spec as { class?: string } | undefined;
                const aIsLine = a.from === a.to && !!aSpec?.class;
                const bIsLine = b.from === b.to && !!bSpec?.class;
                if (aIsLine && !bIsLine) return -1;
                if (!aIsLine && bIsLine) return 1;
                return 0;
            });

            const builder = new RangeSetBuilder<Decoration>();
            for (const d of decos) {
                builder.add(d.from, d.to, d.deco);
            }

            return builder.finish();
        }
    },
    {
        decorations: v => v.decorations
    }
);

// [PRD 2.1.2] Instant Auto-Close Keymap (Trigger on '>')
// -> "Instant Reaction": 완성되는 순간 즉시 발동
const instantToggleKeymap = Prec.highest(keymap.of([{
    key: ">",
    run: (view: EditorView) => {
        const state = view.state;
        const ranges = state.selection.ranges;
        if (ranges.length !== 1) return false;

        const range = ranges[0];
        if (!range.empty) return false;

        const pos = range.head;
        const line = state.doc.lineAt(pos);
        const lineText = line.text;

        // Check 1: Is the character before cursor '|'?
        const prevChar = state.doc.sliceString(pos - 1, pos);
        if (prevChar !== "|") return false;

        // [PRD 2.1.1] 행의 첫 시작 부분에 공백/문자 없이 오직 '|'만 있어야 함 (띄어쓰기 후 |> 발동 방지)
        const textBefore = lineText.slice(0, pos - line.from); // 줄 시작부터 커서까지의 텍스트
        if (textBefore !== "|") return false;

        // Action: Insert ">" manually + expansion
        // Result:
        // |>
        // (cursor)
        // <|
        const insertText = ">\n\n<|";

        // Transaction
        view.dispatch({
            changes: { from: pos, insert: insertText },
            selection: { anchor: pos + 1 }, // Position after ">" (Inside the title)
            scrollIntoView: true
        });

        return true;
    }
}]));

// [PRD 3.1.4] 특정 줄 이전까지의 펜스 토글 상태로 상위 코드블록 내부 여부를 판별
function isInsideOuterCodeBlock(doc: Text, lineNo: number): boolean {
    let insideCode = false;
    for (let k = 1; k < lineNo; k++) {
        const prevTrimmed = doc.line(k).text.trimStart();
        if (prevTrimmed.startsWith("```") || prevTrimmed.startsWith("~~~")) {
            insideCode = !insideCode;
        }
    }
    return insideCode;
}

// [PRD 3.1.4] 특정 줄이 키보드 포커스 대상 토글(일반 토글/코드블록 토글)인지 판별하고 세모 왼쪽 위치(rangeFrom) 반환
// -> 헤더 토글(|>#)이나 상위 코드블록 내부에 예시로 적힌 리터럴 |> / ```> 는 제외
function getToggleFocusPos(doc: Text, line: Line): number {
    const text = line.text;
    const trimmed = text.trimStart();

    // Case 1: 코드블록 토글 (```> / ```python> / ~~~>)
    if ((trimmed.startsWith("```") || trimmed.startsWith("~~~")) && /^(?:```|~~~).*>\s*$/.test(trimmed)) {
        if (isInsideOuterCodeBlock(doc, line.number)) return -1;

        const endToken = trimmed.startsWith("```") ? "```" : "~~~";
        for (let k = line.number + 1; k <= doc.lines; k++) {
            if (doc.line(k).text.trimStart().startsWith(endToken)) {
                return line.from + (text.length - trimmed.length);
            }
        }
        return -1;
    }

    // Case 2: 일반 토글 (|>, 헤더 제외)
    if (text.startsWith(START_TAG)) {
        const contentAfter = text.slice(START_TAG.length);
        if (/^\s*(#{1,6})(?:\s|$)/.test(contentAfter)) return -1;

        if (isInsideOuterCodeBlock(doc, line.number)) return -1;

        if (findMatchingEndLine(doc, line.number) !== -1) {
            return line.from;
        }
    }

    return -1;
}

// [PRD 3.1.4] 토글 키보드 인터랙션 키맵 (스페이스바 접기/펼치기 + 접힌 토글 방향키 건너뜀 보정)
// -> Space: 일반 토글은 세모 바로 왼쪽(line.from), 코드블록 토글은 세모 양쪽 경계(rangeFrom/rangeTo)에서만 가로챔
// -> ArrowDown/ArrowUp: Chromium caretRangeFromPoint가 편집 불가 세모 위젯+숨김 foldPlaceholder 줄을 건너뛰는
//    현상을 감지해 해당 토글의 세모 왼쪽(rangeFrom)에 정확히 안착시킴 (일반 줄 이동에는 일절 개입하지 않음)
const spaceToggleKeymap = Prec.highest(keymap.of([
    {
        key: "Space",
        run: (view: EditorView) => {
            if (view.composing) return false;

            const state = view.state;
            const ranges = state.selection.ranges;
            if (ranges.length !== 1) return false;

            const range = ranges[0];
            if (!range.empty) return false;

            const pos = range.head;
            const doc = state.doc;
            const line = doc.lineAt(pos);
            const text = line.text;
            const trimmed = text.trimStart();

            // Case 1: 코드블록 토글 (```> / ```python> / ~~~>) — 세모 왼쪽 또는 오른쪽
            if ((trimmed.startsWith("```") || trimmed.startsWith("~~~")) && /^(?:```|~~~).*>\s*$/.test(trimmed)) {
                const rangeFrom = getToggleFocusPos(doc, line);
                if (rangeFrom === -1) return false;
                const rangeTo = rangeFrom + trimmed.length;

                if (pos === rangeFrom || pos === rangeTo) {
                    const endToken = trimmed.startsWith("```") ? "```" : "~~~";
                    for (let k = line.number + 1; k <= doc.lines; k++) {
                        if (doc.line(k).text.trimStart().startsWith(endToken)) {
                            ToggleWidget.toggleFold(view, line.to, doc.line(k).to);
                            return true;
                        }
                    }
                }
                return false;
            }

            // Case 2: 일반 토글 (|>) — 세모 바로 왼쪽(line.from)에서만 발동
            if (pos === line.from && getToggleFocusPos(doc, line) === line.from) {
                const endLineNo = findMatchingEndLine(doc, line.number);
                if (endLineNo !== -1) {
                    ToggleWidget.toggleFold(view, line.to, doc.line(endLineNo).to);
                    return true;
                }
            }

            return false;
        }
    },
    {
        key: "ArrowDown",
        run: (view: EditorView) => {
            if (view.composing) return false;

            const state = view.state;
            const ranges = state.selection.ranges;
            if (ranges.length !== 1) return false;

            const range = ranges[0];
            if (!range.empty) return false;

            const doc = state.doc;
            const curBlock = view.lineBlockAt(range.head);
            if (curBlock.to >= doc.length) return false;

            const defaultTarget = view.moveVertically(range, true);
            // 소프트 랩(줄바꿈) 내부 이동이라면 기본 동작에 위임
            if (defaultTarget.head <= curBlock.to) return false;

            const nextBlock = view.lineBlockAt(curBlock.to + 1);
            const nextLine = doc.lineAt(nextBlock.from);
            const focusPos = getToggleFocusPos(doc, nextLine);

            // 기본 이동이 다음 토글 줄을 건너뛰거나 숨겨진 fold 영역 뒤쪽으로 튄 경우에만 세모 왼쪽으로 안착
            if (focusPos !== -1 && defaultTarget.head > nextLine.to) {
                view.dispatch({
                    selection: { anchor: focusPos },
                    scrollIntoView: true,
                    userEvent: "select"
                });
                return true;
            }

            return false;
        }
    },
    {
        key: "ArrowUp",
        run: (view: EditorView) => {
            if (view.composing) return false;

            const state = view.state;
            const ranges = state.selection.ranges;
            if (ranges.length !== 1) return false;

            const range = ranges[0];
            if (!range.empty) return false;

            const doc = state.doc;
            const curBlock = view.lineBlockAt(range.head);
            if (curBlock.from <= 0) return false;

            const defaultTarget = view.moveVertically(range, false);
            // 소프트 랩(줄바꿈) 내부 이동이라면 기본 동작에 위임
            if (defaultTarget.head >= curBlock.from) return false;

            const prevBlock = view.lineBlockAt(curBlock.from - 1);
            const prevLine = doc.lineAt(prevBlock.from);
            const focusPos = getToggleFocusPos(doc, prevLine);

            // 기본 이동이 이전 토글 줄을 건너뛰거나 숨겨진 fold 영역 뒤쪽으로 튄 경우에만 세모 왼쪽으로 안착
            if (focusPos !== -1 && (defaultTarget.head < prevLine.from || defaultTarget.head > prevLine.to)) {
                view.dispatch({
                    selection: { anchor: focusPos },
                    scrollIntoView: true,
                    userEvent: "select"
                });
                return true;
            }

            return false;
        }
    }
]));

export const toggleExtension: Extension = [
    notionFoldService,
    togglePlugin,
    instantToggleKeymap,
    spaceToggleKeymap
];
