import { renameTab } from '../../lib/renameFile';
import { dropLightText } from '../../lib/printShell';
import { showPrint } from '../../lib/printPreview';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, useEditorState, EditorContent, Editor } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextStyle from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import TextAlign from '@tiptap/extension-text-align';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import {
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline as UIcon,
  Strikethrough,
  Baseline,
  Highlighter,
  Link2,
  ImagePlus,
  Table2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  List,
  ListOrdered,
  ListChecks,
  IndentDecrease,
  IndentIncrease,
  RemoveFormatting,
  Search,
  SpellCheck,
  Sun,
  Moon,
  Save,
  FileDown,
  Printer,
  Minus,
  Plus,
  SeparatorHorizontal,
  FileText,
  Code2,
  Quote,
  Superscript as SupIcon,
  Subscript as SubIcon,
  ChevronUp,
  ChevronDown,
  X,
  Trash2,
  Rows3,
  Columns3,
  TableCellsMerge,
  TableCellsSplit,
  ArrowUpToLine,
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  WrapText,
  FileCog,
  PanelTop,
  Asterisk,
  CalendarDays,
  Quote as QuoteIcon,
  BookOpen,
  ListTree,
  Maximize2,
  Target,
  MessageSquarePlus,
  PenLine,
  FilePenLine,
  Sigma,
  Volume2
} from 'lucide-react';
import type { Tab } from '../../store';
import { editorRegistry, setDirty, toast, prompt, useTabs } from '../../store';
import { FontSize, ParagraphFormat, PageBreak, ResizableImage, Search as SearchExt, searchKey, cleanPastedHtml, SoftBreak } from './extensions';
import { docxToDoc, type DocxSource } from './docxImport';
import { saveDocx, patchable, canPatch, type DocxBase } from './docxPatch';
import { WordFormat } from './wordFormat';
import { Footnote, Pagination, pageGroups, hfHtml, footnotesOf, GAP } from './pagination';
import { DocMeta, defaultMeta, pageBox, hfFor, cssLineHeight, PAGE_SIZES, type CommentThread } from './docMeta';
import { ask } from '../../lib/assistant';
import { chatOf, askAboutSelection } from '../../core/chat/store';
import { SelectionMenu, useSelectionMenu, clipboardActions } from '../../components/selection/SelectionMenu';
import { PageSetupDialog, HeaderFooterDialog } from './DocDialogs';
import { setting, useSetting, openSettings, useSettings, useThemeDark } from '../../core/settings';
import { DOMSerializer } from '@tiptap/pm/model';
import { Citation, Bibliography, refreshCitations } from './citations';
import { CitationsDialog, CiteTarget } from './CitationsDialog';
import { TableOfContents, refreshToc } from './toc';
import { paginationKey } from './pagination';
import { CommentMark, Insertion, Deletion, Review, reviewKey, newCommentId, listChanges } from './review';
import { CommentUndo, bindComments, undo as undoAny, redo as redoAny, canUndo, canRedo } from './commentUndo';
import { ReviewRail, isAiAuthor } from './ReviewRail';
import { Grammar, GrammarIssue, applyFix, ignoreIssue, recheckGrammar } from './grammar';
import { MathNode, renderAllMath, inlineMathSvgs } from './math';
import { MathDialog } from './MathDialog';
import { ReadAloudBar } from './ReadAloud';
import { toggleTyping } from '../../core/voice';
import { Mic, Scissors, Copy, ClipboardPaste } from 'lucide-react';
import { AppMenuBar, AppMenu, MenuItem, MenuSep, MenuTitle } from '../../components/AppMenuBar';

import { odtToHtml, rtfToHtml, docToHtml } from './otherFormats';
import { markdownToHtml, jsonToMarkdown, withLineEnds } from './markdown';
import { jsonToDocx } from './docxExport';
import { saveTabFile, exportFile, SaveFormat } from '../../lib/save';
import { useOfficeLossGuard } from '../../lib/officeLosses';
import { extOf, baseName } from '../../lib/fileTypes';
import { bytesToText, textToBytes, bytesToDataUrl, escapeHtml, modKey, clamp } from '../../lib/util';
import { api } from '../../lib/api';
import { MenuButton } from '../../components/Popover';
import { ColorPicker } from '../../components/ColorPicker';
import { DocHighlight, defaultHighlight } from './highlight';
import { HIGHLIGHT_SWATCHES } from '../../lib/highlightInk';
import { mimeFor } from '../../lib/pdfTools';
import './doc.css';
import { docAiHooks } from './aiHooks';
import { AssignmentBar, AssignmentMenuItem, writingSuggestions } from '../../components/assistant/AssignmentBar';
import { namedOnPurpose } from '../../lib/namedTabs';
import { ClaudeEdits } from './claudeEditsExt';
import { ToolbarFit } from '../../components/ToolbarFit';
import { PackSlot } from '../../core/packs/PackSlot';
import { publishSelection } from '../../lib/selections';
import { LEGACY } from '../../lib/legacy';

const FONTS = ['Arial', 'Calibri', 'Cambria', 'Georgia', 'Garamond', 'Segoe UI', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Courier New', 'Consolas', 'Comic Sans MS'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72];
const BLOCK_SIZE: Record<string, number> = { h1: 20, h2: 16, h3: 14, h4: 12, p: 11 };

/**
 * Everything the toolbar, menus, context bar and find bar show about the selection, as one string: the editor
 * re-renders them only when it changes. While typing (an empty selection) that's the marks at the cursor and the
 * blocks around it, which don't change per key. A range or a selected node adds its ends and attributes.
 */
function toolbarSig(e: Editor): string {
  const { state } = e;
  const sel = state.selection;
  const $f = sel.$from;
  const path: string[] = [];
  for (let d = 1; d <= $f.depth; d++) {
    const n = $f.node(d);
    path.push(`${n.type.name}${Object.keys(n.attrs).length ? JSON.stringify(n.attrs) : ''}`);
  }
  const marks = (state.storedMarks || $f.marks()).map((m) => `${m.type.name}${Object.keys(m.attrs).length ? JSON.stringify(m.attrs) : ''}`);
  const range = sel.empty ? '' : `${sel.from}-${sel.to}${sel instanceof NodeSelection ? `${sel.node.type.name}${JSON.stringify(sel.node.attrs)}` : ''}`;
  const find = searchKey.getState(state);
  return `${path.join('>')}|${marks.join(',')}|${range}|${find ? `${find.matches.length}:${find.index}` : ''}|${e.isEditable}`;
}

/** Settings for a brand-new document, from Settings → Documents. */
export function newDocMeta(): DocMeta {
  const size = PAGE_SIZES[setting<string>('doc.pageSize')] || PAGE_SIZES.letter;
  const mg = Number(setting('doc.margin')) || 1;
  const base = defaultMeta();
  return defaultMeta({
    page: { ...base.page, size: (setting<string>('doc.pageSize') as any) || 'letter', width: size.w, height: size.h, margins: { top: mg, right: mg, bottom: mg, left: mg } },
    defaults: {
      font: setting<string>('doc.font') || 'Arial',
      sizePt: Number(setting('doc.size')) || 11,
      lineHeight: Number(setting('doc.lineHeight')) || 1.15,
      spaceAfterPt: Number(setting('doc.spaceAfter')) ?? 6,
      firstLineIn: Number(setting('doc.firstLine')) || 0
    },
    citationStyle: (setting<string>('doc.citationStyle') as any) || 'mla',
    pageless: !!setting('doc.pageless')
  });
}

/** Kea settings embedded in .html files saved by Kea. */
function metaFromHtml(text: string): DocMeta | null {
  const m = new RegExp(`<meta name="(?:kea-doc|${LEGACY.docMeta})" content="([^"]+)"`).exec(text);
  if (!m) return null;
  try {
    return { ...newDocMeta(), ...JSON.parse(decodeURIComponent(escape(atob(m[1])))) };
  } catch {
    return null;
  }
}

export default function DocEditor({ tab, active }: { tab: Tab; active: boolean }) {
  const [html, setHtmlState] = useState<string | null>(null);
  const [meta, setMeta] = useState<DocMeta | null>(null);
  const [error, setError] = useState('');
  // A Word file is saved back into itself (docxPatch.ts): the file as read, and whether it brings colours of its own.
  const word = useRef<{ source: DocxSource | null; ownColours: boolean }>({ source: null, ownColours: false });
  const setHtml = (h: string, m?: DocMeta | null) => {
    setMeta(m || newDocMeta());
    setHtmlState(h);
  };

  useEffect(() => {
    (async () => {
      try {
        if (!tab.data) return setHtml('');
        const ext = extOf(tab.name);
        const head = bytesToText(tab.data.subarray(0, 8));
        const isZip = tab.data[0] === 0x50 && tab.data[1] === 0x4b;
        if ((ext === 'docx' || ext === 'docm' || ext === 'dotx') && isZip) {
          const d = await docxToDoc(tab.data);
          word.current = { source: (await canPatch(tab.data)) ? d.source : null, ownColours: d.ownColours };
          setHtml(d.html, d.meta);
        }
        else if (ext === 'odt') setHtml(await odtToHtml(tab.data));
        else if (ext === 'md' || ext === 'markdown') setHtml(markdownToHtml(bytesToText(tab.data)));
        else if (ext === 'rtf' || head.startsWith('{\\rtf')) setHtml(rtfToHtml(bytesToText(tab.data)));
        else if (ext === 'doc' && tab.data[0] === 0xd0 && tab.data[1] === 0xcf) {
          setHtml(docToHtml(tab.data));
          toast('Opened an old Word file. All text is kept; some formatting may be simplified. Saving creates a .docx.');
        } else {
          const text = bytesToText(tab.data);
          const body = new DOMParser().parseFromString(text, 'text/html').body;
          body.querySelectorAll('script, style, iframe, object, embed').forEach((n) => n.remove());
          const own = metaFromHtml(text);
          // Kea's own files and templates keep their blank lines; other HTML gets tidied like a paste.
          setHtml(own ? body.innerHTML : cleanPastedHtml(body.innerHTML), own);
        }
      } catch (err: any) {
        console.error(err);
        setError(err?.message || String(err));
      }
    })();
  }, []);

  if (error)
    return (
      <div className="center-fill">
        <div style={{ textAlign: 'center', maxWidth: 420 }}>
          <h3 style={{ color: 'var(--text)', fontWeight: 500 }}>Couldn't open this document</h3>
          <p>{error}</p>
        </div>
      </div>
    );
  if (html === null || !meta)
    return (
      <div className="center-fill">
        <div className="spinner" />
      </div>
    );
  return <DocEditorInner tab={tab} active={active} initialHtml={html} initialMeta={meta} source={word.current.source} ownColours={word.current.ownColours} />;
}

function DocEditorInner({ tab, active, initialHtml, initialMeta, source, ownColours }: { tab: Tab; active: boolean; initialHtml: string; initialMeta: DocMeta; source: DocxSource | null; ownColours: boolean }) {
  // The page colour: as the theme (dark grey on dark themes, white on light ones) unless a colour is picked. A Word
  // file with fills and text colours of its own is on white, the page those colours were chosen for.
  const paperChoice = useSetting<'match' | 'dark' | 'light'>('doc.paper');
  const themeIsDark = useThemeDark();
  const paperSetting: 'dark' | 'light' = paperChoice === 'dark' || paperChoice === 'light' ? paperChoice : themeIsDark && !ownColours ? 'dark' : 'light';
  const [paper, setPaper] = useState<'dark' | 'light'>(paperSetting);
  useEffect(() => setPaper(paperSetting), [paperSetting]);
  const [zoom, setZoom] = useState(() => Number(setting('doc.zoom')) || 1);
  const [meta, setMetaState] = useState<DocMeta>(initialMeta);
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const [pages, setPages] = useState(1);
  const [dialog, setDialog] = useState<null | 'page' | 'hf' | 'cite'>(null);
  const [citeTarget, setCiteTarget] = useState<CiteTarget | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [selWords, setSelWords] = useState(0);
  const [mode, setMode] = useState<'edit' | 'suggest'>('edit');
  const [reviewVersion, setReviewVersion] = useState(0);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  // The room beside the page (UI audit 2026-12-11): at 100% or less, a page wider than the window (a narrow window, or
  // the AI sidebar open) is shown smaller to fit instead of running off the right edge. A zoom above 100% stays as set.
  const [roomW, setRoomW] = useState(0);
  const roomObserver = useRef<ResizeObserver | null>(null);
  const scrollElRef = useCallback((el: HTMLDivElement | null) => {
    roomObserver.current?.disconnect();
    roomObserver.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoomW(el.clientWidth));
    ro.observe(el);
    roomObserver.current = ro;
  }, []);
  const [grIssue, setGrIssue] = useState<{ issue: GrammarIssue; rect: DOMRect } | null>(null);
  const [reading, setReading] = useState(false);
  const [mathEdit, setMathEdit] = useState<{ pos: number | null; latex: string; display: boolean } | null>(null);
  // The typing hints help while Kea is new: shown for the first few documents, then they step aside.
  const [hintsFresh] = useState(() => {
    try {
      const n = Number(localStorage.getItem('kea.docHintsSeen') || 0) + 1;
      localStorage.setItem('kea.docHintsSeen', String(n));
      return n <= 5;
    } catch {
      return true;
    }
  });
  const showHints = useSetting<boolean>('doc.statusHints') && hintsFresh;
  const userName = useSetting<string>('user.name');
  const updateMeta = (m: DocMeta) => {
    metaRef.current = m;
    setMetaState(m);
    setDirty(tab.id, true);
    setTimeout(() => {
      const ed = editorRef.current;
      if (!ed) return;
      refreshCitations(ed, m);
      ed.commands.relayout();
    }, 0);
  };
  const [findOpen, setFindOpen] = useState<false | 'find' | 'replace'>(false);
  const [counts, setCounts] = useState({ words: 0, chars: 0 });

  const baseRef = useRef<DocxBase | null>(null);
  const buildDocx = (ed: Editor, name: string) => saveDocx(baseRef.current, ed.getJSON() as any, metaRef.current, baseName(name), jsonToDocx as any);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4] } }),
      CommentUndo,
      Underline,
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      DocHighlight,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: null } }),
      Placeholder.configure({ placeholder: 'Start typing…' }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      Subscript,
      Superscript,
      ParagraphFormat,
      PageBreak,
      SoftBreak,
      ResizableImage,
      SearchExt,
      Footnote,
      Pagination,
      Citation,
      Bibliography,
      TableOfContents,
      CommentMark,
      Insertion,
      Deletion,
      Review,
      Grammar,
      MathNode,
      ClaudeEdits,
      WordFormat
    ],
    content: initialHtml,
    // The document as the Word file gave it: what a save is compared with (docxPatch.ts).
    onCreate: ({ editor }) => {
      if (source) baseRef.current = { source, json: editor.getJSON() as any, meta: initialMeta };
    },
    autofocus: initialHtml ? false : 'start',
    editorProps: {
      attributes: { class: 'doc-content', spellcheck: 'true' },
      transformPastedHTML: cleanPastedHtml,
      handlePaste: (view, event) => {
        const files = Array.from(event.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
        if (!files.length) return false;
        files.forEach(async (f) => {
          const url = await bytesToDataUrl(new Uint8Array(await f.arrayBuffer()), f.type);
          editorRef.current?.chain().focus().setImage({ src: url }).run();
        });
        return true;
      },
      handleDrop: (view, event) => {
        const files = Array.from(event.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
        if (!files.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        files.forEach(async (f) => {
          const url = await bytesToDataUrl(new Uint8Array(await f.arrayBuffer()), f.type);
          const chain = editorRef.current!.chain().focus();
          if (pos != null) chain.setTextSelection(pos);
          chain.setImage({ src: url }).run();
        });
        return true;
      }
    },
    onUpdate: ({ editor }) => {
      setDirty(tab.id, true);
      scheduleCount(editor);
      scheduleDocTick();
    },
    // (Kea 0.129: the editor no longer re-renders this whole component, toolbar and menus on every keystroke. It
    // re-renders when what the toolbar shows changes (toolbarSig), and shortly after the text changes (docTick) for
    // what reads the document: find counts, tracked changes, footnotes, page groups. 150 keys: 19,245 renders → ~215.)
    shouldRerenderOnTransaction: false
  });
  useEditorState({ editor, selector: ({ editor: e }) => (e ? toolbarSig(e) : '') });
  const [, setDocTick] = useState(0);
  const docTimer = useRef<any>(null);
  /** Re-render once typing pauses (200 ms), like the word count. */
  const scheduleDocTick = () => {
    clearTimeout(docTimer.current);
    docTimer.current = setTimeout(() => setDocTick((n) => n + 1), 200);
  };
  useEffect(() => () => clearTimeout(docTimer.current), []);
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;
  // Deleting, resolving and re-opening comments undo with the text (commentUndo.ts).
  useEffect(() => {
    if (editor) bindComments(editor, () => metaRef.current?.comments || [], (comments) => metaRef.current && updateMetaRef.current({ ...metaRef.current, comments }));
  }, [editor]);

  // Connect page layout, footnote editing and header/footer clicks to this document.
  useEffect(() => {
    if (!editor) return;
    const st = editor.storage as any;
    st.pagination.input = () => ({ meta: metaRef.current, title: baseName(tab.name), author: setting('user.name') });
    st.pagination.onHF = () => setDialog('hf');
    st.pagination.onPages = (n: number) => setPages(n);
    st.footnote.onEdit = async (pos: number, text: string) => {
      const v = await prompt('Footnote', 'Shown at the bottom of the page, numbered automatically.', text, 'e.g. Smith, A History of Rome, 45.');
      const ed = editorRef.current;
      if (!ed) return;
      const node = ed.state.doc.nodeAt(pos);
      if (!node || node.type.name !== 'footnote') return;
      if (v === null) {
        if (!text) ed.view.dispatch(ed.state.tr.delete(pos, pos + 1));
      } else if (v !== text) ed.view.dispatch(ed.state.tr.setNodeMarkup(pos, undefined, { text: v }));
      ed.commands.focus();
    };
    let rvTimer: any = null;
    st.review.author = () => setting<string>('user.name') || 'You';
    st.grammar.onIssueClick = (issue: GrammarIssue, rect: DOMRect) => setGrIssue({ issue, rect });
    st.math.onEdit = (pos: number) => {
      const node = editorRef.current?.state.doc.nodeAt(pos);
      if (node?.type.name === 'math') setMathEdit({ pos, latex: node.attrs.latex, display: node.attrs.display });
    };
    st.review.onChange = () => {
      clearTimeout(rvTimer);
      rvTimer = setTimeout(() => setReviewVersion((v) => v + 1), 120);
    };
    st.citation.onEdit = (pos: number) => {
      const node = editorRef.current?.state.doc.nodeAt(pos);
      if (!node || node.type.name !== 'citation') return;
      setCiteTarget({ pos, ids: node.attrs.ids || [], page: node.attrs.page || '' });
      setDialog('cite');
    };
    refreshCitations(editor, metaRef.current);
    editor.commands.relayout();
    // Tables of contents follow page layout; citations follow edits.
    const onTr = ({ transaction }: any) => {
      if (transaction.getMeta(paginationKey)?.layout) refreshToc(editor, metaRef.current.pageNumberStart || 1);
    };
    editor.on('transaction', onTr);
    return () => {
      editor.off('transaction', onTr);
    };
  }, [editor]);
  useEffect(() => {
    editorRef.current?.commands.relayout();
  }, [tab.name]);
  // Re-check grammar when its settings change.
  useEffect(() => {
    let last = '';
    return useSettings.subscribe((s) => {
      const sig = JSON.stringify(Object.entries(s.values).filter(([k]) => k.startsWith('grammar.')));
      if (sig !== last) {
        if (last && editorRef.current) recheckGrammar(editorRef.current.view);
        last = sig;
      }
    });
  }, []);
  useEffect(() => {
    if (!grIssue) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.target instanceof HTMLElement && e.target.closest('.gr-pop')) return;
      setGrIssue(null);
    };
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', close, true);
    editorRef.current?.on('update', () => setGrIssue(null));
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', close, true);
    };
  }, [grIssue]);

  const countTimer = useRef<any>(null);
  const scheduleCount = (ed: Editor) => {
    clearTimeout(countTimer.current);
    countTimer.current = setTimeout(() => {
      const text = ed.state.doc.textBetween(0, ed.state.doc.content.size, ' ', ' ');
      setCounts({ words: (text.match(/\S+/g) || []).length, chars: text.replace(/\s/g, '').length });
    }, 250);
  };
  useEffect(() => {
    if (editor) scheduleCount(editor);
  }, [editor]);


  // ---------- Save / export ----------
  const formats = (): SaveFormat[] => {
    const docx: SaveFormat = { name: 'Word document', ext: 'docx', build: () => buildDocx(editor!, tab.name) };
    const html: SaveFormat = { name: 'Web page', ext: 'html', build: async () => textToBytes(printableHtml(editor!, tab.name, false, metaRef.current)) };
    const ext = tab.path ? extOf(tab.path) : '';
    // (A Markdown file keeps the line ends it came with: one written on Windows stays that way.)
    if (ext === 'md' || ext === 'markdown') return [{ name: 'Markdown', ext, build: async () => textToBytes(withLineEnds(jsonToMarkdown(editor!.getJSON() as any), tab.data ? bytesToText(tab.data) : '')) }, docx, html];
    return ext === 'html' || ext === 'htm' ? [{ ...html, ext }, docx] : [docx, html];
  };

  // A new document is offered its first line as the file name ("My Essay on Ecology.docx"), like Word.
  const firstLine = () => {
    let out = '';
    editor?.state.doc.descendants((n) => {
      if (out) return false;
      if (n.isTextblock && n.textContent.trim()) out = n.textContent.trim();
      return !out;
    });
    return out;
  };
  // (A save into the Word file itself keeps what Kea can't show, so there is nothing to ask about.)
  const loss = useOfficeLossGuard(tab, () => patchable(baseRef.current, metaRef.current));
  const save = (saveAs: boolean) =>
    loss.save(saveAs, (as, opts) => saveTabFile(tab.id, formats(), as, { suggestedName: !tab.path ? (namedOnPurpose(tab.id) ? useTabs.getState().tabs.find((t) => t.id === tab.id)?.name : firstLine()) : undefined, ...opts }));

  const exportPdf = () =>
    exportFile(`${baseName(tab.name)}.pdf`, {
      name: 'PDF',
      ext: 'pdf',
      build: async () => {
        await renderAllMath(editor!.getJSON());
        return api.pdfFromHtml(printableHtml(editor!, tab.name, true, metaRef.current), { noMargins: !metaRef.current.pageless });
      }
    });
  const exportText = () =>
    exportFile(`${baseName(tab.name)}.txt`, {
      name: 'Plain text',
      ext: 'txt',
      build: async () => textToBytes(editor!.getText({ blockSeparator: '\n\n' }))
    });
  const exportHtml = () =>
    exportFile(`${baseName(tab.name)}.html`, { name: 'Web page', ext: 'html', build: async () => textToBytes(printableHtml(editor!, tab.name, false, metaRef.current)) });
  const print = async () => {
    await renderAllMath(editor!.getJSON());
    await showPrint(printableHtml(editor!, tab.name, true, metaRef.current), { noMargins: !metaRef.current.pageless }, baseName(tab.name));
  };

  // AI "Comment" mode adds threads through the same path as the comment rail.
  const updateMetaRef = useRef(updateMeta);
  updateMetaRef.current = updateMeta;
  const handlers = useRef({ save, print, exportPdf, hold: loss.holdReason });
  handlers.current = { save, print, exportPdf, hold: loss.holdReason };
  useEffect(() => {
    editorRegistry.set(tab.id, {
      save: (a) => handlers.current.save(a),
      holdAutosave: () => handlers.current.hold(),
      print: () => handlers.current.print(),
      exportPdf: async () => void (await handlers.current.exportPdf()),
      debugPdf: () => {
        const name = useTabs.getState().tabs.find((t) => t.id === tab.id)?.name || '';
        return renderAllMath(editorRef.current!.getJSON()).then(() => api.pdfFromHtml(printableHtml(editorRef.current!, name, true, metaRef.current), { noMargins: !metaRef.current.pageless }));
      },
      debugBuild: () => buildDocx(editorRef.current!, useTabs.getState().tabs.find((t) => t.id === tab.id)?.name || ''),
      ai: docAiHooks(
        () => editorRef.current,
        (t) => updateMetaRef.current({ ...metaRef.current, comments: [...metaRef.current.comments, t] }),
        { get: () => metaRef.current, set: (m) => updateMetaRef.current(m) }
      )
    });
  }, [tab.id]);

  // The small menu above highlighted text (Copy, Cut, Paste, formatting, Ask the AI).
  const selMenu = useSelectionMenu(
    () => (editor && !editor.isDestroyed ? (editor.view.dom as HTMLElement) : null),
    () => {
      if (!editor || editor.isDestroyed) return null;
      const { from, to } = editor.state.selection;
      if (to <= from || !editor.state.doc.textBetween(from, to, ' ', ' ').trim()) return null;
      const a = editor.view.coordsAtPos(from);
      const b = editor.view.coordsAtPos(to, -1);
      // Over a highlight on one line, centred on it; over several lines, near where it starts.
      const oneLine = Math.abs(b.top - a.top) < 4;
      return { top: a.top, bottom: b.bottom, left: a.left, right: oneLine ? b.right : a.left + 160 };
    },
    active
  );

  // Report highlighted text to the AI sidebar.
  useEffect(() => {
    if (!editor) return;
    const onSel = () => {
      const { from, to } = editor.state.selection;
      if (to > from) publishSelection(tab.id, editor.state.doc.textBetween(from, to, '\n', ' '));
      setSelWords(to > from ? (editor.state.doc.textBetween(from, to, ' ', ' ').match(/\S+/g) || []).length : 0);
      // Clicking commented or suggested text highlights its card.
      const marks = editor.state.selection.$from.marks();
      const m = marks.find((x) => x.type.name === 'comment') || marks.find((x) => x.type.name === 'insertion' || x.type.name === 'deletion');
      if (m) setActiveComment(m.attrs.id);
    };
    editor.on('selectionUpdate', onSel);
    return () => {
      editor.off('selectionUpdate', onSel);
    };
  }, [editor])

  // ---------- Shortcuts ----------
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && (e.key === '=' || e.code === 'Equal')) {
        e.preventDefault();
        setMathEdit({ pos: null, latex: '', display: false });
        return;
      }
      if (e.key === 'Escape' && focusMode) {
        setFocusMode(false);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        return;
      }
      if (!modKey(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'c' && e.altKey) {
        e.preventDefault();
        setCiteTarget(null);
        setDialog('cite');
        return;
      }
      if (k === 'r' && e.altKey) {
        e.preventDefault();
        setReading((r) => !r);
        return;
      }
      if (k === 'm' && e.altKey) {
        e.preventDefault();
        addComment();
        return;
      }
      if (k === 'f') {
        e.preventDefault();
        setFindOpen('find');
      } else if (k === 'h') {
        e.preventDefault();
        setFindOpen('replace');
      } else if (k === 'k') {
        e.preventDefault();
        setLink();
      } else if (k === '=' || k === '+') {
        e.preventDefault();
        setZoom((z) => clamp(Math.round((z + 0.1) * 10) / 10, 0.5, 2.5));
      } else if (k === '-') {
        e.preventDefault();
        setZoom((z) => clamp(Math.round((z - 0.1) * 10) / 10, 0.5, 2.5));
      } else if (k === '0') {
        e.preventDefault();
        setZoom(1);
      } else if (k === '\\') {
        // (Clear formatting, Google Docs' and Word's Ctrl+\ / Ctrl+Space.)
        e.preventDefault();
        editor?.chain().focus().unsetAllMarks().setParagraph().setLineHeight(null).run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (active && editor && !editor.isFocused) setTimeout(() => editor.commands.focus(), 0);
  }, [active, editor]);

  const addComment = () => {
    const ed = editorRef.current;
    if (!ed) return;
    if (ed.state.selection.empty) return toast('Select some text to comment on.');
    const id = newCommentId();
    ed.chain().focus().addComment(id).run();
    setDraftComment(id);
    setActiveComment(id);
  };
  const switchMode = (m: 'edit' | 'suggest') => {
    setMode(m);
    editorRef.current?.commands.setSuggesting(m === 'suggest');
    if (m === 'suggest') toast('Suggesting: your edits show as suggestions others can accept or reject.');
  };

  const setLink = async () => {
    if (!editor) return;
    const prev = editor.getAttributes('link').href || '';
    const url = await prompt(prev ? 'Edit link' : 'Insert link', 'Web address', prev, 'https://');
    if (url === null) return editor.commands.focus();
    if (!url.trim()) return editor.chain().focus().extendMarkRange('link').unsetLink().run();
    const href = /^(https?:|mailto:|#)/i.test(url) ? url : `https://${url}`;
    if (editor.state.selection.empty && !editor.isActive('link')) {
      editor.chain().focus().insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  };

  const insertImage = async () => {
    const [f] = await api.openDialog({ title: 'Insert image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }] });
    if (!f || !editor) return;
    editor.chain().focus().setImage({ src: await bytesToDataUrl(f.data, mimeFor(f.name)) }).run();
  };

  if (!editor) return null;
  const box = pageBox(meta);
  const D = meta.defaults;
  // (Comment cards take up to 290 px beside the page; 48 px is the scroll area's padding. Never below 60%, where text
  // stops being readable: past that the page scrolls sideways.)
  const fitZoom = roomW > 0 && zoom <= 1 ? Math.min(zoom, Math.max(0.6, (roomW - 48 - ((meta.comments.length > 0 || !!draftComment || listChanges(editor.state).length > 0) ? 308 : 0)) / box.w)) : zoom;
  const pageVars = {
    zoom: fitZoom,
    width: box.w,
    padding: meta.pageless ? `${box.mt}px ${box.mr}px ${box.mb}px ${box.ml}px` : `${box.mt}px ${box.mr}px 0 ${box.ml}px`,
    minHeight: meta.pageless ? box.h : undefined,
    // Real pages: the gap between two pages is cut out of the paper, so whatever is behind the pages (a colour or the
    // wallpaper) shows there, as in Google Docs, never a grey bar. Every page is exactly box.h tall, then GAP.
    ...(meta.pageless
      ? {}
      : (() => {
          const mask = `repeating-linear-gradient(to bottom, #000 0, #000 ${box.h}px, transparent ${box.h}px, transparent ${box.h + GAP}px)`;
          return { maskImage: mask, WebkitMaskImage: mask };
        })()),
    ['--doc-font' as any]: `'${D.font}', Arial, sans-serif`,
    ['--doc-size' as any]: `${D.sizePt}pt`,
    ['--doc-lh' as any]: String(cssLineHeight(D.lineHeight)),
    ['--doc-after' as any]: `${D.spaceAfterPt}pt`,
    ['--doc-first' as any]: `${D.firstLineIn}in`
  } as React.CSSProperties;
  const firstHeader = hfFor(meta, 'header', 0);
  const hasChanges = reviewVersion >= 0 && listChanges(editor.state).length > 0;
  const showRail = meta.comments.length > 0 || !!draftComment || hasChanges;
  // Highlight the active comment, and hide the highlight of resolved ones.
  const railCss =
    (activeComment ? `.doc-content [data-comment="${activeComment}"], .doc-content [data-change="${activeComment}"] { background: var(--cmt-active) !important; }` : '') +
    meta.comments
      .filter((t) => t.resolved)
      .map((t) => `.doc-content [data-comment="${t.id}"] { background: none !important; border-bottom: none !important; }`)
      .join('') +
    // Kea AI's comments are grey in the text, so they stand apart from people's (yellow) comments.
    meta.comments
      .filter((t) => !t.resolved && isAiAuthor(t.author) && t.id !== activeComment)
      // (A review comment's highlight takes its kind's colour, like its card: needs work, suggestion, strength, question.)
      .map((t) => {
        const k = t.kind && ['fix', 'consider', 'strength', 'question'].includes(t.kind) ? t.kind : 'ai';
        return `.doc-content [data-comment="${t.id}"] { background: var(--cmt-${k}) !important; border-bottom-color: var(--cmt-${k}-line) !important; }`;
      })
      .join('');
  const insertFootnote = () => {
    const pos = editor.state.selection.to;
    editor.chain().focus().setTextSelection(pos).insertFootnote('').run();
    (editor.storage as any).footnote.onEdit?.(pos, '');
  };

  return (
    <div className={`doc-editor ${focusMode ? 'focus-mode' : ''}`}>
      <Toolbar
        editor={editor}
        tabId={tab.id}
        handIn={tab.path ? <PackSlot name="editor.handIn" path={tab.path} dirty={tab.dirty} /> : null}
        zoom={fitZoom}
        setZoom={setZoom}
        onLink={setLink}
        onImage={insertImage}
        paper={paper}
        setPaper={setPaper}
        onSave={save}
        onExportPdf={exportPdf}
        onExportHtml={exportHtml}
        onExportText={exportText}
        onPrint={print}
        onFind={() => setFindOpen('find')}
        onPageSetup={() => setDialog('page')}
        onHeaderFooter={() => setDialog('hf')}
        onFootnote={insertFootnote}
        onCite={() => (setCiteTarget(null), setDialog('cite'))}
        onBibliography={() => {
          editor.chain().focus().insertBibliography().run();
          setTimeout(() => refreshCitations(editor, metaRef.current), 0);
        }}
        onToc={() => editor.chain().focus().insertToc().run()}
        onMath={() => setMathEdit({ pos: null, latex: '', display: false })}
        onReadAloud={() => setReading(true)}
        mode={mode}
        onMode={switchMode}
        onComment={addComment}
        onFocusMode={() => {
          setFocusMode(true);
          document.documentElement.requestFullscreen?.().catch(() => {});
          toast('Focus mode. Press Esc to exit.');
        }}
      />
      <AssignmentBar tabId={tab.id} active={active} />
      {mathEdit && (
        <MathDialog
          initial={mathEdit.latex}
          display={mathEdit.display}
          onClose={() => (setMathEdit(null), editor.commands.focus())}
          onRemove={mathEdit.pos != null ? () => (editor.view.dispatch(editor.state.tr.delete(mathEdit.pos!, mathEdit.pos! + 1)), setMathEdit(null)) : undefined}
          onSave={(latex, display) => {
            if (mathEdit.pos != null) {
              const node = editor.state.doc.nodeAt(mathEdit.pos);
              if (node?.type.name === 'math') editor.view.dispatch(editor.state.tr.setNodeMarkup(mathEdit.pos, undefined, { latex, display }));
            } else editor.chain().focus().insertMath(latex, display).run();
            setMathEdit(null);
          }}
        />
      )}
      {grIssue && (
        <div className="gr-pop" style={{ left: Math.min(grIssue.rect.left, window.innerWidth - 340), top: grIssue.rect.bottom + 6 }}>
          <div className="gr-kind">{grIssue.issue.kind.replace(/([a-z])([A-Z])/g, '$1 $2')}</div>
          <div className="gr-msg">{grIssue.issue.message}</div>
          {grIssue.issue.suggestions.length > 0 && (
            <div className="gr-fixes">
              {grIssue.issue.suggestions.slice(0, 5).map((f, i) => (
                <button key={i} className="btn sm tonal" onClick={() => (applyFix(editor.view, grIssue.issue, f), setGrIssue(null))}>
                  {f.kind === 'remove' ? 'Remove' : f.text || '(remove)'}
                </button>
              ))}
            </div>
          )}
          <div className="gr-foot">
            <button className="link-btn" onClick={() => (ignoreIssue(editor.view, grIssue.issue), setGrIssue(null))}>
              Ignore
            </button>
            <button className="link-btn" onClick={() => (setGrIssue(null), openSettings('writing'))}>
              Grammar settings
            </button>
          </div>
        </div>
      )}
      {dialog === 'page' && <PageSetupDialog meta={meta} onClose={() => setDialog(null)} onApply={updateMeta} />}
      {dialog === 'hf' && <HeaderFooterDialog meta={meta} author={userName} onClose={() => setDialog(null)} onApply={updateMeta} />}
      {dialog === 'cite' && (
        <CitationsDialog
          meta={meta}
          target={citeTarget}
          hasBibliography={(() => {
            let has = false;
            editor.state.doc.descendants((n) => {
              if (n.type.name === 'bibliography') has = true;
            });
            return has;
          })()}
          onMeta={updateMeta}
          onCite={(ids, page) => {
            if (citeTarget) {
              const node = editor.state.doc.nodeAt(citeTarget.pos);
              if (node?.type.name === 'citation') editor.view.dispatch(editor.state.tr.setNodeMarkup(citeTarget.pos, undefined, { ...node.attrs, ids, page }));
            } else editor.chain().focus().insertCitation(ids, page).run();
            setTimeout(() => refreshCitations(editor, metaRef.current), 0);
          }}
          onRemoveCite={() => citeTarget && editor.view.dispatch(editor.state.tr.delete(citeTarget.pos, citeTarget.pos + 1))}
          onBibliography={() => {
            editor.chain().focus('end').setPageBreak().insertBibliography().run();
            setTimeout(() => refreshCitations(editor, metaRef.current), 0);
          }}
          onClose={() => (setDialog(null), setCiteTarget(null), editor.commands.focus())}
        />
      )}
      <ContextBar editor={editor} />
      <SelectionMenu
        rect={selMenu.rect}
        onClose={selMenu.close}
        onAsk={() => {
          const f = editorRegistry.get(tab.id)?.ai?.focusSelection?.();
          if (f) askAboutSelection(tab.id, f);
        }}
        actions={[
          ...clipboardActions(() => void api.paste()),
          { id: 'bold', title: 'Bold (Ctrl+B)', icon: <Bold size={15} />, on: editor.isActive('bold'), run: () => (editor.chain().toggleBold().run(), selMenu.refresh()) },
          { id: 'italic', title: 'Italic (Ctrl+I)', icon: <Italic size={15} />, on: editor.isActive('italic'), run: () => (editor.chain().toggleItalic().run(), selMenu.refresh()) },
          { id: 'underline', title: 'Underline (Ctrl+U)', icon: <UIcon size={15} />, on: editor.isActive('underline'), run: () => (editor.chain().toggleUnderline().run(), selMenu.refresh()) },
          {
            id: 'highlight',
            title: 'Highlight',
            icon: <Highlighter size={15} />,
            on: editor.isActive('highlight'),
            run: () => ((editor.isActive('highlight') ? editor.chain().unsetHighlight() : editor.chain().setHighlight({ color: defaultHighlight() })).run(), selMenu.refresh())
          }
        ]}
      />
      {reading && <ReadAloudBar editor={editor} onClose={() => setReading(false)} />}
      {findOpen && <FindBar editor={editor} mode={findOpen} onClose={() => (setFindOpen(false), editor.commands.setSearch(''), editor.commands.focus())} />}
      <div
        className="doc-scroll"
        ref={scrollElRef}
        onMouseDown={(e) => {
          // Clicking the grey margin focuses the end of the document, like a word processor.
          if (e.target === e.currentTarget) {
            e.preventDefault();
            editor.commands.focus('end');
          }
        }}
        onDrop={(e) => {
          if (Array.from(e.dataTransfer.files).some((f) => f.type.startsWith('image/'))) e.stopPropagation();
        }}
      >
        <div className={`doc-stage ${showRail ? 'with-rail' : ''}`} ref={stageRef}>
        <style>{railCss}</style>
        <div className={`doc-page paper-${paper} ${meta.pageless ? 'pageless' : 'paged'}`} style={pageVars} onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), editor.commands.focus('end'))}>
          {!meta.pageless && (
            <div
              className="pg-hf pg-header first"
              style={{ top: box.hd, left: box.ml, right: box.mr }}
              onMouseDown={(e) => (e.preventDefault(), setDialog('hf'))}
              dangerouslySetInnerHTML={{ __html: hfHtml(firstHeader, meta.pageNumberStart || 1, pages + (meta.pageNumberStart || 1) - 1, { meta, title: baseName(tab.name), author: userName }) || '<span class="hf-empty">Header</span>' }}
            />
          )}
          <EditorContent editor={editor} />
        </div>
        {showRail && (
          <ReviewRail
            editor={editor}
            meta={meta}
            me={userName || 'You'}
            version={reviewVersion}
            active={activeComment}
            setActive={setActiveComment}
            draftId={draftComment}
            onDraftDone={() => setDraftComment(null)}
            onMeta={updateMeta}
            showResolved={showResolved}
            setShowResolved={setShowResolved}
            stage={stageRef.current}
            onAskClaude={setting('doc.replyToClaude') === false ? undefined : (t, quote, text) => askAboutComment(tab.id, t, quote, text)}
          />
        )}
        </div>
      </div>
      <div className="statusbar">
        {!meta.pageless && (
          <span>
            {pages} page{pages === 1 ? '' : 's'}
          </span>
        )}
        <button
          className="sb-btn"
          title={meta.wordGoal ? 'Change word goal' : 'Set a word goal'}
          onClick={async () => {
            const v = await prompt('Word goal', 'How many words are you aiming for? Leave empty for none.', meta.wordGoal ? String(meta.wordGoal) : '', 'e.g. 1500');
            if (v === null) return;
            const n = parseInt(v.replace(/[^\d]/g, ''), 10);
            updateMeta({ ...metaRef.current, wordGoal: n > 0 ? n : null });
          }}
        >
          {selWords ? `${selWords.toLocaleString()} of ` : ''}
          {counts.words.toLocaleString()}
          {meta.wordGoal ? ` / ${meta.wordGoal.toLocaleString()}` : ''} word{counts.words === 1 && !meta.wordGoal ? '' : 's'}
          {meta.wordGoal ? (
            <span className="goal-bar">
              <span style={{ width: `${Math.min(100, (100 * counts.words) / meta.wordGoal)}%`, background: counts.words >= meta.wordGoal ? 'var(--success)' : undefined }} />
            </span>
          ) : (
            <Target size={12} style={{ marginLeft: 4, opacity: 0.6 }} />
          )}
        </button>
        <span className="sb-chars">{counts.chars.toLocaleString()} characters</span>
        <span className="grow" />
        {tab.dirty && loss.holdReason() && (
          <span className="sb-hold" title={loss.holdReason() || undefined}>
            {loss.holdReason()}
          </span>
        )}
        {showHints && (
          <span className="sb-hints">
            <span className="kbd-chip">Enter</span> new paragraph · <span className="kbd-chip">Shift+Enter</span> line break · <span className="kbd-chip">Ctrl+Enter</span> page break
          </span>
        )}
        <span className="zoom-ctl">
          <button className="icon-btn sm" title="Zoom out (Ctrl+-)" onClick={() => setZoom(clamp(Math.round((zoom - 0.1) * 10) / 10, 0.5, 2.5))}>
            <Minus size={14} />
          </button>
          <button className="zoom-pct" title={fitZoom < zoom - 0.005 ? `Shown at ${Math.round(fitZoom * 100)}% to fit the window (zoom ${Math.round(zoom * 100)}%). Click to reset the zoom (Ctrl+0)` : 'Reset zoom (Ctrl+0)'} onClick={() => setZoom(1)}>
            {Math.round(fitZoom * 100)}%
          </button>
          <button className="icon-btn sm" title="Zoom in (Ctrl++)" onClick={() => setZoom(clamp(Math.round((zoom + 0.1) * 10) / 10, 0.5, 2.5))}>
            <Plus size={14} />
          </button>
        </span>
      </div>
    </div>
  );
}

// ---------- Toolbar ----------
function Toolbar(p: {
  editor: Editor;
  tabId: string;
  /** Hand in to a class (shown only in School mode with an open assignment folder). */
  handIn: React.ReactNode;
  zoom: number;
  setZoom(z: number): void;
  onLink(): void;
  onImage(): void;
  paper: 'dark' | 'light';
  setPaper(p: 'dark' | 'light'): void;
  onSave(saveAs: boolean): void;
  onExportPdf(): void;
  onExportHtml(): void;
  onExportText(): void;
  onPrint(): void;
  onFind(): void;
  onPageSetup(): void;
  onHeaderFooter(): void;
  onFootnote(): void;
  onCite(): void;
  onBibliography(): void;
  onToc(): void;
  onMath(): void;
  onReadAloud(): void;
  onFocusMode(): void;
  mode: 'edit' | 'suggest';
  onMode(m: 'edit' | 'suggest'): void;
  onComment(): void;
}) {
  const { editor } = p;
  const chain = () => editor.chain().focus();
  const block = editor.isActive('heading', { level: 1 })
    ? 'h1'
    : editor.isActive('heading', { level: 2 })
      ? 'h2'
      : editor.isActive('heading', { level: 3 })
        ? 'h3'
        : editor.isActive('heading', { level: 4 })
          ? 'h4'
          : editor.isActive('blockquote')
            ? 'quote'
            : editor.isActive('codeBlock')
              ? 'code'
              : 'p';
  const ts = editor.getAttributes('textStyle');
  const font = (ts.fontFamily || '').split(',')[0].replace(/["']/g, '') || editor.storage.pagination?.input?.()?.meta?.defaults?.font || 'Arial';
  const size = ts.fontSize ? parseFloat(ts.fontSize) : block === 'p' ? editor.storage.pagination?.input?.()?.meta?.defaults?.sizePt || 11 : BLOCK_SIZE[block] || 11;
  const align = (['center', 'right', 'justify'] as const).find((a) => editor.isActive({ textAlign: a })) || 'left';
  const AlignIcon = align === 'center' ? AlignCenter : align === 'right' ? AlignRight : align === 'justify' ? AlignJustify : AlignLeft;

  const setBlock = (v: string) => {
    const c = chain();
    if (v === 'p') c.setParagraph();
    else if (v === 'quote') c.setParagraph().toggleBlockquote();
    else if (v === 'code') c.toggleCodeBlock();
    else c.setHeading({ level: Number(v[1]) as 1 | 2 | 3 | 4 });
    c.run();
  };
  const setSize = (n: number) => chain().setFontSize(`${clamp(n, 1, 400)}pt`).run();
  const B = (props: { on?: boolean; title: string; onClick(): void; children: React.ReactNode; disabled?: boolean }) => (
    <button className={`icon-btn ${props.on ? 'active' : ''}`} title={props.title} onMouseDown={(e) => e.preventDefault()} onClick={props.onClick} disabled={props.disabled}>
      {props.children}
    </button>
  );

  const indentLess = () => (editor.isActive('listItem') ? chain().liftListItem('listItem').run() : editor.isActive('taskItem') ? chain().liftListItem('taskItem').run() : chain().outdent().run());
  const indentMore = () => (editor.isActive('listItem') ? chain().sinkListItem('listItem').run() : editor.isActive('taskItem') ? chain().sinkListItem('taskItem').run() : chain().indent().run());
  const clearFormatting = () => chain().unsetAllMarks().setParagraph().setLineHeight(null).run();
  const clip = (cmd: 'cut' | 'copy' | 'paste') => (editor.commands.focus(), document.execCommand(cmd));
  const lineHeight = editor.getAttributes('paragraph').lineHeight || editor.getAttributes('heading').lineHeight || null;
  const ai = setting('assistant.enabled') !== false;

  return (
    <>
    <AppMenuBar>
      <AppMenu label="File">
        {(c) => (
          <>
            <MenuItem close={c} icon={<Save size={15} />} label="Save" kbd="Ctrl+S" onClick={() => p.onSave(false)} />
            <MenuItem close={c} label="Save as…" kbd="Ctrl+Shift+S" onClick={() => p.onSave(true)} />
            <MenuItem close={c} label="Rename…" onClick={() => void renameTab(useTabs.getState().activeId)} />
            <MenuSep />
            <MenuTitle>Download</MenuTitle>
            <MenuItem close={c} icon={<FileDown size={15} />} label="PDF document (.pdf)" onClick={p.onExportPdf} />
            <MenuItem close={c} icon={<FileText size={15} />} label="Web page (.html)" onClick={p.onExportHtml} />
            <MenuItem close={c} icon={<FileText size={15} />} label="Plain text (.txt)" onClick={p.onExportText} />
            <MenuSep />
            <MenuItem close={c} icon={<FileCog size={15} />} label="Page setup" onClick={p.onPageSetup} />
            <MenuItem close={c} icon={<Printer size={15} />} label="Print" kbd="Ctrl+P" onClick={p.onPrint} />
            <AssignmentMenuItem tabId={p.tabId} close={c} />
          </>
        )}
      </AppMenu>
      <AppMenu label="Edit">
        {(c) => (
          <>
            <MenuItem close={c} icon={<Undo2 size={15} />} label="Undo" kbd="Ctrl+Z" disabled={!canUndo(editor)} onClick={() => (undoAny(editor), editor.commands.focus())} />
            <MenuItem close={c} icon={<Redo2 size={15} />} label="Redo" kbd="Ctrl+Y" disabled={!canRedo(editor)} onClick={() => (redoAny(editor), editor.commands.focus())} />
            <MenuSep />
            <MenuItem close={c} icon={<Scissors size={15} />} label="Cut" kbd="Ctrl+X" onClick={() => clip('cut')} />
            <MenuItem close={c} icon={<Copy size={15} />} label="Copy" kbd="Ctrl+C" onClick={() => clip('copy')} />
            <MenuItem close={c} icon={<ClipboardPaste size={15} />} label="Paste" kbd="Ctrl+V" onClick={() => clip('paste')} />
            <MenuItem close={c} label="Select all" kbd="Ctrl+A" onClick={() => chain().selectAll().run()} />
            <MenuSep />
            <MenuItem close={c} icon={<Search size={15} />} label="Find and replace" kbd="Ctrl+H" onClick={p.onFind} />
          </>
        )}
      </AppMenu>
      <AppMenu label="View">
        {(c) => (
          <>
            <MenuTitle>Mode</MenuTitle>
            <MenuItem close={c} label="Editing" check={p.mode === 'edit'} onClick={() => p.onMode('edit')} />
            <MenuItem close={c} label="Suggesting" check={p.mode === 'suggest'} onClick={() => p.onMode('suggest')} />
            <MenuSep />
            <MenuTitle>Zoom</MenuTitle>
            {[0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((z) => (
              <MenuItem key={z} close={c} label={`${Math.round(z * 100)}%`} check={Math.abs(p.zoom - z) < 0.01} onClick={() => p.setZoom(z)} />
            ))}
            <MenuSep />
            <MenuItem close={c} icon={<Maximize2 size={15} />} label="Focus mode" onClick={p.onFocusMode} />
            <MenuItem close={c} icon={p.paper === 'dark' ? <Sun size={15} /> : <Moon size={15} />} label={p.paper === 'dark' ? 'White page' : 'Dark page'} onClick={() => p.setPaper(p.paper === 'dark' ? 'light' : 'dark')} />
          </>
        )}
      </AppMenu>
      <AppMenu label="Insert">
        {(c) => (
          <>
            <MenuItem close={c} icon={<ImagePlus size={15} />} label="Image" onClick={p.onImage} />
            <MenuItem close={c} icon={<Table2 size={15} />} label="Table (3 × 3)" onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
            <MenuItem close={c} icon={<Sigma size={15} />} label="Equation" kbd="Alt+=" onClick={p.onMath} />
            <MenuItem close={c} icon={<Minus size={15} />} label="Horizontal line" onClick={() => chain().setHorizontalRule().run()} />
            <MenuItem close={c} icon={<Asterisk size={15} />} label="Footnote" kbd="Ctrl+Alt+F" onClick={p.onFootnote} />
            <MenuSep />
            <MenuItem close={c} icon={<Link2 size={15} />} label="Link" kbd="Ctrl+K" onClick={p.onLink} />
            <MenuItem close={c} icon={<MessageSquarePlus size={15} />} label="Comment" kbd="Ctrl+Alt+M" onClick={p.onComment} />
            <MenuSep />
            <MenuItem close={c} icon={<QuoteIcon size={15} />} label="Citation" kbd="Ctrl+Alt+C" onClick={p.onCite} />
            <MenuItem close={c} icon={<BookOpen size={15} />} label="Works Cited / References" onClick={p.onBibliography} />
            <MenuItem close={c} icon={<ListTree size={15} />} label="Table of contents" onClick={p.onToc} />
            <MenuSep />
            <MenuItem close={c} icon={<SeparatorHorizontal size={15} />} label="Page break" kbd="Ctrl+Enter" onClick={() => chain().setPageBreak().run()} />
            <MenuItem close={c} icon={<PanelTop size={15} />} label="Header, footer & page numbers" onClick={p.onHeaderFooter} />
            <MenuItem close={c} icon={<CalendarDays size={15} />} label="Today's date" onClick={() => chain().insertContent(new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })).run()} />
          </>
        )}
      </AppMenu>
      <AppMenu label="Format">
        {(c) => (
          <>
            <MenuTitle>Text</MenuTitle>
            <MenuItem close={c} icon={<Bold size={15} />} label="Bold" kbd="Ctrl+B" check={editor.isActive('bold')} onClick={() => chain().toggleBold().run()} />
            <MenuItem close={c} icon={<Italic size={15} />} label="Italic" kbd="Ctrl+I" check={editor.isActive('italic')} onClick={() => chain().toggleItalic().run()} />
            <MenuItem close={c} icon={<UIcon size={15} />} label="Underline" kbd="Ctrl+U" check={editor.isActive('underline')} onClick={() => chain().toggleUnderline().run()} />
            <MenuItem close={c} icon={<Strikethrough size={15} />} label="Strikethrough" kbd="Ctrl+Shift+X" check={editor.isActive('strike')} onClick={() => chain().toggleStrike().run()} />
            <MenuItem close={c} icon={<SupIcon size={15} />} label="Superscript" kbd="Ctrl+." check={editor.isActive('superscript')} onClick={() => chain().toggleSuperscript().run()} />
            <MenuItem close={c} icon={<SubIcon size={15} />} label="Subscript" kbd="Ctrl+," check={editor.isActive('subscript')} onClick={() => chain().toggleSubscript().run()} />
            <MenuItem close={c} icon={<Code2 size={15} />} label="Inline code" kbd="Ctrl+E" check={editor.isActive('code')} onClick={() => chain().toggleCode().run()} />
            <MenuSep />
            <MenuTitle>Paragraph styles</MenuTitle>
            {(
              [
                ['p', 'Normal text'],
                ['h1', 'Heading 1'],
                ['h2', 'Heading 2'],
                ['h3', 'Heading 3'],
                ['h4', 'Heading 4'],
                ['quote', 'Quote'],
                ['code', 'Code']
              ] as const
            ).map(([v, label]) => (
              <MenuItem key={v} close={c} label={label} check={block === v} onClick={() => setBlock(v)} />
            ))}
            <MenuSep />
            <MenuTitle>Align &amp; indent</MenuTitle>
            <MenuItem close={c} icon={<AlignLeft size={15} />} label="Left" kbd="Ctrl+Shift+L" check={align === 'left'} onClick={() => chain().setTextAlign('left').run()} />
            <MenuItem close={c} icon={<AlignCenter size={15} />} label="Center" kbd="Ctrl+Shift+E" check={align === 'center'} onClick={() => chain().setTextAlign('center').run()} />
            <MenuItem close={c} icon={<AlignRight size={15} />} label="Right" kbd="Ctrl+Shift+R" check={align === 'right'} onClick={() => chain().setTextAlign('right').run()} />
            <MenuItem close={c} icon={<AlignJustify size={15} />} label="Justified" kbd="Ctrl+Shift+J" check={align === 'justify'} onClick={() => chain().setTextAlign('justify').run()} />
            <MenuItem close={c} icon={<IndentIncrease size={15} />} label="Increase indent" kbd="Tab" onClick={indentMore} />
            <MenuItem close={c} icon={<IndentDecrease size={15} />} label="Decrease indent" kbd="Shift+Tab" onClick={indentLess} />
            <MenuSep />
            <MenuTitle>Line spacing</MenuTitle>
            {[
              [null, 'Document default'],
              ['1', 'Single'],
              ['1.15', '1.15'],
              ['1.5', '1.5'],
              ['2', 'Double']
            ].map(([v, label]) => (
              <MenuItem key={String(label)} close={c} label={label as string} check={String(lineHeight ?? null) === String(v)} onClick={() => chain().setLineHeight(v).run()} />
            ))}
            <MenuSep />
            <MenuTitle>Bullets &amp; numbering</MenuTitle>
            <MenuItem close={c} icon={<List size={15} />} label="Bulleted list" kbd="Ctrl+Shift+8" check={editor.isActive('bulletList')} onClick={() => chain().toggleBulletList().run()} />
            <MenuItem close={c} icon={<ListOrdered size={15} />} label="Numbered list" kbd="Ctrl+Shift+7" check={editor.isActive('orderedList')} onClick={() => chain().toggleOrderedList().run()} />
            <MenuItem close={c} icon={<ListChecks size={15} />} label="Checklist" check={editor.isActive('taskList')} onClick={() => chain().toggleTaskList().run()} />
            <MenuSep />
            <MenuItem close={c} icon={<RemoveFormatting size={15} />} label="Clear formatting" kbd="Ctrl+\" onClick={clearFormatting} />
          </>
        )}
      </AppMenu>
      <AppMenu label="Tools">
        {(c) => (
          <>
            {ai && <MenuItem close={c} icon={<SpellCheck size={15} />} label="Spelling and grammar check" onClick={() => writingSuggestions(p.tabId)} />}
            <MenuItem close={c} icon={<Volume2 size={15} />} label="Read aloud" kbd="Ctrl+Alt+R" onClick={p.onReadAloud} />
            <MenuItem close={c} icon={<Mic size={15} />} label="Voice typing" onClick={() => toggleTyping()} />
            <MenuItem close={c} icon={<QuoteIcon size={15} />} label="Citations" onClick={p.onCite} />
          </>
        )}
      </AppMenu>
    </AppMenuBar>
    <div className="toolbar">
      <B title="Undo (Ctrl+Z)" onClick={() => (undoAny(editor), editor.commands.focus())} disabled={!canUndo(editor)}>
        <Undo2 size={18} />
      </B>
      <B title="Redo (Ctrl+Y)" onClick={() => (redoAny(editor), editor.commands.focus())} disabled={!canRedo(editor)}>
        <Redo2 size={18} />
      </B>
      <B title="Print (Ctrl+P)" onClick={p.onPrint}>
        <Printer size={18} />
      </B>
      {ai && (
        <B title="Spelling and grammar check: goes through the whole document and leaves each fix as a comment" onClick={() => writingSuggestions(p.tabId)}>
          <SpellCheck size={18} />
        </B>
      )}
      <MenuButton
        title="Zoom"
        button={() => (
          <button className="size-val tb-zoom" title="Zoom">
            {Math.round(p.zoom * 100)}%
          </button>
        )}
      >
        {(close) => (
          <>
            {[0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((z) => (
              <button key={z} className="menu-item" onClick={() => (p.setZoom(z), close())}>
                {Math.round(z * 100)}%
              </button>
            ))}
          </>
        )}
      </MenuButton>
      <div className="tb-sep" />
      <select className="select" style={{ width: 120 }} value={block} onChange={(e) => setBlock(e.target.value)} title="Text style">
        <option value="p">Normal text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
        <option value="h4">Heading 4</option>
        <option value="quote">Quote</option>
        <option value="code">Code</option>
      </select>
      <div className="tb-sep" />
      <select className="select" style={{ width: 118, fontFamily: font }} value={FONTS.includes(font) ? font : '__other'} onChange={(e) => chain().setFontFamily(e.target.value).run()} title="Font">
        {!FONTS.includes(font) && <option value="__other">{font}</option>}
        {FONTS.map((f) => (
          <option key={f} value={f} style={{ fontFamily: f }}>
            {f}
          </option>
        ))}
      </select>
      <div className="tb-sep" />
      <div className="size-ctl">
        <button className="icon-btn sm" title="Decrease size" onMouseDown={(e) => e.preventDefault()} onClick={() => setSize([...SIZES].reverse().find((s) => s < size) ?? size - 1)}>
          <Minus size={14} />
        </button>
        <MenuButton
          button={() => (
            <button className="size-val" title="Font size">
              {Math.round(size * 10) / 10}
            </button>
          )}
        >
          {(close) => (
            <div style={{ maxHeight: 320, overflowY: 'auto' }}>
              {SIZES.map((s) => (
                <button key={s} className="menu-item" onClick={() => (setSize(s), close())}>
                  {s}
                </button>
              ))}
            </div>
          )}
        </MenuButton>
        <button className="icon-btn sm" title="Increase size" onMouseDown={(e) => e.preventDefault()} onClick={() => setSize(SIZES.find((s) => s > size) ?? size + 1)}>
          <Plus size={14} />
        </button>
      </div>
      <div className="tb-sep" />
      <B on={editor.isActive('bold')} title="Bold (Ctrl+B)" onClick={() => chain().toggleBold().run()}>
        <Bold size={18} />
      </B>
      <B on={editor.isActive('italic')} title="Italic (Ctrl+I)" onClick={() => chain().toggleItalic().run()}>
        <Italic size={18} />
      </B>
      <B on={editor.isActive('underline')} title="Underline (Ctrl+U)" onClick={() => chain().toggleUnderline().run()}>
        <UIcon size={18} />
      </B>
      <ColorPicker title="Text color" icon={<Baseline size={18} />} value={ts.color || null} allowNone noneLabel="Automatic" onChange={(c) => (c ? chain().setColor(c).run() : chain().unsetColor().run())} />
      <ColorPicker
        title="Highlight color"
        icon={<Highlighter size={18} />}
        value={editor.getAttributes('highlight').color || null}
        allowNone
        palette={HIGHLIGHT_SWATCHES}
        preset={{ color: defaultHighlight(), label: 'Default highlight' }}
        onChange={(c) => (c ? chain().setHighlight({ color: c }).run() : chain().unsetHighlight().run())}
      />
      <div className="tb-sep" />
      <B on={editor.isActive('link')} title="Insert link (Ctrl+K)" onClick={p.onLink}>
        <Link2 size={18} />
      </B>
      <B title="Add comment (Ctrl+Alt+M)" onClick={p.onComment}>
        <MessageSquarePlus size={18} />
      </B>
      <B title="Insert image" onClick={p.onImage}>
        <ImagePlus size={18} />
      </B>
      <MenuButton title="Insert table" button={(open) => <button className={`icon-btn ${open ? 'active' : ''}`}><Table2 size={18} /></button>}>
        {(close) => <TableGrid onPick={(r, c) => (chain().insertTable({ rows: r, cols: c, withHeaderRow: true }).run(), close())} />}
      </MenuButton>
      <div className="tb-sep" />
      <MenuButton title="Align" button={(open) => <button className={`icon-btn ${open ? 'active' : ''}`}><AlignIcon size={18} /></button>}>
        {(close) => (
          <div style={{ display: 'flex', gap: 2 }}>
            {(
              [
                ['left', AlignLeft, 'Left (Ctrl+Shift+L)'],
                ['center', AlignCenter, 'Center (Ctrl+Shift+E)'],
                ['right', AlignRight, 'Right (Ctrl+Shift+R)'],
                ['justify', AlignJustify, 'Justify (Ctrl+Shift+J)']
              ] as const
            ).map(([a, Icon, t]) => (
              <button key={a} className={`icon-btn ${align === a ? 'active' : ''}`} title={t} onClick={() => (chain().setTextAlign(a).run(), close())}>
                <Icon size={18} />
              </button>
            ))}
          </div>
        )}
      </MenuButton>
      <MenuButton title="Line & paragraph spacing" button={(open) => <button className={`icon-btn ${open ? 'active' : ''}`}><WrapText size={18} /></button>}>
        {(close) => {
          const cur = editor.getAttributes('paragraph').lineHeight || editor.getAttributes('heading').lineHeight || null;
          const ti = editor.getAttributes('paragraph').textIndent;
          return (
            <>
              <div className="menu-title">Line spacing</div>
              {[
                [null, 'Document default'],
                ['1', 'Single'],
                ['1.15', '1.15'],
                ['1.5', '1.5'],
                ['2', 'Double']
              ].map(([v, label]) => (
                <button key={label} className="menu-item" onClick={() => (chain().setLineHeight(v).run(), close())}>
                  <span style={{ width: 14 }}>{String(cur ?? null) === String(v) ? '✓' : ''}</span> {label}
                </button>
              ))}
              <div className="menu-sep" />
              <div className="menu-title">Indent</div>
              {(
                [
                  [null, 'Document default'],
                  [0, 'None'],
                  [0.5, 'First line 0.5"'],
                  [-0.5, 'Hanging 0.5" (works cited)']
                ] as const
              ).map(([v, label]) => (
                <button key={label} className="menu-item" onClick={() => (chain().setTextIndent(v).run(), close())}>
                  <span style={{ width: 14 }}>{(ti ?? null) === v ? '✓' : ''}</span> {label}
                </button>
              ))}
            </>
          );
        }}
      </MenuButton>
      <B on={editor.isActive('taskList')} title="Checklist" onClick={() => chain().toggleTaskList().run()}>
        <ListChecks size={18} />
      </B>
      <B on={editor.isActive('bulletList')} title="Bulleted list (Ctrl+Shift+8)" onClick={() => chain().toggleBulletList().run()}>
        <List size={18} />
      </B>
      <B on={editor.isActive('orderedList')} title="Numbered list (Ctrl+Shift+7)" onClick={() => chain().toggleOrderedList().run()}>
        <ListOrdered size={18} />
      </B>
      <B title="Decrease indent (Shift+Tab)" onClick={indentLess}>
        <IndentDecrease size={18} />
      </B>
      <B title="Increase indent (Tab)" onClick={indentMore}>
        <IndentIncrease size={18} />
      </B>
      <B title="Clear formatting (Ctrl+\)" onClick={clearFormatting}>
        <RemoveFormatting size={18} />
      </B>

      <div className="tb-spacer" />
      <MenuButton
        title="Editing mode"
        button={() => (
          <button className={`mode-btn ${p.mode === 'suggest' ? 'suggest' : ''}`} title="Editing mode">
            {p.mode === 'suggest' ? <FilePenLine size={16} /> : <PenLine size={16} />}
            {p.mode === 'suggest' ? 'Suggesting' : 'Editing'}
          </button>
        )}
      >
        {(close) => (
          <>
            <button className="menu-item" onClick={() => (p.onMode('edit'), close())}>
              <PenLine size={16} /> Editing <span className="kbd">edit directly</span>
            </button>
            <button className="menu-item" onClick={() => (p.onMode('suggest'), close())}>
              <FilePenLine size={16} /> Suggesting <span className="kbd">edits become suggestions</span>
            </button>
          </>
        )}
      </MenuButton>
      <B title="Find and replace (Ctrl+F)" onClick={p.onFind}>
        <Search size={18} />
      </B>
      {p.handIn}
      <div className="tb-sep" />
      <ToolbarFit />
      <div className="tb-end">
      <button className="btn primary sm" onMouseDown={(e) => e.preventDefault()} onClick={() => p.onSave(false)} title="Save (Ctrl+S)">
        <Save size={16} /> Save
      </button>
      </div>
    </div>
    </>
  );
}

function TableGrid({ onPick }: { onPick(rows: number, cols: number): void }) {
  const [hover, setHover] = useState({ r: 0, c: 0 });
  return (
    <div style={{ padding: 6 }}>
      <div className="table-grid" onMouseLeave={() => setHover({ r: 0, c: 0 })}>
        {Array.from({ length: 8 * 10 }, (_, i) => {
          const r = Math.floor(i / 10) + 1,
            c = (i % 10) + 1;
          return <div key={i} className={`tg-cell ${r <= hover.r && c <= hover.c ? 'on' : ''}`} onMouseEnter={() => setHover({ r, c })} onClick={() => onPick(r, c)} />;
        })}
      </div>
      <div style={{ textAlign: 'center', color: 'var(--text-3)', fontSize: 12, marginTop: 6 }}>{hover.r ? `${hover.r} × ${hover.c}` : 'Insert table'}</div>
    </div>
  );
}

/** Extra controls that appear when the cursor is in a table or an image is selected. */
function ContextBar({ editor }: { editor: Editor }) {
  const chain = () => editor.chain().focus();
  const inTable = editor.isActive('table');
  const img = editor.isActive('image');
  if (!inTable && !img) return null;
  const btn = (title: string, icon: React.ReactNode, fn: () => void, danger = false) => (
    <button className="btn tonal sm" title={title} onMouseDown={(e) => e.preventDefault()} onClick={fn} style={danger ? { color: 'var(--danger)' } : undefined}>
      {icon}
      {title}
    </button>
  );
  if (img) {
    const a = editor.getAttributes('image');
    return (
      <div className="context-bar">
        <span className="tb-label">Image size</span>
        {['25%', '50%', '75%', '100%'].map((w) => (
          <button key={w} className={`btn sm ${a.width === w ? 'primary' : 'tonal'}`} onMouseDown={(e) => e.preventDefault()} onClick={() => chain().updateAttributes('image', { width: w }).run()}>
            {w}
          </button>
        ))}
        <div className="tb-sep" />
        {(['left', 'center', 'right'] as const).map((al) => {
          const Icon = al === 'left' ? AlignLeft : al === 'center' ? AlignCenter : AlignRight;
          return (
            <button key={al} className={`icon-btn sm ${(a.align || 'left') === al ? 'active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => chain().updateAttributes('image', { align: al }).run()}>
              <Icon size={16} />
            </button>
          );
        })}
        <div className="tb-spacer" />
        {btn('Remove', <Trash2 size={14} />, () => chain().deleteSelection().run(), true)}
      </div>
    );
  }
  return (
    <div className="context-bar">
      <span className="tb-label">Table</span>
      {btn('Row above', <ArrowUpToLine size={14} />, () => chain().addRowBefore().run())}
      {btn('Row below', <ArrowDownToLine size={14} />, () => chain().addRowAfter().run())}
      {btn('Column left', <ArrowLeftToLine size={14} />, () => chain().addColumnBefore().run())}
      {btn('Column right', <ArrowRightToLine size={14} />, () => chain().addColumnAfter().run())}
      <div className="tb-sep" />
      {btn('Merge', <TableCellsMerge size={14} />, () => chain().mergeCells().run())}
      {btn('Split', <TableCellsSplit size={14} />, () => chain().splitCell().run())}
      {btn('Header row', <Rows3 size={14} />, () => chain().toggleHeaderRow().run())}
      <div className="tb-spacer" />
      {btn('Delete row', <Rows3 size={14} />, () => chain().deleteRow().run(), true)}
      {btn('Delete column', <Columns3 size={14} />, () => chain().deleteColumn().run(), true)}
      {btn('Delete table', <Trash2 size={14} />, () => chain().deleteTable().run(), true)}
    </div>
  );
}

function FindBar({ editor, mode, onClose }: { editor: Editor; mode: 'find' | 'replace'; onClose(): void }) {
  const [q, setQ] = useState('');
  const [rep, setRep] = useState('');
  const [cs, setCs] = useState(false);
  const [showRep, setShowRep] = useState(mode === 'replace');
  const inputRef = useRef<HTMLInputElement>(null);
  const st = searchKey.getState(editor.state);
  const total = st?.matches.length || 0;
  const idx = st?.index || 0;

  useEffect(() => {
    inputRef.current?.focus();
    const sel = editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' ');
    if (sel && sel.length < 80) setQ(sel);
  }, []);
  useEffect(() => setShowRep((s) => s || mode === 'replace'), [mode]);
  useEffect(() => {
    editor.commands.setSearch(q, cs);
  }, [q, cs]);

  const reveal = (i: number) => {
    const m = searchKey.getState(editor.state)?.matches[i];
    if (!m) return;
    editor.commands.setSearchIndex(i);
    editor.commands.setTextSelection(m);
    editor.commands.scrollIntoView();
    // Keep typing in the find box.
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const step = (d: number) => total && reveal((idx + d + total) % total);
  const replaceOne = () => {
    const m = st?.matches[idx];
    if (!m) return;
    editor.chain().insertContentAt(m, rep).run();
    setTimeout(() => reveal(Math.min(idx, (searchKey.getState(editor.state)?.matches.length || 1) - 1)), 0);
  };
  const replaceAll = () => {
    const ms = [...(st?.matches || [])].reverse();
    if (!ms.length) return;
    let tr = editor.state.tr;
    for (const m of ms) tr = tr.insertText(rep, m.from, m.to);
    editor.view.dispatch(tr);
    toast(`Replaced ${ms.length} match${ms.length > 1 ? 'es' : ''}`, 'success');
  };

  return (
    <div className="find-bar">
      <div className="find-row">
        <Search size={16} color="var(--text-3)" />
        <input
          ref={inputRef}
          placeholder="Find"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
            if (e.key === 'Escape') onClose();
          }}
        />
        <span className="tb-label">{q ? (total ? `${idx + 1} of ${total}` : 'No results') : ''}</span>
        <button className={`icon-btn sm ${cs ? 'active' : ''}`} title="Match case" onClick={() => setCs((c) => !c)} style={{ fontSize: 12, fontWeight: 600 }}>
          Aa
        </button>
        <button className="icon-btn sm" onClick={() => step(-1)} disabled={!total}>
          <ChevronUp size={16} />
        </button>
        <button className="icon-btn sm" onClick={() => step(1)} disabled={!total}>
          <ChevronDown size={16} />
        </button>
        <button className={`icon-btn sm ${showRep ? 'active' : ''}`} title="Replace (Ctrl+H)" onClick={() => setShowRep((s) => !s)}>
          <span style={{ fontSize: 11, fontWeight: 600 }}>A→B</span>
        </button>
        <button className="icon-btn sm" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      {showRep && (
        <div className="find-row">
          <span style={{ width: 16 }} />
          <input placeholder="Replace with" value={rep} onChange={(e) => setRep(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && replaceOne()} />
          <button className="btn sm tonal" onClick={replaceOne} disabled={!total}>
            Replace
          </button>
          <button className="btn sm tonal" onClick={replaceAll} disabled={!total}>
            Replace all
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Standalone HTML used for print, PDF export and .html saving (always light paper).
 * For print and PDF the document is cut into the same pages as on screen, each with its header,
 * footnotes and footer, so the output matches what you see.
 */
/** The HTML with every picture that isn't embedded in it (a data: image) removed, and no srcset. */
function onlyEmbeddedImages(html: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  for (const img of Array.from(t.content.querySelectorAll('img, source'))) {
    const src = (img.getAttribute('src') || '').trim();
    if (img.tagName.toLowerCase() === 'source' || !/^data:image\//i.test(src)) img.remove();
    else img.removeAttribute('srcset');
  }
  return t.innerHTML;
}

function printableHtml(editor: Editor, title: string, forPrint: boolean, meta: DocMeta): string {
  const b = pageBox(meta);
  const D = meta.defaults;
  const name = baseName(title);
  const serializer = DOMSerializer.fromSchema(editor.schema);
  const doc = editor.state.doc;
  /** One page's content: whole blocks, or the part of a paragraph split across pages that falls on this page. */
  const rangeHtml = (from: number, to: number) => {
    const wrap = document.createElement('div');
    wrap.appendChild(serializer.serializeFragment(doc.slice(from, to).content));
    const $from = doc.resolve(from);
    if ($from.depth > 0) {
      // Carried over from the page before: no first-line indent or space above, and a numbered list keeps counting.
      const first = wrap.querySelector('p, pre, blockquote > p, li > p') as HTMLElement | null;
      if (first) first.style.textIndent = '0';
      const top = wrap.firstElementChild as HTMLElement | null;
      if (top) top.style.marginTop = '0';
      const list = $from.node(1);
      if (list.type.name === 'orderedList' && top?.tagName === 'OL') top.setAttribute('start', String((list.attrs.start || 1) + $from.index(1)));
    }
    if (doc.resolve(to).depth > 0) {
      // Continued on the next page: a justified paragraph stays justified to its last line here.
      const ps = wrap.querySelectorAll('p, pre');
      const last = ps[ps.length - 1] as HTMLElement | undefined;
      if (last && /justify/.test(last.getAttribute('style') || '')) last.style.textAlignLast = 'justify';
      const top = wrap.lastElementChild as HTMLElement | null;
      if (top) top.style.marginBottom = '0';
    }
    return inlineMathSvgs(wrap.innerHTML);
  };
  const esc = (s: string) => escapeHtml(s);
  const notesBlock = (notes: { n: number; text: string }[]) =>
    notes.length ? `<div class="notes"><div class="notes-rule"></div>${notes.map((n) => `<div class="note"><sup>${n.n}</sup> ${esc(n.text)}</div>`).join('')}</div>` : '';
  const paged = forPrint && !meta.pageless;
  let body = '';
  if (paged) {
    const groups = pageGroups(editor.state);
    const start = meta.pageNumberStart || 1;
    const total = groups.length + start - 1;
    const input = { meta, title: name, author: setting<string>('user.name') };
    body = groups
      .map((g, i) => {
        const head = hfHtml(hfFor(meta, 'header', i), i + start, total, input);
        const foot = hfHtml(hfFor(meta, 'footer', i), i + start, total, input);
        return `<section class="page">${head ? `<div class="hf head">${head}</div>` : ''}<div class="content">${rangeHtml(g.from, g.to)}</div>${notesBlock(g.notes)}${foot ? `<div class="hf foot">${foot}</div>` : ''}</section>`;
      })
      .join('');
  } else {
    const notes = footnotesOf(editor.state.doc).map(({ n, text }) => ({ n, text }));
    body = `<div class="content">${inlineMathSvgs(editor.getHTML())}</div>${notes.length ? `<h3>Notes</h3>${notesBlock(notes)}` : ''}`;
  }
  // Print and PDF: only pictures inside the document (data:) go to the print page, which loads nothing else. A picture
  // linked from the web isn't shown in the editor either (Kea's window doesn't load web pictures), so it's left out.
  if (forPrint) body = dropLightText(onlyEmbeddedImages(body));
  const embedded = btoa(unescape(encodeURIComponent(JSON.stringify(meta))));
  const pageW = (meta.page.landscape ? meta.page.height : meta.page.width).toFixed(3);
  const pageH = (meta.page.landscape ? meta.page.width : meta.page.height).toFixed(3);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(name)}</title>
${forPrint ? '' : `<meta name="kea-doc" content="${embedded}">`}
<style>
${paged ? `@page { size: ${pageW}in ${pageH}in; margin: 0; }` : forPrint ? `@page { size: ${pageW}in ${pageH}in; margin: ${meta.page.margins.top}in ${meta.page.margins.right}in ${meta.page.margins.bottom}in ${meta.page.margins.left}in; }` : ''}
:root { --doc-font: '${D.font}', Arial, sans-serif; --doc-size: ${D.sizePt}pt; --doc-lh: ${cssLineHeight(D.lineHeight)}; --doc-after: ${D.spaceAfterPt}pt; --doc-first: ${D.firstLineIn}in; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: var(--doc-font); font-size: var(--doc-size); line-height: var(--doc-lh); color: #202124; counter-reset: fn; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
${paged ? '' : forPrint ? '' : 'body { max-width: 6.5in; margin: 1in auto; padding: 0 24px; }'}
.page { position: relative; width: ${b.w}px; height: ${b.h}px; padding: ${b.mt}px ${b.mr}px ${b.mb}px ${b.ml}px; box-sizing: border-box; overflow: hidden; break-after: page; page-break-after: always; }
.page:last-child { break-after: auto; page-break-after: auto; }
.hf { position: absolute; left: ${b.ml}px; right: ${b.mr}px; display: grid; grid-template-columns: 1fr auto 1fr; font-size: var(--doc-size); white-space: pre; }
.hf.head { top: ${b.hd}px; }
.hf.foot { bottom: ${b.fd}px; }
.hf .hf-c { text-align: center; } .hf .hf-r { text-align: right; }
.notes { position: absolute; left: ${b.ml}px; right: ${b.mr}px; bottom: ${b.mb}px; font-size: 10pt; line-height: 1.25; }
.notes-rule { width: 2in; border-top: 1px solid #5f6368; margin: 0 0 4px; }
.note sup { font-size: 0.75em; }
.fn-ref { font-size: 0.75em; line-height: 0; }
.fn-ref::after { counter-increment: fn; content: counter(fn); }
p { margin: 0 0 var(--doc-after); min-height: 1em; line-height: calc(var(--lh, ${D.lineHeight}) * 1.15); }
.content > p { text-indent: var(--doc-first); }
h1, h2, h3, h4 { line-height: calc(var(--lh, 1.08) * 1.15); text-indent: 0; }
h1 { font-size: 20pt; font-weight: 400; margin: 18pt 0 6pt; }
h2 { font-size: 16pt; font-weight: 400; margin: 16pt 0 6pt; }
h3 { font-size: 14pt; font-weight: 400; color: #434343; margin: 14pt 0 4pt; }
h4 { font-size: 12pt; font-weight: 700; color: #434343; margin: 12pt 0 4pt; }
.content > :first-child { margin-top: 0; }
ul, ol { margin: 0 0 var(--doc-after); padding-left: 24pt; }
li > p { margin: 0 0 2pt; text-indent: 0; }
ul[data-type="taskList"] { list-style: none; padding-left: 4pt; }
ul[data-type="taskList"] li { display: flex; gap: 6pt; }
ul[data-type="taskList"] li > label { flex: 0 0 auto; }
blockquote { border-left: 3px solid #dadce0; margin: 0 0 6pt; padding-left: 12pt; color: #5f6368; }
pre { background: #f1f3f4; padding: 8pt 10pt; border-radius: 4pt; font-family: Consolas, 'Courier New', monospace; font-size: 10pt; white-space: pre-wrap; }
code { font-family: Consolas, 'Courier New', monospace; background: #f1f3f4; padding: 0 2pt; border-radius: 2pt; }
table { border-collapse: collapse; width: 100%; margin: 0 0 8pt; }
td, th { border: 1px solid #c4c7c5; padding: 4pt 6pt; vertical-align: top; }
th { background: #f1f3f4; font-weight: 600; text-align: left; }
td p, th p { margin: 0; text-indent: 0; }
img { max-width: 100%; height: auto; display: block; }
img[data-align="center"] { margin-left: auto; margin-right: auto; }
img[data-align="right"] { margin-left: auto; }
hr { border: none; border-top: 1px solid #c4c7c5; margin: 10pt 0; }
a { color: #1155cc; }
.page-break { ${paged ? 'display: none;' : 'break-after: page; page-break-after: always; height: 0;'} }
.bibliography, .toc { text-indent: 0; }
.cmt { background: none; }
ins.sg-ins { color: #137333; text-decoration: underline; }
.gr-err { text-decoration: none; }
.math { display: inline-block; vertical-align: middle; }
.math.display { display: block; text-align: center; margin: 4pt 0; }
.math svg { vertical-align: middle; }
del.sg-del { color: #a50e0e; text-decoration: line-through; }
.bib-title { text-align: center; margin: 0; ${meta.citationStyle === 'apa' ? 'font-weight: 700;' : ''} }
.bib-entry { padding-left: 0.5in; text-indent: -0.5in; margin: 0; overflow-wrap: anywhere; }
.bib-empty, .toc-empty { display: none; }
.toc-title { font-weight: 700; margin: 0 0 6pt; }
.toc-entry { display: flex; align-items: baseline; gap: 4px; margin: 0 0 2pt; }
.toc-dots { flex: 1; border-bottom: 1px dotted #5f6368; transform: translateY(-3px); }
mark { color: inherit; }
mark[data-ink='light'], mark[data-ink='light'] * { color: #fff !important; }
</style></head><body>${body}</body></html>`;
}

/**
 * A reply to one of the AI's comments goes to the AI in this document's chat: it answers in the same thread and,
 * when the reply asks for a change, makes that small fix in the passage (as a suggestion when suggesting is on).
 */
function askAboutComment(tabId: string, t: CommentThread, quote: string, text: string) {
  if (chatOf(tabId).busy) {
    toast('The AI is still working on this document. Reply again when it’s done.');
    return;
  }
  const thread = [`You (the AI): ${t.text}`, ...t.replies.map((r) => `${r.author}: ${r.text}`)].join('\n');
  ask(
    tabId,
    [
      `I replied to a comment in the document (comment id ${t.id}).`,
      `The passage: "${quote.slice(0, 600)}"`,
      `The thread so far:\n${thread}\nMe: ${text}`,
      `Answer me in that comment's thread with reply_to_comment (id ${t.id}). If I asked for a change, make just that change to this passage (keep everything else as it is), then say in the thread what you changed. Keep it short.`
    ].join('\n\n'),
    { quiet: true, feature: 'sidebar:comment-reply' }
  );
  toast('Sent to the AI. Its answer comes in the comment thread.');
}
