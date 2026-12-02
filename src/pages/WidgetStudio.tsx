import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Terminal, Code, Eye, RefreshCw, Save, AlertCircle, AlertTriangle, Check, Settings, Plus, Trash2, Download, Upload, History, RotateCcw, X, Paperclip, Camera, Sliders, Loader2, Wrench, Lightbulb, MoreHorizontal, Eraser, Share2, ShieldCheck, Archive, ArchiveRestore, ExternalLink } from 'lucide-react';
import { toBlob, toPng } from 'html-to-image';
import { loadCustomWidgets, getWidgetDomains, useWidgetRegistry, widgetRegistry } from '../widgetRegistry';
import type { ArchiveMarker, ConfigField } from '../widgetRegistry';
import { archiveNote } from '../archive';
import { useScript } from '../hooks/useScript';
import { LinkStateContext, useLinkState, WidgetInstanceContext } from '../hooks/useLinkState';
import { createLinkStateStore } from '../linkState';
import { pastedFiles, useChatUploads } from '../hooks/useChatUploads';
import { BaseWidget } from '../components/BaseWidget';
import { CodeEditor } from '../components/CodeEditor';
import { AttachmentChip, SentAttachments } from '../components/AttachmentChip';
import { ThinkingDisclosure } from '../components/ThinkingDisclosure';
import { SendStopButton } from '../components/SendStopButton';
import { DraftBar, ShareDialog, type DraftMode } from '../components/sharing';
import type { Level, PublishState } from '../sharing';
import { archiveWidget, certifyWidget, discardWidgetDraft, fetchWidgetDraft, isStudioBackLinkAllowed, publishWidget, restoreWidget } from '../api';
import { WidgetDiagnostics } from '../components/WidgetDiagnostics';
import type { RuntimeStatus } from '../components/WidgetDiagnostics';
import { RuntimeRecorder, formatRuntimeEntry } from '../widgetRuntime';
import type { RuntimeEntry } from '../widgetRuntime';
import { lintWidget, formatLintFinding } from '../widgetLint';
import { schemaFromJson, sampleRows } from '../widgetDataSource';
import { ExecuteActionPropInjector } from '../contexts/ActionContext';
import { useDashboardStore } from '../store/dashboardStore';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import { DarkChatImage } from '../components/ChatImage';
import { withBrandColors } from '../brand';
import { loadFontsNamedIn } from '../fonts';
import { PagePreview } from '../components/PagePreview';
import { PAGE_WIDTHS, standInLink, usePreviewApp, type PageWidth } from '../components/pagePreviewApp';
import remarkGfm from 'remark-gfm';
import { seedPrompt, type StudioLink } from '../studioLink';

const DARK_CHAT_MARKDOWN: Components = { img: DarkChatImage };

interface WidgetStudioProps {
    editWidgetId?: string | null;
    cloneWidgetId?: string | null;
    /** A link from another app asking for a widget over one asset (src/studioLink.ts). */
    seed?: StudioLink | null;
    onClose?: () => void;
}

class WidgetErrorBoundary extends React.Component<
    {
        children: React.ReactNode;
        /** Change this to give new code a clean slate. See componentDidUpdate. */
        resetKey?: unknown;
        onReset?: () => void;
        onError?: (error: Error) => void;
    },
    { hasError: boolean; error: Error | null }
> {
    constructor(props: any) {
        super(props);
        this.state = { hasError: false, error: null };
    }

    static getDerivedStateFromError(error: Error) {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        console.error('Widget preview error:', error, errorInfo);
        this.props.onError?.(error);
    }

    /**
     * A boundary that has caught something goes on showing it forever — new
     * children don't clear it. That made a fixed widget indistinguishable from an
     * ignored request: the agent repaired the code, it compiled, and the pane kept
     * rendering the old crash. Recompiling produces a new component function, so
     * the component identity is the signal that this error belongs to code that
     * no longer exists.
     */
    componentDidUpdate(prev: { resetKey?: unknown }) {
        if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
            this.setState({ hasError: false, error: null });
        }
    }

    render() {
        if (this.state.hasError) {
            return (
                <div className="w-full h-full p-6 flex flex-col items-center justify-center bg-rose-50 border-4 border-dashed border-rose-200 text-center">
                    <AlertCircle className="text-rose-500 mb-4" size={48} />
                    <h3 className="text-lg font-bold text-rose-800 mb-2">Build Succeeded, Render Failed</h3>
                    <p className="text-sm text-rose-600 mb-4 max-w-md">The widget code compiled successfully but crashed when React tried to render it.</p>
                    <pre className="text-xs text-left bg-white p-4 rounded-lg shadow-inner border border-rose-100 text-rose-900 max-w-lg w-full overflow-x-auto whitespace-pre-wrap">
                        {this.state.error?.message}
                    </pre>
                    <button
                        onClick={() => {
                            this.setState({ hasError: false, error: null });
                            this.props.onReset?.();
                        }}
                        className="mt-6 px-4 py-2 bg-rose-600 text-white rounded-md hover:bg-rose-700 font-medium text-sm transition-colors"
                    >
                        Try Again
                    </button>
                </div>
            );
        }

        return this.props.children;
    }
}

const studioSessionKey = () => 'sc_widget_studio_session';

/** Where the widget open in the studio stands, for the person editing it. */
interface WidgetStanding {
    state: PublishState;
    access: Level;
    publishedVersion: number | null;
    /** Whether the latest published version is certified. */
    certified: boolean;
    /** Set while the widget is archived: out of the library, still rendering where it is placed. */
    archived: ArchiveMarker | null;
}

const DEFAULT_WIDGET_CODE = "export default function MyWidget() {\n  return (\n    <div className=\"p-4 bg-white rounded-lg shadow h-full flex items-center justify-center\">\n      <h3 className=\"text-xl font-bold text-slate-800\">Hello Widget</h3>\n    </div>\n  );\n}";

/**
 * The editor's contents as they were just before something replaced them.
 *
 * Agent turns are why this exists. A reply that swapped a working widget for a
 * fragment used to be unrecoverable in the studio, and people were re-publishing
 * older versions from the admin panel to get their work back. Everything that
 * writes the editor programmatically leaves one of these behind first.
 */
type CodeCheckpoint = {
    id: string;
    code: string;
    /** What was about to happen, phrased so the row reads as a place to return to. */
    label: string;
    at: number;
};

// sessionStorage gives the whole origin a few megabytes and the studio session
// shares it with the rest of the app, so history is bounded by size as well as
// count. Oldest snapshots go first; the newest is the one someone is reaching for.
const MAX_CHECKPOINTS = 25;
const MAX_HISTORY_CHARS = 600_000;
// One snapshot per burst of typing rather than one per keystroke.
const MANUAL_CHECKPOINT_GAP_MS = 60_000;
const MANUAL_EDIT_LABEL = "Before manual edits";

const trimHistory = (list: CodeCheckpoint[]): CodeCheckpoint[] => {
    const kept: CodeCheckpoint[] = [];
    let chars = 0;
    for (const entry of list.slice(0, MAX_CHECKPOINTS)) {
        chars += entry.code.length;
        // Never drop the newest, however big it is — with nothing kept there is
        // nothing to restore, which is the situation this whole feature exists for.
        if (kept.length && chars > MAX_HISTORY_CHARS) break;
        kept.push(entry);
    }
    return kept;
};

const countLines = (code: string) => (code || "").split("\n").filter(l => l.trim()).length;

const relativeTime = (at: number) => {
    const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (seconds < 60) return 'just now';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return new Date(at).toLocaleDateString();
};

type PublishedVersion = { version: number; name: string; created_by: string; timestamp: string; lines: number };

/**
 * One step of a planned generation, as the server reports it while it works.
 *
 * A request that asks for several things is broken into steps and applied one at a
 * time, so the studio shows the plan and ticks it off. `skipped` means the run ran
 * out of time or was stopped before reaching that step — the steps before it are
 * still applied.
 */
type GenerationStage = {
    title: string;
    detail?: string;
    status?: 'running' | 'done' | 'failed' | 'skipped';
    note?: string;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * One turn in the studio's chat.
 *
 * `thinking` is the account the server gives of what it decided while it worked
 * — the plan it made, a rewrite it refused, a step it ran out of time for. It is
 * not the model's reasoning, which these models keep to themselves; it is the
 * decisions taken around them, which is the part worth reading.
 */
type StudioMessage = {
    role: 'user' | 'assistant' | 'system';
    content: string;
    thinking?: string;
    /** Questions the agent wants answered before it spends a generation. */
    questions?: string[];
    /** What the review would do next, as prompts a click away. */
    suggestions?: StudioSuggestion[];
    attachments?: { id: string; filename: string; kind: string }[];
    /** A Genie question waiting for the author's OK before the turn carries on. */
    genieRequest?: GenieHold;
};

/**
 * A Genie question the agent asked to send, shown on an approval card.
 *
 * Carries the turn it paused, because a button re-sends exactly that request: by
 * the time anyone clicks, the composer may hold something else entirely.
 */
type GenieHold = {
    question: string;
    /** The agent's one line on what the answer decides. */
    reason: string;
    prompt: string;
    /** How many non-system messages went with the paused turn as its history. */
    historyLength: number;
    attachmentIds: string[];
    errorLog: string | null;
};

/** One follow-up the review offered: a defect it left, or an improvement.
 *
 *  `prompt` is written as an instruction to the agent rather than a description,
 *  because clicking one puts it in the message box for the user to send or edit.
 */
type StudioSuggestion = {
    kind: 'fix' | 'idea';
    label: string;
    prompt: string;
};

/**
 * A turn as the user should read it.
 *
 * The server marks a question set with an HTML comment so it can recognise one in
 * the history it gets back, and that has to survive in `content` for the round
 * trip — but a comment is only invisible in HTML, and this is markdown rendered
 * without raw-HTML support, so it was being printed to the user verbatim. Strip
 * it here, at the last possible moment, rather than from the stored message.
 */
const displayText = (content: string) => content.replace(/<!--[\s\S]*?-->/g, '').trim();

/** What a settled generation or review turn came back with. */
type JobResult = {
    /** Absent when nothing was applied — a review that found nothing, or a
     *  question asked instead of an answer. The editor keeps what it has. */
    code?: string | null;
    explanation?: string;
    questions?: string[];
    suggestions?: StudioSuggestion[];
    settings?: Record<string, unknown>;
    genie_request?: { question?: string; reason?: string };
};

type GenerateOptions = {
    allowClarify?: boolean;
    overridePrompt?: string;
    /** Which kind of failure we're asking it to fix. Compiling, rendering and
     *  running fail for different reasons, and telling the model "compile error"
     *  about a crash sends it looking at the syntax of code that parsed fine. */
    errorKind?: 'compile' | 'render' | 'runtime';
    /** The preview as it rendered, for a fix of something the user can see. */
    screenshot?: string;
};

// How many times the studio will ask the agent to fix what went wrong when its
// own code ran. Lower than the compile budget: a runtime failure is often the
// data rather than the code, and each attempt is a full generation.
const MAX_RUNTIME_RETRIES = 2;

// A PNG of a large widget can run to megabytes, and it is sent with every
// review; past this it is left off rather than slowing the request.
const MAX_SCREENSHOT_CHARS = 3_000_000;

// html-to-image inlines every <img> by fetching it, and one it can't fetch fails
// the whole capture. Under the CSP that is any off-site image (connect-src
// doesn't list it), so those are drawn as this transparent pixel instead.
const CAPTURE_IMAGE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

// Studio preferences, per person and per browser rather than per deployment:
// whether to review after a change is a working style, not something an admin
// should decide for everyone (and app_settings is deployment-global by design).
const AGENT_PREFS_KEY = "sc_widget_studio_agent_prefs";

type GeniePermission = 'ask' | 'always' | 'off';

const GENIE_PERMISSIONS: { value: GeniePermission; label: string }[] = [
    { value: 'ask', label: 'Ask each time' },
    { value: 'always', label: 'Always allow' },
    { value: 'off', label: 'Off' },
];

type AgentPrefs = { reviewAfterChange: boolean; askQuestions: boolean; geniePermission: GeniePermission };

const DEFAULT_AGENT_PREFS: AgentPrefs = {
    // Off: it is another model call after the work has already finished, and the
    // wait is the cost people notice most.
    reviewAfterChange: false,
    askQuestions: true,
    geniePermission: 'ask',
};

const readAgentPrefs = (): AgentPrefs => {
    try {
        const stored = localStorage.getItem(AGENT_PREFS_KEY);
        if (!stored) return DEFAULT_AGENT_PREFS;
        const prefs: AgentPrefs = { ...DEFAULT_AGENT_PREFS, ...JSON.parse(stored) };
        // Anything else reads as "ask", as on the server: a value nobody chose
        // must not send Genie a question nobody saw.
        if (!GENIE_PERMISSIONS.some(option => option.value === prefs.geniePermission)) {
            prefs.geniePermission = 'ask';
        }
        return prefs;
    } catch {
        return DEFAULT_AGENT_PREFS;
    }
};

/** A Genie question waiting for the author: what would be sent, why, and the three answers. */
const GenieApproval: React.FC<{
    held: GenieHold;
    /** Absent once the turn can no longer be answered. */
    onDecide?: (held: GenieHold, choice: 'once' | 'always' | 'decline') => void;
}> = ({ held, onDecide }) => (
    <div className="mt-2.5 rounded-md border border-sky-500/40 bg-sky-500/10 p-2.5">
        <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-sky-300 mb-1">
            <ShieldCheck size={12} />
            Ask Genie?
        </p>
        <p className="text-sm text-slate-100">{held.question}</p>
        {held.reason && (
            <p className="mt-1 text-xs text-slate-300">
                <span className="text-slate-400">Why: </span>{held.reason}
            </p>
        )}
        {onDecide && (
            <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                    onClick={() => onDecide(held, 'once')}
                    className="px-2.5 py-1 text-xs font-medium rounded-md bg-indigo-600 hover:bg-indigo-500 text-white transition-colors"
                >
                    Allow once
                </button>
                <button
                    onClick={() => onDecide(held, 'always')}
                    className="px-2.5 py-1 text-xs font-medium rounded-md bg-slate-600 hover:bg-slate-500 text-slate-100 transition-colors"
                >
                    Always allow
                </button>
                <button
                    onClick={() => onDecide(held, 'decline')}
                    className="px-2.5 py-1 text-xs font-medium rounded-md bg-slate-600 hover:bg-slate-500 text-slate-100 transition-colors"
                >
                    Continue without Genie
                </button>
            </div>
        )}
    </div>
);

/** The state of one planned step, at a glance. */
const StageMark: React.FC<{ status?: GenerationStage['status'] }> = ({ status }) => {
    if (status === 'done') return <Check size={12} className="mt-0.5 text-emerald-400 shrink-0" />;
    if (status === 'running') return <RefreshCw size={12} className="mt-0.5 text-indigo-400 animate-spin shrink-0" />;
    if (status === 'failed') return <AlertTriangle size={12} className="mt-0.5 text-amber-400 shrink-0" />;
    return <span className="mt-0.5 w-3 shrink-0 text-center text-slate-600">·</span>;
};

/**
 * Somewhere to go back to, in two parts: snapshots from this studio session, and
 * the versions already published to the widget library.
 *
 * Restoring only ever loads code into the editor — it publishes nothing and
 * touches no settings — so an accidental restore is itself just another
 * checkpoint away from being undone.
 */
const CodeHistoryPanel: React.FC<{
    checkpoints: CodeCheckpoint[];
    currentCode: string;
    widgetId: string | null;
    onRestore: (code: string, description: string) => void;
    onClose: () => void;
}> = ({ checkpoints, currentCode, widgetId, onRestore, onClose }) => {
    // null means "not fetched yet", which is what renders the spinner. Deriving the
    // loading state from the data avoids a third state variable that has to be kept
    // in step with the other two.
    const [published, setPublished] = useState<PublishedVersion[] | null>(null);
    const [publishedError, setPublishedError] = useState<string | null>(null);
    const [expanded, setExpanded] = useState<string | null>(null);
    const [busyVersion, setBusyVersion] = useState<number | null>(null);
    const currentLines = countLines(currentCode);

    const loadPublished = React.useCallback(async () => {
        if (!widgetId) return;
        try {
            const res = await fetch(`/api/widgets/history?widget_id=${encodeURIComponent(widgetId)}`);
            if (!res.ok) {
                let detail = res.statusText;
                try { detail = (await res.json()).detail || detail; } catch { /* non-JSON body */ }
                throw new Error(`${detail} (HTTP ${res.status})`);
            }
            const data = await res.json();
            setPublished(data.history || []);
            setPublishedError(null);
        } catch (e) {
            setPublished([]);
            setPublishedError(errorText(e));
        }
    }, [widgetId]);

    useEffect(() => { loadPublished(); }, [loadPublished]);

    const retryPublished = () => {
        setPublished(null);
        setPublishedError(null);
        loadPublished();
    };

    const restorePublished = async (entry: PublishedVersion) => {
        setBusyVersion(entry.version);
        setPublishedError(null);
        try {
            const res = await fetch(`/api/widgets/version?widget_id=${encodeURIComponent(widgetId!)}&version=${entry.version}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || `${res.statusText} (HTTP ${res.status})`);
            const code = data.widget?.tsx_code;
            if (!code || !code.trim()) throw new Error('That version has no code stored.');
            onRestore(code, `published v${entry.version}`);
        } catch (e) {
            setPublishedError(errorText(e));
        } finally {
            setBusyVersion(null);
        }
    };

    const LineCount: React.FC<{ lines: number }> = ({ lines }) => {
        const delta = lines - currentLines;
        return (
            <span className="text-slate-500">
                {lines} lines
                {delta !== 0 && (
                    <span className={delta < 0 ? 'text-amber-400' : 'text-emerald-400'}>
                        {' '}({delta > 0 ? '+' : ''}{delta} vs now)
                    </span>
                )}
            </span>
        );
    };

    const Row: React.FC<{
        rowKey: string; title: string; subtitle: string; lines: number; code?: string;
        onRestoreClick: () => void; busy?: boolean;
    }> = ({ rowKey, title, subtitle, lines, code, onRestoreClick, busy }) => (
        <div className="border border-slate-700 rounded-lg bg-slate-800/60 overflow-hidden">
            <div className="p-3">
                <div className="text-sm text-slate-200 font-medium break-words">{title}</div>
                <div className="mt-0.5 text-xs flex flex-wrap items-center gap-x-2">
                    <span className="text-slate-400">{subtitle}</span>
                    <LineCount lines={lines} />
                </div>
                <div className="mt-2 flex items-center gap-2">
                    <button
                        onClick={onRestoreClick}
                        disabled={busy}
                        className="px-2.5 py-1 text-xs font-medium rounded-md bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5"
                    >
                        {busy ? <RefreshCw size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                        Restore
                    </button>
                    {code !== undefined && (
                        <button
                            onClick={() => setExpanded(expanded === rowKey ? null : rowKey)}
                            className="px-2.5 py-1 text-xs rounded-md text-slate-300 bg-slate-700 hover:bg-slate-600 transition-colors"
                        >
                            {expanded === rowKey ? 'Hide code' : 'View code'}
                        </button>
                    )}
                </div>
            </div>
            {code !== undefined && expanded === rowKey && (
                <CodeEditor className="h-64 border-t border-slate-700 bg-[#1e1e1e]" language="tsx" value={code} ariaLabel={`${title} source`} />
            )}
        </div>
    );

    return (
        <div className="absolute inset-y-0 right-0 w-[26rem] max-w-full bg-slate-900 border-l border-slate-700 shadow-2xl flex flex-col z-20">
            <div className="p-4 border-b border-slate-700 flex items-start justify-between gap-2">
                <div>
                    <div className="flex items-center gap-2 text-slate-100 font-semibold">
                        <History size={16} className="text-indigo-400" />
                        History
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                        Restores code into the editor only. Settings stay as they are, and nothing is published until you say so.
                    </p>
                </div>
                <button onClick={onClose} aria-label="Close history" className="p-1 text-slate-400 hover:text-slate-200 rounded-md hover:bg-slate-800 transition-colors">
                    <X size={16} />
                </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5">
                <div className="text-xs text-slate-400 flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">Now</span>
                    {currentLines} lines in the editor
                </div>

                <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">This session</h3>
                    {checkpoints.length === 0 ? (
                        <p className="text-xs text-slate-500">
                            No snapshots yet. One is taken automatically before the agent or an import changes your code.
                        </p>
                    ) : (
                        <div className="space-y-2">
                            {checkpoints.map(entry => (
                                <Row
                                    key={entry.id}
                                    rowKey={entry.id}
                                    title={entry.label}
                                    subtitle={relativeTime(entry.at)}
                                    lines={countLines(entry.code)}
                                    code={entry.code}
                                    onRestoreClick={() => onRestore(entry.code, `the version from ${relativeTime(entry.at)}`)}
                                />
                            ))}
                        </div>
                    )}
                </div>

                <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Published versions</h3>
                    {!widgetId ? (
                        <p className="text-xs text-slate-500">
                            This widget hasn't been published yet, so there are no saved versions to go back to.
                        </p>
                    ) : published === null ? (
                        <p className="text-xs text-slate-500 flex items-center gap-2"><RefreshCw size={12} className="animate-spin" /> Loading…</p>
                    ) : (
                        <div className="space-y-2">
                            {publishedError && (
                                <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 rounded-md p-2 flex items-start justify-between gap-2">
                                    <span className="break-words">{publishedError}</span>
                                    <button onClick={retryPublished} className="shrink-0 underline hover:text-rose-200">Retry</button>
                                </div>
                            )}
                            {published.length === 0 && !publishedError && (
                                <p className="text-xs text-slate-500">No saved versions found.</p>
                            )}
                            {published.map(entry => (
                                <Row
                                    key={entry.version}
                                    rowKey={`v${entry.version}`}
                                    title={`v${entry.version} — ${entry.name}`}
                                    subtitle={`${entry.created_by || 'unknown'} · ${entry.timestamp ? new Date(entry.timestamp).toLocaleString() : ''}`}
                                    lines={entry.lines ?? 0}
                                    onRestoreClick={() => restorePublished(entry)}
                                    busy={busyVersion === entry.version}
                                />
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

// The settings the agent is allowed to propose. Same key names as the
// `widget-meta` block described in server/routes/agent_instructions.md.
type LayoutKind = 'card' | 'page';
// A new widget's first request asking for one of these is built as a page.
const LOOKS_LIKE_PAGE = /\b(?:landing|home|welcome|start|front|cover|splash|title|intro(?:duction)?)\s+page\b|\bhub\b|\bfull[- ]?(?:screen|page|tab)\b|\bwhole tab\b|\bpage tab\b/i;

const BASIC_SETTING_KEYS = ['name', 'description', 'helpText', 'category', 'domain', 'defaultW', 'defaultH', 'isExecutable'];
const SETTING_KEYS = [...BASIC_SETTING_KEYS, 'configurationMode', 'configSchema'];
const DEFAULT_WIDGET_NAME = "New Custom Widget";

// A widget with a data source offers it on its gear as `dataSource`, which placed
// copies may already have overridden. A saved widget's schema carries that field,
// so it is added only when missing; adding it on every save stacked duplicates.
const DATA_SOURCE_FIELD: ConfigField = { key: 'dataSource', label: 'Data Source', type: 'textarea' };
const withDataSourceField = (schema: ConfigField[]): ConfigField[] =>
    schema.some(f => f.key === DATA_SOURCE_FIELD.key) ? schema : [DATA_SOURCE_FIELD, ...schema];

// Basic skeleton for the page
export const WidgetStudio: React.FC<WidgetStudioProps> = ({ editWidgetId, cloneWidgetId, seed, onClose }) => {
    // Helper to genericize session storage retrieval
    const getSessionState = () => {
        const stored = sessionStorage.getItem(studioSessionKey());
        if (stored) {
            try { return JSON.parse(stored); } catch (e) { console.error("Could not parse widget studio session.", e); }
        }
        return null;
    };

    const sessionState = getSessionState();
    const { username } = useDashboardStore();

    const [messages, setMessages] = useState<StudioMessage[]>(sessionState?.messages || [{
        role: 'assistant',
        content: "Welcome to the Widget Studio! Briefly describe the widget you want to build."
    }]);

    // A link from another app (src/studioLink.ts) puts its request in the box. It is
    // never sent for the person: they read it, change it if they like, and press send.
    const [prompt, setPrompt] = useState(seed ? seedPrompt(seed) : sessionState?.prompt || "");
    const composerRef = useRef<HTMLTextAreaElement>(null);
    // Set when text is placed in the composer on the user's behalf, so the caret
    // follows it there without hijacking the cursor during ordinary typing.
    const focusComposerRef = useRef(!!seed);
    const [isGenerating, setIsGenerating] = useState(false);
    // Seconds spent on the request in flight. A big widget takes minutes, and a
    // spinner with no clock on it is indistinguishable from a hang.
    const [elapsed, setElapsed] = useState(0);
    // The plan for a big request, if the server decided to work in steps. Ticks
    // over as each step lands, so a multi-minute generation shows what it is doing
    // instead of one spinner.
    const [stages, setStages] = useState<GenerationStage[]>([]);
    // What the run in flight has decided so far. Shown live, then attached to the
    // answer it belongs to so it can be read back afterwards.
    const [liveThinking, setLiveThinking] = useState<string[]>([]);
    const [stopping, setStopping] = useState(false);
    const [agentPrefs, setAgentPrefs] = useState<AgentPrefs>(readAgentPrefs);
    const [showAgentPrefs, setShowAgentPrefs] = useState(false);
    const [isCapturing, setIsCapturing] = useState(false);
    const attachInputRef = useRef<HTMLInputElement>(null);
    const [isSaving, setIsSaving] = useState(false);
    // Outcome of the last save, shown inline and briefly. Saving keeps you on the
    // page now, so this replaced an alert — see handleSave.
    const [saveNotice, setSaveNotice] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
    const [code, setCode] = useState<string>(sessionState?.code || DEFAULT_WIDGET_CODE);
    const [checkpoints, setCheckpoints] = useState<CodeCheckpoint[]>(sessionState?.checkpoints || []);
    const [showHistory, setShowHistory] = useState(false);
    // Where the widget open for editing stands, from `/custom/{id}/draft`. Null
    // for a widget not saved yet.
    const [standing, setStanding] = useState<WidgetStanding | null>(null);
    // Published shows what people it's shared with see, read-only, beside the
    // draft. It holds only while the code it was chosen over is unchanged: an edit
    // or an agent turn is work on the draft, so the draft is what to show.
    const [publishedOver, setPublishedOver] = useState<string | null>(null);
    const studioMode: DraftMode = publishedOver !== null && publishedOver === code ? 'published' : 'draft';
    const setStudioMode = (mode: DraftMode) => setPublishedOver(mode === 'published' ? code : null);
    const [isPublishingDraft, setIsPublishingDraft] = useState(false);
    const [showShare, setShowShare] = useState(false);
    const [showWidgetMenu, setShowWidgetMenu] = useState(false);
    const [viewMode, setViewMode] = useState<'preview' | 'code' | 'config'>(sessionState?.viewMode || 'preview');
    const [previewComponent, setPreviewComponent] = useState<React.ComponentType | null>(null);
    const [previewError, setPreviewError] = useState<string | null>(null);

    // Widget Settings State
    const [widgetName, setWidgetName] = useState(sessionState?.widgetName || "New Custom Widget");
    const [widgetDescription, setWidgetDescription] = useState(sessionState?.widgetDescription || "");
    const [widgetHelpText, setWidgetHelpText] = useState(sessionState?.widgetHelpText || "");
    const [widgetCategory, setWidgetCategory] = useState(sessionState?.widgetCategory || "");
    const [widgetDomain, setWidgetDomain] = useState(sessionState?.widgetDomain || "");
    const [isExecutable, setIsExecutable] = useState(sessionState?.isExecutable || false);
    const [openInNewTabLink, setOpenInNewTabLink] = useState(sessionState?.openInNewTabLink || "");
    const [layoutKind, setLayoutKindState] = useState<LayoutKind>(sessionState?.layoutKind === 'page' ? 'page' : 'card');
    const layoutKindRef = useRef<LayoutKind>(layoutKind);
    // Settled once someone picks a kind, a widget is loaded, or the first request
    // is sent: only that first request is read for "a landing page" or "a hub".
    const kindSettledRef = useRef<boolean>(Boolean(sessionState?.layoutKindSettled));
    const setLayoutKind = (kind: LayoutKind) => {
        layoutKindRef.current = kind;
        kindSettledRef.current = true;
        setLayoutKindState(kind);
    };
    const [pageWidth, setPageWidth] = useState<PageWidth>('laptop');
    const previewApp = usePreviewApp();
    // The card preview's width inside the pane's padding. The card is capped to it,
    // or dragging its corner past the pane's edge leaves the handle out of reach
    // with nothing to drag it back by. Observed rather than read once because the
    // pane changes width with the window, and it remounts on every tab switch.
    const [previewRoom, setPreviewRoom] = useState<number | null>(null);
    const previewPaneRef = React.useCallback((el: HTMLDivElement | null) => {
        if (!el) return;
        const measure = () => {
            const style = getComputedStyle(el);
            setPreviewRoom(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    const [dataSourceType, setDataSourceType] = useState<"none" | "api" | "sql" | "databricks_api">(sessionState?.dataSourceType || "none");
    const [dataSource, setDataSource] = useState(sessionState?.dataSource || "");
    const [dataSourceSchema, setDataSourceSchema] = useState<any>(sessionState?.dataSourceSchema || null);
    // How many rows the tested query returns. Sent with every request: without it
    // the agent has no way to know whether to page in SQL or in the browser, and
    // guessing wrong is how a 40,000-row table ends up being fetched in batches.
    const [rowEstimate, setRowEstimate] = useState<number | null>(sessionState?.rowEstimate ?? null);
    // A few rows the test returned. A schema says a column is a DATE; only a row
    // shows it arrives as "2026-09-30", or that the status column says "Late".
    const [dataSourceSample, setDataSourceSample] = useState<Record<string, unknown>[] | null>(sessionState?.dataSourceSample ?? null);
    const [isTestingDataSource, setIsTestingDataSource] = useState(false);
    const [dataSourceTestError, setDataSourceTestError] = useState<string | null>(null);
    // Why a test ran nothing without failing — a write statement is never run to test it.
    const [dataSourceTestNote, setDataSourceTestNote] = useState<string | null>(null);
    const [defaultW, setDefaultW] = useState(sessionState?.defaultW || 6);
    const [defaultH, setDefaultH] = useState(sessionState?.defaultH || 6);
    const [configMode, setConfigMode] = useState<'none' | 'config_allowed' | 'config_required'>(sessionState?.configMode || 'none');
    const [configSchema, setConfigSchema] = useState<ConfigField[]>(sessionState?.configSchema || []);
    const [editingId, setEditingId] = useState<string | null>(sessionState?.editingId || null);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const importInputRef = useRef<HTMLInputElement>(null);
    // Bounds the compile-error auto-retry loop. Each failed compile can kick off
    // a fresh generation; if the model keeps returning code that won't compile
    // this would otherwise call the LLM forever. Reset on a clean compile or a
    // manual generate.
    const autoRetryCountRef = useRef(0);
    // Counted separately from compile failures, because a render crash follows a
    // *successful* compile — which clears the counter above. Only a deliberate act
    // (a typed request, Reload, a restore) resets this one.
    const renderRetryCountRef = useRef(0);
    const MAX_AUTO_RETRIES = 3;
    // And a third, for what went wrong when the widget ran. Reset by the same
    // deliberate acts as the render budget.
    const runtimeRetryCountRef = useRef(0);
    // The code the agent last put in the editor. Only that code is auto-fixed
    // after a bad run: a person's own edit that 400s is theirs to decide about.
    const agentCodeRef = useRef<string | null>(null);
    // Records what the compiled preview does; replaced on every compile.
    const recorderRef = useRef<RuntimeRecorder | null>(null);
    const [runtimeLog, setRuntimeLog] = useState<RuntimeEntry[]>([]);
    const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus>('idle');
    // Set by the error boundary; a crashed render has its own auto-fix path.
    const renderCrashedRef = useRef(false);
    // The last settled run, so a turn that ends without changing the code can
    // still act on it — no compile follows, so no new run will.
    const lastSettledRef = useRef<{ code: string; entries: RuntimeEntry[]; ran: boolean } | null>(null);
    // The generation being polled, so Stop has something to address.
    const jobIdRef = useRef<string | null>(null);
    // Ends the turn in flight immediately; set by runJob, since only it holds the
    // poll interval and knows how much of the turn has already been applied.
    const stopTurnRef = useRef<(() => void) | null>(null);
    // The code a turn was stopped on. Stopping means "leave it as it is", so a
    // compile or render failure in that code must not start an auto-fix — which
    // it otherwise would, because the step that landed just before Stop is often
    // still waiting on the compile debounce when the turn ends.
    const stoppedCodeRef = useRef<string | null>(null);
    const [availableDomains, setAvailableDomains] = useState<string[]>(['General']);
    const [availableCategories, setAvailableCategories] = useState<string[]>([]);
    // Configuration fields the user has decided for themselves (typed into,
    // picked, or inherited by opening an existing widget). The agent proposes
    // values for the rest; it never overwrites what's in here.
    const touchedSettingsRef = useRef<Set<string>>(new Set());
    const markSettingTouched = (key: string) => { touchedSettingsRef.current.add(key); };

    // Bumped by the Reload button. Recompiling produces a fresh component
    // function, which React treats as a different type and therefore remounts —
    // that's what re-fires mount-time data loads without touching the code.
    const [previewNonce, setPreviewNonce] = useState(0);
    const [taxonomyError, setTaxonomyError] = useState<string | null>(null);
    const [isLoadingTaxonomy, setIsLoadingTaxonomy] = useState(true);
    // Monotonic counter so a slow response from an earlier load can never
    // overwrite the result of a later one.
    const taxonomyRunRef = useRef(0);
    const [variables, setVariables] = useState<Record<string, any>>({});

    const setVariable = React.useCallback((key: string, value: any) => {
        setVariables(prev => ({ ...prev, [key]: value }));
    }, []);
    // The preview's `useLinkState` settings, in memory: the address is the
    // studio's, not a view's. Kept across recompiles, like `variables`.
    const [previewLinkState] = useState(createLinkStateStore);

    const { version: registryVersion } = useWidgetRegistry();

    // Files are stored against a conversation id, and the studio has no
    // conversation — so it mints one per session. Nothing reads it back; it only
    // has to be stable and unique, so the per-conversation attachment limit
    // applies to this studio session rather than to every session at once.
    // Minted on first use rather than on render, since generating it is not
    // something a render may do.
    const uploadConversationId = useRef(sessionState?.uploadConversationId || '');
    const conversationId = React.useCallback(() => {
        if (!uploadConversationId.current) {
            uploadConversationId.current = `widget-studio-${crypto.randomUUID().slice(0, 8)}`;
        }
        return uploadConversationId.current;
    }, []);
    const {
        attachments, setAttachments, attachFiles, attachBlob, removeAttachment,
        isUploading, uploadError, setUploadError, clearUploadError,
    } = useChatUploads({ conversationId });

    useEffect(() => {
        try { localStorage.setItem(AGENT_PREFS_KEY, JSON.stringify(agentPrefs)); } catch { /* private browsing */ }
    }, [agentPrefs]);

    // What's in the editor right now, readable from callbacks that were created
    // before the latest keystroke — a checkpoint has to capture what the user can
    // see, not what `code` was when the agent request went out.
    const codeRef = useRef(code);
    useEffect(() => { codeRef.current = code; }, [code]);

    // The notice that goes with a link's request. Work already open stays open (the
    // notice says so), since replacing it unasked would lose it. Layout remounts the
    // studio for a link, so this is read once. The way back is shown only once the
    // server says its host is on the admin's list.
    const [seedNotice, setSeedNotice] = useState<{ link: StudioLink; backAllowed: boolean; hadWork: boolean } | null>(() => (
        seed ? { link: seed, backAllowed: false, hadWork: !!editingId || (code.trim() !== '' && code !== DEFAULT_WIDGET_CODE) } : null
    ));
    // The link a new widget's first save credits, for the Activity tab. Not when
    // the studio already held work: that widget didn't start from the link. Reset
    // credits it again while its request is in play; importing a file, or the
    // first save itself, ends it.
    const seedOriginRef = useRef<StudioLink | null>(seedNotice && !seedNotice.hadWork ? seedNotice.link : null);
    useEffect(() => {
        if (!seed?.back) return;
        let live = true;
        void isStudioBackLinkAllowed(seed.back).then(allowed => {
            if (live && allowed) setSeedNotice(prev => (prev && prev.link === seed ? { ...prev, backAllowed: true } : prev));
        });
        return () => { live = false; };
    }, [seed]);

    // Pattern checks only — a few regexes over the file, cheap enough to run on
    // every change rather than waiting for the compile.
    const lintFindings = React.useMemo(() => lintWidget(code, { dataSourceType, layoutKind }), [code, dataSourceType, layoutKind]);
    const codeReadsDataSource = /\bdataSource\b/.test(code);

    // Latest values for the compile effect further down. That effect must run when
    // the code changes and at no other time, but the auto-fix inside it still needs
    // the current generate function and flags when it does run. Naming them as
    // dependencies would recompile the preview on every render instead, and reading
    // `handleGenerate` directly would reach for a function declared below it.
    const generateRef = useRef<(error?: string, options?: GenerateOptions) => void | Promise<void>>(() => { });
    const reviewRef = useRef<(request: string, screenshot?: string) => void | Promise<void>>(() => { });
    const settledRef = useRef<(entries: RuntimeEntry[], ran: boolean) => void | Promise<void>>(() => { });
    const dataSourceRef = useRef(dataSource);
    useEffect(() => { dataSourceRef.current = dataSource; }, [dataSource]);
    const isGeneratingRef = useRef(isGenerating);
    const previewErrorRef = useRef(previewError);
    // Set when a generation produced code and the review pass is switched on;
    // consumed by the next clean compile. Holding it here rather than in state is
    // what makes "after the code builds" expressible: the compile effect is the
    // only thing that knows, and it must not re-run when this changes.
    const reviewPendingRef = useRef<{ request: string } | null>(null);
    // The last thing actually asked for, so "Build it anyway" can re-send it
    // without the user retyping a request they have already made.
    const lastRequestRef = useRef("");

    const pushCheckpoint = React.useCallback((snapshot: string, label: string) => {
        if (!snapshot || !snapshot.trim()) return;
        setCheckpoints(prev => (
            prev[0]?.code === snapshot
                ? prev  // nothing has changed since the last snapshot
                : trimHistory([{ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, code: snapshot, label, at: Date.now() }, ...prev])
        ));
    }, []);

    /**
     * The one way code gets replaced programmatically: snapshot first, and refuse
     * an empty payload outright. A response that parsed to nothing used to land in
     * the editor as a blank widget.
     */
    const replaceCode = React.useCallback((next: string, label: string): boolean => {
        if (typeof next !== 'string' || !next.trim()) return false;
        const before = codeRef.current;
        if (next === before) return false;
        pushCheckpoint(before, label);
        setCode(next);
        // Now rather than after the render, so code that runs next in the same
        // tick — the end of an agent turn — compares against what it just set.
        codeRef.current = next;
        return true;
    }, [pushCheckpoint]);

    // Typing gets one snapshot per burst, so a long editing session leaves a
    // usable trail without filling history with keystrokes.
    const handleCodeEdit = React.useCallback((next: string) => {
        const before = codeRef.current;
        setCheckpoints(prev => {
            const newest = prev[0];
            const withinBurst = newest && newest.label === MANUAL_EDIT_LABEL && Date.now() - newest.at < MANUAL_CHECKPOINT_GAP_MS;
            if (withinBurst || !before.trim() || newest?.code === before) return prev;
            return trimHistory([{ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, code: before, label: MANUAL_EDIT_LABEL, at: Date.now() }, ...prev]);
        });
        setCode(next);
    }, []);

    const restoreCode = React.useCallback((next: string, description: string) => {
        if (!replaceCode(next, `Before restoring ${description}`)) {
            setMessages(prev => [...prev, { role: 'system', content: `That version is identical to what's already in the editor.` }]);
            return;
        }
        setPreviewError(null);
        // A deliberate restore starts with a clean auto-fix budget rather than
        // inheriting the count from whatever error prompted it.
        autoRetryCountRef.current = 0;
        renderRetryCountRef.current = 0;
        runtimeRetryCountRef.current = 0;
        setViewMode('code');
        setMessages(prev => [...prev, {
            role: 'system',
            content: `Restored ${description}. Nothing is saved yet — press Save draft to keep it, or open History again to go back.`
        }]);
    }, [replaceCode]);

    // Loads the category/domain pickers. Anything that fails here leaves the
    // previously-loaded values in place and surfaces a retry, because quietly
    // falling back to an empty list makes a transient backend error look like
    // an administrator wiped the taxonomy.
    const loadTaxonomy = React.useCallback(async () => {
        const run = ++taxonomyRunRef.current;
        const isCurrent = () => run === taxonomyRunRef.current;
        setIsLoadingTaxonomy(true);

        const readJson = async (url: string) => {
            const r = await fetch(url);
            if (!r.ok) {
                let detail = r.statusText;
                try { detail = (await r.json()).detail || detail; } catch { /* non-JSON body */ }
                throw new Error(`${detail} (HTTP ${r.status})`);
            }
            return r.json();
        };

        try {
            const [adminRes, catRes] = await Promise.all([
                readJson('/api/taxonomy/domains'),
                readJson('/api/taxonomy/categories'),
            ]);
            if (!isCurrent()) return;

            const adminDomains: string[] = (adminRes.domains || []).map((d: any) => d.name).filter(Boolean);
            const existingDomains = getWidgetDomains();
            setAvailableDomains(Array.from(new Set(['General', ...adminDomains, ...existingDomains])));
            setAvailableCategories((catRes.categories || []).map((c: any) => c.name).filter(Boolean));
            setTaxonomyError(null);
        } catch (e: any) {
            if (!isCurrent()) return;
            setTaxonomyError(e?.message || String(e));
        } finally {
            if (isCurrent()) setIsLoadingTaxonomy(false);
        }
    }, []);

    useEffect(() => { loadTaxonomy(); }, [registryVersion, loadTaxonomy]);

    // Save state changes to session storage
    useEffect(() => {
        if (!editWidgetId && !cloneWidgetId) { // We only automatically sync to session storage if we aren't loading an externally provided edit ID over it. Let the edit load effect take priority.
            const currentState = {
                messages, prompt, code, viewMode, widgetName, widgetDescription, widgetHelpText, widgetCategory, widgetDomain,
                isExecutable, openInNewTabLink, dataSourceType, dataSource, dataSourceSchema, rowEstimate, dataSourceSample, defaultW, defaultH, configMode, configSchema, editingId,
                checkpoints, uploadConversationId: uploadConversationId.current, layoutKind, layoutKindSettled: kindSettledRef.current
            };
            try {
                sessionStorage.setItem(studioSessionKey(), JSON.stringify(currentState));
            } catch (e) {
                // Out of quota. The work in progress matters more than its history,
                // so drop the snapshots and keep the session itself persisting.
                console.warn("Widget studio session too large; saving without code history.", e);
                try {
                    sessionStorage.setItem(studioSessionKey(), JSON.stringify({ ...currentState, checkpoints: [] }));
                } catch (inner) {
                    console.error("Could not save the widget studio session.", inner);
                }
            }
        }
    }, [messages, prompt, code, viewMode, widgetName, widgetDescription, widgetHelpText, widgetCategory, widgetDomain,
        isExecutable, openInNewTabLink, dataSourceType, dataSource, dataSourceSchema, rowEstimate, dataSourceSample, defaultW, defaultH, configMode, configSchema, editingId,
        checkpoints, editWidgetId, cloneWidgetId, layoutKind]);

    const refreshStanding = React.useCallback(async (id: string) => {
        try {
            const info = await fetchWidgetDraft(id);
            setStanding({
                state: info.state,
                access: info.access,
                publishedVersion: info.published_version,
                certified: info.published?.is_certified === 1,
                archived: info.archived ?? null,
            });
        } catch {
            setStanding(null);
        }
    }, []);

    useEffect(() => {
        if (editingId) void refreshStanding(editingId);
    }, [editingId, refreshStanding]);

    // Editing opens a manager's draft, or the published version when there is no
    // draft. A clone copies what was published, since that is what was shared;
    // a widget never published can only be cloned by someone who manages it.
    const openWidget = React.useCallback(async (targetId: string, isClone: boolean) => {
        try {
            const info = await fetchWidgetDraft(targetId);
            const w = isClone ? (info.published || info.draft) : (info.draft || info.published);
            if (!w || !w.tsx_code) {
                console.error(`Widget ${targetId} came back without its source; refusing to open an empty editor over it.`);
                return;
            }

            // A saved widget's settings were decided by a person, so the agent
            // leaves all of them alone from here on.
            BASIC_SETTING_KEYS.forEach(markSettingTouched);

            // Opening a widget over unsaved work is its own way to lose code,
            // so the session keeps what was here.
            if (codeRef.current.trim() && codeRef.current !== DEFAULT_WIDGET_CODE && codeRef.current !== w.tsx_code) {
                pushCheckpoint(codeRef.current, `Before opening "${w.name}"`);
            }

            setEditingId(isClone ? null : targetId);
            seedOriginRef.current = null;
            if (isClone) setStanding(null);
            setWidgetName(isClone ? `Clone of ${w.name}` : w.name);
            setWidgetDescription(w.description || '');
            setWidgetHelpText(w.help_text || '');
            setWidgetCategory(w.category || 'Custom');
            setWidgetDomain(w.domain || '');
            setCode(w.tsx_code);
            setDataSourceType((w.data_source_type as any) || 'none');
            setDataSource(w.data_source || '');
            setDataSourceSample(null);
            setOpenInNewTabLink(w.open_in_new_tab_link || '');
            setIsExecutable(w.is_executable === 1);
            setDefaultW(w.default_w || 6);
            setDefaultH(w.default_h || 6);
            setConfigMode(w.configuration_mode || 'none');
            setLayoutKind(w.layout_kind === 'page' ? 'page' : 'card');

            let loadedSchema = [];
            try {
                loadedSchema = Array.isArray(w.config_schema) ? w.config_schema : (w.config_schema ? JSON.parse(w.config_schema) : []);
            } catch {
                loadedSchema = [];
            }
            setConfigSchema(loadedSchema);

            const unpublished = !isClone && !!info.draft;
            const initMessages = [{
                role: 'assistant' as const,
                content: isClone
                    ? `Loaded a clone of "${w.name}". You are creating a new widget.`
                    : `Loaded ${unpublished ? 'your draft of ' : ''}"${w.name}" for editing. Describe what you'd like to change.`,
            }];
            setMessages(initMessages);

            // Overwrite the session storage right after loading existing widget
            const currentState = {
                messages: initMessages, prompt: "", code: w.tsx_code, viewMode: 'preview', widgetName: isClone ? `Clone of ${w.name}` : w.name, widgetDescription: w.description || '', widgetHelpText: w.help_text || '', widgetCategory: w.category || 'Custom', widgetDomain: w.domain || '',
                isExecutable: w.is_executable === 1, openInNewTabLink: w.open_in_new_tab_link || '', dataSourceType: (w.data_source_type as any) || 'none', dataSource: w.data_source || '', dataSourceSchema: null, defaultW: w.default_w || 6, defaultH: w.default_h || 6, configMode: w.configuration_mode || 'none', configSchema: loadedSchema, editingId: isClone ? null : targetId,
                layoutKind: w.layout_kind === 'page' ? 'page' : 'card', layoutKindSettled: true
            };
            sessionStorage.setItem(studioSessionKey(), JSON.stringify(currentState));
        } catch (e) {
            console.error(e);
            setSaveNotice({ tone: 'error', text: `Could not open the widget: ${errorText(e)}` });
        }
    }, [pushCheckpoint]);

    // Load existing widget data when editWidgetId or cloneWidgetId is provided
    useEffect(() => {
        const targetId = editWidgetId || cloneWidgetId;
        if (targetId) void openWidget(targetId, !editWidgetId);
    }, [editWidgetId, cloneWidgetId, openWidget]);

    useEffect(() => {
        const timeoutId = setTimeout(() => {
            messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        }, 100);
        return () => clearTimeout(timeoutId);
    }, [messages, isGenerating]);

    // A successful save clears itself; a failure stays until the next attempt,
    // because it names something that still needs doing.
    useEffect(() => {
        if (saveNotice?.tone !== 'ok') return;
        const timer = setTimeout(() => setSaveNotice(null), 6000);
        return () => clearTimeout(timer);
    }, [saveNotice]);

    // Count up while a request is in flight. The first tick lands a second in, so
    // a fast generation never flashes a stray "0s".
    useEffect(() => {
        if (!isGenerating) return;
        const startedAt = Date.now();
        const ticker = setInterval(() => setElapsed(Math.round((Date.now() - startedAt) / 1000)), 1000);
        return () => clearInterval(ticker);
    }, [isGenerating]);

    useEffect(() => {
        // Attempt to evaluate code whenever it changes
        const evaluateCode = () => {
            try {
                setPreviewError(null);
                // @ts-ignore
                if (!window.Babel) {
                    throw new Error("Babel compiler missing. Please ensure babel-standalone CDN is loaded.");
                }

                if (!code || code.trim() === '') {
                    setPreviewComponent(() => () => (
                        <div className="w-full h-full flex items-center justify-center text-slate-500">
                            <p>Provide a prompt to generate a widget preview</p>
                        </div>
                    ));
                    return;
                }

                loadFontsNamedIn(code);
                // Two-pass Babel transform (mirrors widgetRegistry.ts so the preview
                // matches what dashboards run). Pass 1 strips TS types/type-only imports
                // and compiles JSX; pass 2 converts any remaining runtime ES `import`/
                // `export` to CommonJS so widgets authored with `import` statements don't
                // throw "Cannot use import statement outside a module".
                // @ts-ignore
                const stripped = window.Babel.transform(withBrandColors(code), {
                    filename: 'widget.tsx',
                    presets: ['react', 'typescript']
                }).code;
                // @ts-ignore
                const transpiled = window.Babel.transform(stripped, {
                    filename: 'widget.js',
                    plugins: ['transform-modules-commonjs']
                }).code;

                // Fallback to window object if globals aren't directly available in module scope
                // @ts-ignore
                const HC = typeof Highcharts !== 'undefined' ? Highcharts : window.Highcharts;

                // A fresh recorder per compile, so a run is only ever this code's.
                recorderRef.current?.dispose();
                const recorder = new RuntimeRecorder(() => dataSourceRef.current);
                recorderRef.current = recorder;
                renderCrashedRef.current = false;
                setRuntimeLog([]);
                setRuntimeStatus('idle');

                // Minimal CommonJS sandbox: `require` resolves to injected React or
                // runtime globals (e.g. window.Highcharts via useScript), else throws.
                const executableCode = `
                    var module = { exports: {} };
                    var exports = module.exports;
                    var require = function (name) {
                      if (name === 'react') return React;
                      if (name === 'react-dom') return (typeof window !== 'undefined' ? window.ReactDOM : undefined);
                      if (typeof window !== 'undefined') {
                        var g = window[name] || window[name.charAt(0).toUpperCase() + name.slice(1)];
                        if (g) return g;
                      }
                      throw new Error("Module '" + name + "' is not available in this sandbox. Use the useScript() hook for external libraries.");
                    };
                    ${transpiled}
                    return (module.exports && module.exports.default) ? module.exports.default : module.exports;
                `;

                // `fetch` and `console` are the recorder's, so the widget's own
                // requests and logging are what gets recorded, not the studio's.
                // eslint-disable-next-line no-new-func
                const createComponent = new Function('React', 'useScript', 'useLinkState', 'Highcharts', 'fetch', 'console', executableCode);
                const Component = createComponent(React, useScript, useLinkState, HC, recorder.fetch, recorder.console);
                setPreviewComponent(() => Component);
                // Clean compile: clear the auto-retry budget for the next error.
                autoRetryCountRef.current = 0;
                // The review pass, if one is waiting, now follows the run rather
                // than the compile — see the settle effect below.
            } catch (err) {
                const errorMsg = errorText(err);
                if (previewErrorRef.current !== errorMsg) {
                    setPreviewError(errorMsg);
                    setPreviewComponent(null);

                    // Trigger auto-retry after a small delay to let state settle,
                    // but cap consecutive attempts so a persistently-uncompilable
                    // widget can't loop the generation endpoint forever.
                    if (!isGeneratingRef.current && code !== stoppedCodeRef.current
                        && autoRetryCountRef.current < MAX_AUTO_RETRIES) {
                        autoRetryCountRef.current += 1;
                        setTimeout(() => generateRef.current(errorMsg), 1000);
                    }
                }
            }
        };

        // add small debounce
        const timeoutid = setTimeout(evaluateCode, 500);
        return () => clearTimeout(timeoutid);
    }, [code, previewNonce]);

    // Follow the compiled widget's run to the point it has settled — its data calls
    // answered and quiet for a moment — then act on what happened. Keyed on the
    // component and on the view, because the widget only mounts in Live Preview;
    // in the other tabs nothing runs, and that is reported as such.
    useEffect(() => {
        const recorder = recorderRef.current;
        if (!previewComponent || previewError || !recorder) return;
        if (viewMode !== 'preview') {
            settledRef.current([], false);
            return;
        }
        recorder.start();
        const unsubscribe = recorder.subscribe(() => setRuntimeLog([...recorder.entries]));
        const cancel = recorder.onSettled(() => {
            setRuntimeStatus('settled');
            setRuntimeLog([...recorder.entries]);
            settledRef.current(recorder.entries, true);
        });
        return () => {
            cancel();
            // Leaving the preview unmounts the widget; coming back is a new run.
            recorder.reset();
            unsubscribe();
            setRuntimeStatus('idle');
        };
    }, [previewComponent, previewError, viewMode]);

    // 'idle' in state means "no run has settled"; what that looks like depends on
    // whether a widget is mounted to be running.
    const shownRuntimeStatus: RuntimeStatus = viewMode !== 'preview' ? 'not-run'
        : !previewComponent || previewError ? 'idle'
            : runtimeStatus === 'settled' ? 'settled' : 'running';

    const handleReloadPreview = () => {
        setViewMode('preview');
        setPreviewError(null);
        setPreviewComponent(null);
        // A deliberate reload shouldn't consume any retry budget.
        autoRetryCountRef.current = 0;
        renderRetryCountRef.current = 0;
        runtimeRetryCountRef.current = 0;
        stoppedCodeRef.current = null;
        setPreviewNonce(n => n + 1);
    };

    // Applies the settings the agent proposed — but only to fields the user has
    // neither touched nor already filled in. Returns labels for what changed so
    // the conversation can say so rather than silently editing another tab.
    const applySuggestedSettings = (settings?: Record<string, any>): string[] => {
        if (!settings) return [];
        const applied: string[] = [];

        const take = (key: string, label: string, current: any, isUnset: boolean, apply: (value: any) => void) => {
            const value = settings[key];
            if (value === undefined || value === null || value === current) return;
            if (touchedSettingsRef.current.has(key) || !isUnset) return;
            apply(value);
            // Filled once. From here the field belongs to the user.
            markSettingTouched(key);
            applied.push(label);
        };

        take('name', 'name', widgetName, !widgetName.trim() || widgetName === DEFAULT_WIDGET_NAME, setWidgetName);
        take('description', 'description', widgetDescription, !widgetDescription.trim(), setWidgetDescription);
        take('helpText', 'help text', widgetHelpText, !widgetHelpText.trim(), setWidgetHelpText);
        // The backend already restricts these to the values we sent it. Checking
        // again is cheap, and an off-list value would leave a select with nothing
        // selected rather than failing visibly.
        if (availableCategories.includes(settings.category)) {
            take('category', 'category', widgetCategory, !widgetCategory || widgetCategory === 'Custom', setWidgetCategory);
        }
        if (availableDomains.includes(settings.domain)) {
            take('domain', 'domain', widgetDomain, !widgetDomain, setWidgetDomain);
        }
        take('defaultW', 'width', defaultW, defaultW === 6, setDefaultW);
        take('defaultH', 'height', defaultH, defaultH === 6, setDefaultH);
        take('isExecutable', 'executable action', isExecutable, isExecutable === false, setIsExecutable);

        // Configuration fields are additive. A field already in the form was a
        // person's (or an earlier turn's) decision, so a later agent turn cannot
        // silently redefine its type, options or default.
        const proposedFields: ConfigField[] = Array.isArray(settings.configSchema) ? settings.configSchema : [];
        const proposedLinks: { key: string; label: string }[] = Array.isArray(settings.links) ? settings.links : [];
        const additions: ConfigField[] = [];
        const keys = new Set(configSchema.map(field => field.key));
        for (const field of proposedFields) {
            if (!field?.key || keys.has(field.key)) continue;
            keys.add(field.key);
            additions.push(field);
        }
        const newLinks = proposedLinks.filter(link => !keys.has(link.key));
        for (const link of newLinks) {
            keys.add(link.key);
            additions.push({ key: link.key, label: link.label, type: 'link' });
        }
        if (additions.length && !touchedSettingsRef.current.has('configSchema')) {
            setConfigSchema(prev => [...prev, ...additions]);
            const params = additions.filter(field => field.type !== 'link');
            const links = additions.filter(field => field.type === 'link');
            if (params.length) applied.push(`parameters (${params.map(field => field.label).join(', ')})`);
            if (links.length) applied.push(`links (${links.map(field => field.label).join(', ')})`);
        }

        const proposedMode = settings.configurationMode;
        if (
            (proposedMode === 'config_allowed' || proposedMode === 'config_required')
            && proposedMode !== configMode
            && !touchedSettingsRef.current.has('configurationMode')
        ) {
            setConfigMode(proposedMode);
            applied.push(`configuration mode (${proposedMode === 'config_required' ? 'Required' : 'Allowed'})`);
        } else if (additions.length && configMode === 'none' && !touchedSettingsRef.current.has('configurationMode')) {
            setConfigMode('config_allowed');
            applied.push('configuration mode (Allowed)');
        }

        return applied;
    };

    const describeGeneration = (result: any, fallback: string): string => {
        const applied = applySuggestedSettings(result?.settings);
        let text = result?.explanation || fallback;
        if (applied.length) {
            text += `\n\n_Filled in ${applied.join(', ')} on the Configuration tab. Change anything you like — I won't touch those again._`;
        }
        return text;
    };

    /**
     * Ask a planned run to stop once the step in flight is finished.
     *
     * The steps already applied stay in the editor — this is "that's enough", not
     * "undo it", and History has an entry per step for anyone who wants to go back.
     */
    const handleStopGeneration = async () => {
        const jobId = jobIdRef.current;
        if (!jobId) return;
        setStopping(true);
        try {
            await fetch(`/api/agent/widget/generate/${jobId}`, { method: 'DELETE' });
        } catch {
            // Nothing to recover: the run finishes on its own and polling reports it.
            setStopping(false);
        }
    };

    /**
     * Stop the turn now, rather than after the step in flight.
     *
     * The studio stops listening at once and the server is told to spend nothing
     * more; whatever it finishes after this is never applied. Steps that already
     * landed stay — they went through replaceCode, so History has them.
     */
    const handleStopNow = () => stopTurnRef.current?.();

    /**
     * Everything the agent needs to know about the widget as it stands.
     *
     * Shared by generation and the review pass, which has to be looking at the
     * same widget through the same lens — a reviewer told nothing about the data
     * source reports the data handling as broken.
     */
    const requestContext = () => ({
        current_code: codeRef.current,
        data_source_schema: dataSourceSchema,
        data_source: dataSourceType !== 'none' ? dataSource : null,
        data_source_type: dataSourceType !== 'none' ? dataSourceType : null,
        data_source_row_estimate: rowEstimate,
        configuration_mode: configMode,
        config_schema: dataSourceType !== 'none' ? withDataSourceField(configSchema) : configSchema,
        available_categories: availableCategories,
        available_domains: availableDomains,
        locked_settings: SETTING_KEYS.filter(k => touchedSettingsRef.current.has(k)),
        data_source_sample: dataSourceType !== 'none' ? dataSourceSample : null,
        runtime_log: currentRuntime().slice(-15).map(formatRuntimeEntry),
        lint_findings: lintWidget(codeRef.current, { dataSourceType, layoutKind: layoutKindRef.current }).map(formatLintFinding),
        layout_kind: layoutKindRef.current,
    });

    /**
     * What the open code did when it ran. The live recording while the preview is
     * up — which includes what happened when the user clicked around in it, the
     * usual prelude to "the button doesn't work" — else the last settled run of
     * this same code.
     */
    const currentRuntime = (): RuntimeEntry[] => {
        const live = recorderRef.current?.entries ?? [];
        if (live.length) return live;
        const run = lastSettledRef.current;
        return run && run.code === codeRef.current ? run.entries : [];
    };

    const capturePreview = async (): Promise<string | undefined> => {
        const area = document.getElementById('widget-preview-capture-area');
        if (!area) return undefined;
        try {
            const url = await toPng(area, { cacheBust: true, imagePlaceholder: CAPTURE_IMAGE_PLACEHOLDER, pixelRatio: layoutKindRef.current === 'page' ? 0.75 : 1 });
            return url.length <= MAX_SCREENSHOT_CHARS ? url : undefined;
        } catch {
            // A cross-origin image or canvas can't be captured; the text still goes.
            return undefined;
        }
    };

    /**
     * The widget's run has settled (or, outside Live Preview, there was nothing to
     * run). The one place that knows the code both builds and has been seen to
     * work — or not — so it decides what follows an agent turn: a fix, when the
     * agent's own code failed when it ran or broke a hard rule, or else the review
     * pass if one is waiting, now with a picture of what rendered.
     */
    const handleSettled = async (entries: RuntimeEntry[], ran: boolean) => {
        const settledCode = codeRef.current;
        // Leaving Live Preview settles as "not run", and must not erase what this
        // same code did when it did run — that record is what a question asked
        // from the Code tab ("why is it empty?") is answered from.
        const previous = lastSettledRef.current;
        if (ran || !previous || previous.code !== settledCode || !previous.ran) {
            lastSettledRef.current = { code: settledCode, entries, ran };
        }
        // Checked again after each capture below: taking a screenshot takes a
        // moment, and a turn the user started meanwhile must not be joined by one.
        const unwanted = () => isGeneratingRef.current || renderCrashedRef.current
            || codeRef.current !== settledCode || settledCode === stoppedCodeRef.current;
        if (unwanted()) return;

        const failures = entries.filter(e => e.fixable);
        const broken = lintWidget(settledCode, { dataSourceType, layoutKind: layoutKindRef.current }).filter(f => f.severity === 'error');
        if (agentCodeRef.current === settledCode && (failures.length || broken.length)
            && runtimeRetryCountRef.current < MAX_RUNTIME_RETRIES) {
            const screenshot = ran ? await capturePreview() : undefined;
            if (unwanted()) return;
            runtimeRetryCountRef.current += 1;
            generateRef.current([
                ...failures.map(e => `when it ran: ${formatRuntimeEntry(e)}`),
                ...broken.map(formatLintFinding),
            ].join('\n'), { errorKind: 'runtime', screenshot });
            return;
        }

        const pending = reviewPendingRef.current;
        if (pending) {
            const screenshot = ran ? await capturePreview() : undefined;
            if (unwanted() || reviewPendingRef.current !== pending) return;
            reviewPendingRef.current = null;
            reviewRef.current(pending.request, screenshot);
        }
    };

    /**
     * Start a job on the widget agent and follow it to the end.
     *
     * Generation and review are the same thing from here: a POST that returns a
     * job id, a poll that reports steps, narration and code as they land, and one
     * assistant turn at the end. Sharing this is what lets the review pass reuse
     * the staged-progress UI, the History checkpoints and the failure handling
     * rather than growing a second copy of all three.
     */
    const runJob = async (endpoint: 'generate' | 'review', body: Record<string, unknown>, opts: {
        baseMessages: StudioMessage[];
        checkpointLabel: string;
        fallbackText: string;
        /** Ran with the settled result, for whatever should follow this turn. */
        onSettled?: (result: JobResult) => void;
    }) => {
        const { baseMessages, checkpointLabel, fallbackText, onSettled } = opts;
        // Steps we have already put in the editor. A planned run publishes each
        // step's code as it lands so the work shows up while the rest is still
        // running, and so a step that fails later can't take the finished ones
        // with it.
        let stepsApplied = 0;
        let thinking: string[] = [];
        let jobId: string | null = null;
        let pollInterval: ReturnType<typeof setInterval> | null = null;
        // Once set, nothing that arrives for this turn is applied: every await
        // below checks it, since Stop can land while any of them is pending.
        let stopped = false;

        const finish = (extra: StudioMessage) => {
            setIsGenerating(false);
            // Also now, not after the render: the follow-up at the end of a turn
            // checks it in the same tick.
            isGeneratingRef.current = false;
            jobIdRef.current = null;
            stopTurnRef.current = null;
            setMessages([...baseMessages, extra]);
            setLiveThinking([]);
        };
        const cancelJob = (id: string) => {
            fetch(`/api/agent/widget/generate/${id}`, { method: 'DELETE' }).catch(() => {
                // The job runs out its own clock; there is nothing to recover here.
            });
        };

        stopTurnRef.current = () => {
            if (stopped) return;
            stopped = true;
            if (pollInterval) clearInterval(pollInterval);
            // Before the POST has answered there is no id to cancel yet; the
            // response handler below cancels it as soon as one arrives.
            if (jobId) cancelJob(jobId);
            stoppedCodeRef.current = codeRef.current;
            finish({
                role: 'system',
                content: stepsApplied === 1
                    ? 'Stopped. The step that finished stays in the editor — History has an entry for it.'
                    : stepsApplied
                        ? `Stopped. The ${stepsApplied} steps that finished stay in the editor — History has an entry for each.`
                        : 'Stopped. Your code is unchanged.',
                thinking: thinking.join('\n') || undefined,
            });
        };

        setIsGenerating(true);
        setElapsed(0);
        setStages([]);
        setStopping(false);
        setLiveThinking([]);

        try {
            const resp = await fetch(`/api/agent/widget/${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await resp.json();

            if (stopped) {
                if (data?.job_id) cancelJob(data.job_id);
                return;
            }

            if (!resp.ok) {
                finish({ role: 'system', content: `Server Error: ${data.detail || resp.statusText}` });
                return;
            }

            if (!data.job_id) {
                // Fallback if the backend returns the code directly.
                if (data.code) {
                    if (replaceCode(data.code, checkpointLabel)) agentCodeRef.current = data.code;
                    finish({ role: 'assistant', content: describeGeneration(data, fallbackText) });
                } else {
                    setIsGenerating(false);
                    stopTurnRef.current = null;
                }
                return;
            }

            const activeJob: string = data.job_id;
            jobId = activeJob;
            let pollCount = 0;
            // The server says how long it is prepared to work (Admin Panel →
            // Settings), and we wait that long plus a margin for the last poll.
            // A hardcoded five minutes here used to declare a timeout while the
            // server was still going, so raising the limit changed nothing.
            const serverBudget = Number(data.timeout_seconds) || 300;
            const maxPolls = Math.ceil((serverBudget + 20) / 2);
            jobIdRef.current = activeJob;

            const interval = setInterval(async () => {
                try {
                    pollCount++;
                    const statusResp = await fetch(`/api/agent/widget/generate/${activeJob}`);
                    const statusData = await statusResp.json();
                    if (stopped) return;

                    if (Array.isArray(statusData.stages)) setStages(statusData.stages);
                    if (Array.isArray(statusData.trace)) {
                        thinking = statusData.trace;
                        setLiveThinking(thinking);
                    }
                    // Each step's snapshot is labelled with the step it precedes,
                    // so History reads as a list of places to go back to.
                    const stepLabel = (n: number) => {
                        if (stepsApplied === 0) return checkpointLabel;
                        const title = statusData.stages?.[n - 1]?.title;
                        return `Before step ${n}${title ? `: ${title}` : ''}`;
                    };

                    const landed = Number(statusData.stage_index) || 0;
                    if (statusData.stage_code && landed > stepsApplied) {
                        if (replaceCode(statusData.stage_code, stepLabel(landed))) agentCodeRef.current = statusData.stage_code;
                        stepsApplied = landed;
                    }

                    if (statusData.status === 'completed') {
                        clearInterval(interval);
                        const result = statusData.result || {};
                        // A planned run has already applied its steps as they
                        // landed; writing the same code again would only add an
                        // identical history entry.
                        if (result.code && result.code !== codeRef.current) {
                            if (replaceCode(result.code, stepLabel(stepsApplied + 1))) agentCodeRef.current = result.code;
                        }
                        const asked = result.genie_request;
                        const genieRequest: GenieHold | undefined = typeof asked?.question === 'string' && asked.question
                            ? {
                                question: asked.question,
                                reason: typeof asked.reason === 'string' ? asked.reason : '',
                                prompt: String(body.prompt ?? ''),
                                historyLength: Array.isArray(body.history) ? body.history.length : 0,
                                attachmentIds: Array.isArray(body.attachment_ids) ? body.attachment_ids as string[] : [],
                                errorLog: typeof body.error_log === 'string' ? body.error_log : null,
                            }
                            : undefined;
                        finish({
                            role: 'assistant',
                            content: describeGeneration(result, fallbackText),
                            thinking: thinking.join('\n'),
                            questions: Array.isArray(result.questions) ? result.questions : undefined,
                            suggestions: Array.isArray(result.suggestions) && result.suggestions.length
                                ? result.suggestions
                                : undefined,
                            genieRequest,
                        });
                        onSettled?.(result);
                        // A planned run's last step usually landed while the job was
                        // still going, so its run settled while the studio was busy
                        // and was not acted on — and with no new code, no new run is
                        // coming. Act on that one now. Not while a Genie card waits:
                        // a fix started now would bury the card the author has to answer.
                        const lastRun = lastSettledRef.current;
                        if (!genieRequest && (stepsApplied > 0 || result.code) && lastRun && lastRun.code === codeRef.current) {
                            setTimeout(() => settledRef.current(lastRun.entries, lastRun.ran), 0);
                        }
                    } else if (statusData.status === 'failed') {
                        clearInterval(interval);
                        finish({
                            role: 'system',
                            content: `Generation Error: ${statusData.error}`,
                            thinking: thinking.join('\n'),
                        });
                    } else if (pollCount > maxPolls) {
                        clearInterval(interval);
                        finish({
                            role: 'system',
                            content: `The server stopped responding about this request after ${serverBudget}s. `
                                + 'Ask for one part of the widget at a time, or raise the widget generation '
                                + 'timeout in Admin Panel → Settings.',
                            thinking: thinking.join('\n'),
                        });
                    }
                } catch (pollErr) {
                    clearInterval(interval);
                    if (stopped) return;
                    finish({ role: 'system', content: `Polling Error: ${errorText(pollErr)}` });
                }
            }, 2000);
            pollInterval = interval;
        } catch (e) {
            if (stopped) return;
            finish({ role: 'system', content: `Network Error: ${errorText(e)}` });
        }
    };

    /** Queue the review pass after a turn that changed the code, if it is switched on. */
    const reviewAfter = (request: string) => (result: JobResult) => {
        // Nothing changed, or the agent asked something instead of finishing —
        // either way there is nothing to review yet.
        if (agentPrefs.reviewAfterChange && result.code && !result.questions?.length && !result.genie_request) {
            reviewPendingRef.current = { request };
        }
    };

    const handleGenerate = async (autoRetryError?: string, options?: GenerateOptions) => {
        const asking = options?.overridePrompt ?? prompt;
        if (!asking && !autoRetryError) return;

        const errorKind = options?.errorKind ?? 'compile';
        const failureName = errorKind === 'runtime' ? 'runtime' : errorKind === 'render' ? 'render' : 'compile';

        // Captured before the box is cleared, to label the snapshot this turn leaves
        // behind with the request that caused it.
        const asked = asking.trim().replace(/\s+/g, ' ');
        if (!autoRetryError && !options?.overridePrompt) lastRequestRef.current = asked;
        const checkpointLabel = autoRetryError
            ? `Before an automatic ${failureName} fix`
            : `Before "${asked.length > 60 ? `${asked.slice(0, 57)}…` : asked}"`;

        // This turn answers a question the agent asked, so it must not be met with
        // another. The server has its own guard on the history; this one is local
        // and exact, and doesn't depend on a marker surviving the round trip.
        const answeringQuestions = messages[messages.length - 1]?.questions?.length ? true : false;

        const sending = attachments.filter(a => a.status === 'ready');
        const newMessages = [...messages];
        if (autoRetryError) {
            newMessages.push({
                role: 'system',
                content: errorKind === 'runtime'
                    ? `Fixing what went wrong when the widget ran:\n\n${autoRetryError.split('\n').map(line => `- ${line}`).join('\n')}`
                    : `Auto-retrying to fix a ${failureName} error: ${autoRetryError}`,
            });
            setMessages(newMessages);
        } else {
            newMessages.push({
                role: 'user',
                content: asking,
                attachments: sending.map(a => ({ id: a.id, filename: a.filename, kind: a.kind })),
            });
            if (!kindSettledRef.current) {
                const page = codeRef.current === DEFAULT_WIDGET_CODE && LOOKS_LIKE_PAGE.test(asking);
                setLayoutKind(page ? 'page' : layoutKindRef.current);
                if (page) newMessages.push({
                    role: 'system',
                    content: 'Building this as a **page**: it fills a whole tab of a view. Choose **Card** above the preview if you meant a card among others on a tab.',
                });
            }
            setMessages(newMessages);
            if (!options?.overridePrompt) setPrompt("");
            // Clear any old preview errors on a fresh prompt
            setPreviewError(null);
            // A manual generate restarts every auto-retry budget.
            autoRetryCountRef.current = 0;
            renderRetryCountRef.current = 0;
            runtimeRetryCountRef.current = 0;
            stoppedCodeRef.current = null;
            // Files ride on the turn that sent them. The chips go now so the
            // composer is clear; the rows stay on the server, which is what the
            // agent reads them from. One still being read stays for the next turn.
            setAttachments(prev => prev.filter(a => a.status !== 'failed' && !sending.some(s => s.id === a.id)));
        }

        // Review is chained off the compile that follows this turn, not off the
        // turn itself: there is no point auditing code that doesn't build, and
        // the studio is the only thing here that knows whether it does.
        reviewPendingRef.current = null;

        await runJob('generate', {
            ...requestContext(),
            prompt: asking || (errorKind === 'runtime'
                ? "The widget compiled and rendered, but it went wrong when it ran in the preview, "
                  + "or broke a rule the studio checks for — see the error above and what it did "
                  + "when it last ran. Fix the cause in the code. If a failing statement is the "
                  + "widget's stored SQL data source run as written, don't work around it: say "
                  + "that query is failing and offer to replace it with a corrected one in the code."
                : errorKind === 'render'
                    ? "The widget compiled but threw while React was rendering it. Fix the cause of "
                      + "that error. The syntax is fine — look at what runs on mount and on first paint."
                    : "Please fix the compilation error in the code."),
            history: messages.filter(m => m.role !== 'system').map(m => ({ role: m.role, content: m.content })),
            error_log: autoRetryError || previewError,
            attachment_ids: autoRetryError ? [] : sending.map(a => a.id),
            preview_screenshot: options?.screenshot,
            allow_clarify: (options?.allowClarify ?? agentPrefs.askQuestions)
                && !autoRetryError && !answeringQuestions,
            genie_permission: agentPrefs.geniePermission,
        }, {
            baseMessages: newMessages,
            checkpointLabel,
            fallbackText: autoRetryError ? `I've attempted to fix the ${failureName} error.` : "Widget code generated.",
            onSettled: reviewAfter(asked),
        });
    };

    /**
     * The author's answer on a Genie approval card: re-send the turn it paused.
     *
     * "Allow" names the exact question, which the server asks before the agent
     * starts; any other question the agent wants waits for another card. Steps that
     * landed before the pause are in the code this sends, so the turn carries on
     * from them rather than starting over.
     */
    const handleGenieDecision = async (held: GenieHold, choice: 'once' | 'always' | 'decline') => {
        if (choice === 'always') setAgentPrefs(p => ({ ...p, geniePermission: 'always' }));
        const note: StudioMessage = {
            role: 'system',
            content: choice === 'decline'
                ? 'Continuing without Genie.'
                : choice === 'always'
                    ? 'Allowed. Genie is now always allowed — change that in Agent settings.'
                    : 'Allowed once.',
        };
        const baseMessages = [...messages, note];
        setMessages(baseMessages);
        autoRetryCountRef.current = 0;
        renderRetryCountRef.current = 0;
        runtimeRetryCountRef.current = 0;
        stoppedCodeRef.current = null;
        reviewPendingRef.current = null;

        const asked = held.prompt.trim().replace(/\s+/g, ' ');
        await runJob('generate', {
            ...requestContext(),
            prompt: held.prompt,
            history: messages.filter(m => m.role !== 'system').slice(0, held.historyLength)
                .map(m => ({ role: m.role, content: m.content })),
            error_log: held.errorLog,
            attachment_ids: held.attachmentIds,
            allow_clarify: false,
            // Read from the choice, not from the setting just changed: state set
            // here is not visible until the next render.
            genie_permission: choice === 'always' ? 'always' : agentPrefs.geniePermission,
            approved_genie: choice === 'decline' ? null : held.question,
            genie_declined: choice === 'decline',
        }, {
            baseMessages,
            checkpointLabel: held.errorLog
                ? 'Before an automatic fix'
                : `Before "${asked.length > 60 ? `${asked.slice(0, 57)}…` : asked}"`,
            fallbackText: 'Widget code generated.',
            onSettled: reviewAfter(asked),
        });
    };

    /**
     * The QA pass, run once the code the agent produced has compiled.
     *
     * Nothing here re-triggers a review: a review is a change like any other, so
     * without that the two would take turns indefinitely.
     */
    const handleReview = async (request: string, screenshot?: string) => {
        const opening: StudioMessage = { role: 'system', content: 'Reviewing the change…' };
        const baseMessages = [...messages, opening];
        setMessages(baseMessages);
        await runJob('review', { ...requestContext(), prompt: request, preview_screenshot: screenshot }, {
            baseMessages,
            checkpointLabel: 'Before the review pass',
            fallbackText: 'Reviewed the widget; nothing needed changing.',
        });
    };

    /** Load a review's follow-up into the message box, ready to send or edit.
     *
     * Deliberately not sent on click. These are the agent's ideas rather than the
     * user's, and each one costs a minute of generation and rewrites the widget —
     * so the last word stays with the person whose widget it is. Landing in the
     * box also makes the prompt editable, which is where "sortable columns"
     * becomes "sortable columns, default to spend descending".
     */
    const applySuggestion = (suggestion: StudioSuggestion) => {
        setPrompt(suggestion.prompt);
        focusComposerRef.current = true;
    };

    /** Size the composer to its content, however the content got there.
     *
     * The change handler used to do this, which covered typing and nothing else:
     * text arriving from a suggestion chip, a restored session, or the clear after
     * send never fires `onChange`, so the box stayed one line tall with the rest
     * of the prompt clipped out of sight. Reading `scrollHeight` inside the click
     * handler doesn't work either — React hasn't re-rendered, so it measures the
     * value that was there before.
     *
     * A layout effect runs after the DOM has the new value but before the browser
     * paints, so a long prompt is never briefly shown as one line.
     */
    useLayoutEffect(() => {
        const box = composerRef.current;
        if (!box) return;
        box.style.height = 'auto';
        box.style.height = `${box.scrollHeight}px`;
        // Caret to the end, but only when the text was put there for the user.
        // Doing it on every change would drag the cursor along while they type.
        if (focusComposerRef.current) {
            focusComposerRef.current = false;
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
        }
    }, [prompt]);

    // Kept current for the compile effect above, which reads them through refs so it
    // isn't re-run by anything but a code change.
    useEffect(() => {
        generateRef.current = handleGenerate;
        reviewRef.current = handleReview;
        settledRef.current = handleSettled;
        isGeneratingRef.current = isGenerating;
        previewErrorRef.current = previewError;
    });

    /** Saves the editor as the widget's draft; resolves to its id, or null if the save failed. */
    const handleSave = async (quiet = false): Promise<string | null> => {
        const isEditing = !!editingId;
        const url = isEditing ? `/api/widgets/custom/${editingId}` : '/api/widgets/custom';
        const method = isEditing ? 'PUT' : 'POST';

        setIsSaving(true);
        let snapshotDataUrl = null;
        try {
            // The thumbnail is of the draft being saved, so the draft has to be
            // what the preview is drawing.
            if (viewMode !== 'preview' || studioMode !== 'draft') {
                setViewMode('preview');
                setStudioMode('draft');
                // Allow a brief moment for React to render the DOM
                await new Promise(r => setTimeout(r, 300));
            }
            const captureArea = document.getElementById('widget-preview-capture-area');
            if (captureArea) {
                snapshotDataUrl = await toPng(captureArea, { cacheBust: true, pixelRatio: layoutKindRef.current === 'page' ? 0.35 : 1 });
            }
        } catch (e) {
            console.warn("Failed to capture widget snapshot:", e);
        }

        try {
            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: widgetName,
                    description: widgetDescription,
                    help_text: widgetHelpText,
                    category: widgetCategory,
                    domain: widgetDomain,
                    tsx_code: code,
                    isExecutable: isExecutable,
                    open_in_new_tab_link: openInNewTabLink,
                    layout_kind: layoutKind,
                    data_source_type: dataSourceType,
                    data_source: dataSource,
                    snapshot: snapshotDataUrl,
                    default_w: defaultW,
                    default_h: defaultH,
                    configurationMode: configMode,
                    configSchema: JSON.stringify(dataSourceType !== 'none' ? withDataSourceField(configSchema) : configSchema),
                    ...(!isEditing && seedOriginRef.current
                        ? { from_link: { app: seedOriginRef.current.source, asset: seedOriginRef.current.asset } }
                        : {}),
                })
            });
            
            // For a new widget we need the id to update editingId, so parse response here instead of below
            let responseData: any = null;
            if (res.ok) {
                try {
                    responseData = await res.json();
                } catch(e) {}
            }

            if (res.ok) {
                const savedId: string | null = editingId || responseData?.id || null;
                // If it was a new widget, update editingId so subsequent saves are updates
                if (!isEditing && savedId) setEditingId(savedId);
                if (!isEditing) seedOriginRef.current = null;
                await loadCustomWidgets();
                if (savedId) await refreshStanding(savedId);
                // Saving no longer closes the studio, so this can't be an alert:
                // people save every few minutes while they work, and a modal to
                // dismiss on every one of them is worse than no confirmation. The
                // session is kept for the same reason — clearing it while staying
                // on the page would mean a reload lost everything.
                if (!quiet) {
                    setSaveNotice({
                        tone: 'ok',
                        text: isEditing
                            ? 'Draft saved. Nobody else sees these changes until you publish.'
                            : `Saved "${widgetName}" as a draft. Only you can see it until you publish it.`,
                    });
                }
                return savedId;
            }
            const err = responseData || await res.json().catch(() => ({ detail: res.statusText }));
            setSaveNotice({ tone: 'error', text: `Could not save: ${err.detail || res.statusText}` });
        } catch (err) {
            setSaveNotice({ tone: 'error', text: `Could not save: ${errorText(err)}` });
        } finally {
            setIsSaving(false);
        }
        return null;
    };

    // Saves what is in the editor first, so what gets published is what is on screen.
    const handlePublishDraft = async () => {
        const missing = !widgetName.trim() ? 'a Widget Name'
            : !widgetDescription.trim() ? 'a Description'
                : (!widgetCategory || widgetCategory === 'Custom') ? 'a Category'
                    : (!widgetDomain || widgetDomain.toLowerCase() === 'custom') ? 'a Domain'
                        : null;
        if (missing) {
            setSaveNotice({ tone: 'error', text: `Fill in ${missing} on the Configuration tab before publishing.` });
            setViewMode('config');
            return;
        }
        setIsPublishingDraft(true);
        try {
            const id = await handleSave(true);
            if (!id) return;
            const out = await publishWidget(id);
            await loadCustomWidgets();
            await refreshStanding(id);
            setSaveNotice({ tone: 'ok', text: `Published v${out.version}. Everyone "${widgetName}" is shared with now sees it.` });
        } catch (err) {
            setSaveNotice({ tone: 'error', text: `Could not publish: ${errorText(err)}` });
        } finally {
            setIsPublishingDraft(false);
        }
    };

    const handleDiscardDraft = async () => {
        if (!editingId) return;
        setIsPublishingDraft(true);
        try {
            await discardWidgetDraft(editingId);
            await loadCustomWidgets();
            // Opening it again leaves a checkpoint of the discarded code in History.
            await openWidget(editingId, false);
            // The id doesn't change, so the effect that refreshes the bar on a new
            // id doesn't run; without this it kept offering Publish and Discard.
            await refreshStanding(editingId);
            setSaveNotice({ tone: 'ok', text: 'Draft discarded. The editor holds the published version again.' });
        } catch (err) {
            setSaveNotice({ tone: 'error', text: `Could not discard the draft: ${errorText(err)}` });
        } finally {
            setIsPublishingDraft(false);
        }
    };

    // Archiving leaves every view that places the widget rendering it; it only
    // leaves the library and the pickers, so it needs no warning beyond saying so.
    const handleArchive = async (archive: boolean) => {
        if (!editingId) return;
        try {
            if (archive) await archiveWidget(editingId);
            else await restoreWidget(editingId);
            await loadCustomWidgets();
            await refreshStanding(editingId);
            setSaveNotice({
                tone: 'ok',
                text: archive
                    ? `"${widgetName}" is archived: out of the Widget Library, still showing on the views that have it.`
                    : `"${widgetName}" is back in the Widget Library.`,
            });
        } catch (err) {
            setSaveNotice({ tone: 'error', text: `Could not ${archive ? 'archive' : 'restore'} the widget: ${errorText(err)}` });
        }
    };

    const handleCertify = async (certified: boolean) => {
        if (!editingId) return;
        try {
            const out = await certifyWidget(editingId, certified);
            await loadCustomWidgets();
            await refreshStanding(editingId);
            setSaveNotice({ tone: 'ok', text: certified ? `Published v${out.version} is certified.` : `v${out.version} is no longer certified.` });
        } catch (err) {
            setSaveNotice({ tone: 'error', text: `Could not change certification: ${errorText(err)}` });
        }
    };

    // Offered only once the code stops reading it: placed copies run the stored
    // query through `props.data.dataSource`, so clearing it under code that still
    // does would blank every one of them.
    const handleRemoveLegacySql = () => {
        setDataSourceType('none');
        setDataSource('');
        setDataSourceSchema(null);
        setDataSourceSample(null);
        setRowEstimate(null);
        setConfigSchema(schema => schema.filter(f => f.key !== DATA_SOURCE_FIELD.key));
    };

    const handleTestDataSource = async () => {
        if (dataSourceType === "none" || dataSourceType === "sql" || !dataSource) return;
        setIsTestingDataSource(true);
        setDataSourceTestError(null);
        setDataSourceTestNote(null);
        setDataSourceSchema(null);
        setDataSourceSample(null);
        setRowEstimate(null);
        try {
            if (dataSourceType === 'api') {
                // From the browser, as the widget will call it — see widgetDataSource.
                let res: Response;
                try {
                    res = await fetch(dataSource);
                } catch (e) {
                    throw new Error(`Couldn't reach it from your browser (${errorText(e)}). If the API doesn't allow requests from this app (CORS), the widget can't call it either.`);
                }
                if (!res.ok) throw new Error(`The API answered HTTP ${res.status} ${res.statusText}`.trim());
                const payload = await res.json();
                setDataSourceSchema(schemaFromJson(payload));
                setDataSourceSample(sampleRows(payload));
                return;
            }
            const res = await fetch('/api/agent/widget/datasource/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    data_source_type: dataSourceType,
                    data_source: dataSource
                })
            });
            const data = await res.json();
            if (res.ok) {
                setDataSourceSchema(data.schema);
                const sample = data.sample;
                setDataSourceSample(sample && (!Array.isArray(sample) || sample.length) ? sampleRows(sample) : null);
                setDataSourceTestNote(typeof data.note === 'string' ? data.note : null);
                // Absent for API sources, and for a query the warehouse wouldn't
                // count. The agent is told "size unknown" in that case rather than
                // being left to assume it is small.
                setRowEstimate(typeof data.row_estimate === 'number' ? data.row_estimate : null);
            } else {
                setDataSourceTestError(data.detail || "Error testing data source");
            }
        } catch (err: any) {
            setDataSourceTestError(err.message || String(err));
        } finally {
            setIsTestingDataSource(false);
        }
    };

    /**
     * Put a picture of the rendered widget in the composer, ready to be sent.
     *
     * Attaching rather than sending is the point: "this column is too narrow" only
     * means something alongside the thing it is describing, and the sentence is
     * the user's to write. Only one screenshot is kept — a second replaces the
     * first, since two pictures of the same widget say nothing extra and the
     * per-conversation attachment limit is small.
     */
    const handleInjectScreenshot = async () => {
        const captureArea = document.getElementById('widget-preview-capture-area');
        if (!captureArea) return;
        setIsCapturing(true);
        clearUploadError();
        try {
            // A Blob straight from the canvas, never `fetch(dataUrl)`: the CSP's
            // connect-src has no `data:`, so the browser refuses that fetch.
            const blob = await toBlob(captureArea, { cacheBust: true, imagePlaceholder: CAPTURE_IMAGE_PLACEHOLDER, pixelRatio: layoutKindRef.current === 'page' ? 0.75 : 1 });
            if (!blob) throw new Error('the browser produced an empty image');

            // Drop the previous screenshot first, so repeatedly grabbing one
            // during a back-and-forth can't exhaust the attachment limit.
            const previous = attachments.filter(a => a.filename.startsWith('widget-screenshot'));
            await Promise.all(previous.map(a => removeAttachment(a.id)));

            const landed = await attachBlob(blob, `widget-screenshot-${Date.now()}.png`);
            if (!landed) return;
            setMessages(prev => [...prev, {
                role: 'system',
                content: 'Screenshot attached. Say what you want changed about it and press send.',
            }]);
        } catch (e) {
            // Unlike the thumbnail taken on save, a failure here is the whole point of
            // the button, so it has to be visible rather than logged. html-to-image
            // rejects with a bare load Event when its intermediate image won't draw.
            const reason = e instanceof Event ? 'the rendered image would not load' : errorText(e);
            setUploadError(`Could not take a picture of the preview (${reason}). A canvas that draws images from another site can't be captured; describe what you see instead.`);
        } finally {
            setIsCapturing(false);
        }
    };

    const handleReset = () => {
        if (!confirm("Are you sure you want to reset the Widget Studio? All unsaved changes will be lost.")) return;
        sessionStorage.removeItem(studioSessionKey());
        // Reset is confirmed, but a misfired one shouldn't be the end of the code.
        pushCheckpoint(codeRef.current, 'Before Reset');
        touchedSettingsRef.current.clear();
        setEditingId(null);
        setWidgetName(DEFAULT_WIDGET_NAME);
        setWidgetDescription("");
        setWidgetCategory("");
        setWidgetDomain("");
        setIsExecutable(false);
        setOpenInNewTabLink("");
        setDataSourceType("none");
        setDataSource("");
        setDataSourceSchema(null);
        setDataSourceSample(null);
        setDataSourceTestNote(null);
        setDefaultW(6);
        setDefaultH(6);
        setLayoutKind('card');
        kindSettledRef.current = false;
        setConfigMode('none');
        setConfigSchema([]);
        // A request another app's link put in the box is what Reset was for: keep it.
        setPrompt(seedNotice ? seedPrompt(seedNotice.link) : "");
        if (seedNotice?.hadWork) setSeedNotice({ ...seedNotice, hadWork: false });
        seedOriginRef.current = seedNotice ? seedNotice.link : null;
        setCode(DEFAULT_WIDGET_CODE);
        setMessages([{
            role: 'assistant',
            content: "Welcome to the Widget Studio! Briefly describe the widget you want to build."
        }]);
        setViewMode('preview');
        setPreviewError(null);
        setRowEstimate(null);
        setAttachments([]);
        setSaveNotice(null);
        setStanding(null);
        setStudioMode('draft');
    };

    // Export the current widget definition (code + all settings) as a portable
    // JSON file so it can be moved between environments or shared, then imported
    // back via the Import button below.
    const handleExport = () => {
        const payload = {
            __type: 'sccc-widget',
            version: 1,
            exported_at: new Date().toISOString(),
            widget: {
                name: widgetName,
                description: widgetDescription,
                help_text: widgetHelpText,
                category: widgetCategory,
                domain: widgetDomain,
                tsx_code: code,
                is_executable: isExecutable,
                open_in_new_tab_link: openInNewTabLink,
                layout_kind: layoutKind,
                data_source_type: dataSourceType,
                data_source: dataSource,
                default_w: defaultW,
                default_h: defaultH,
                configuration_mode: configMode,
                config_schema: configSchema,
            },
        };
        const slug = (widgetName || 'widget').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'widget';
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}.widget.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    const handleImportFile = async (file: File) => {
        try {
            const parsed = JSON.parse(await file.text());
            if (parsed?.__type === 'sccc-view') {
                throw new Error('This is a view file. Import it with Import view… in the sidebar, under New view.');
            }
            // Tolerate either our wrapper ({ widget: {...} }) or a raw widget object.
            const w = (parsed && typeof parsed === 'object' && parsed.widget) ? parsed.widget : parsed;
            if (!w || typeof w !== 'object' || (!w.tsx_code && !w.name)) {
                throw new Error('This does not look like an exported widget file.');
            }
            // An import always creates a NEW widget; clear editingId so Save draft inserts.
            setEditingId(null);
            seedOriginRef.current = null;
            setStanding(null);
            // The imported file's settings were somebody's decision; keep them.
            BASIC_SETTING_KEYS.forEach(markSettingTouched);
            setWidgetName(w.name || 'Imported Widget');
            setWidgetDescription(w.description || '');
            setWidgetHelpText(w.help_text || '');
            setWidgetCategory(w.category || '');
            setWidgetDomain(w.domain || '');
            replaceCode(w.tsx_code || code, `Before importing "${w.name || 'a widget file'}"`);
            setIsExecutable(w.is_executable === true || w.is_executable === 1);
            setOpenInNewTabLink(w.open_in_new_tab_link || '');
            setLayoutKind(w.layout_kind === 'page' ? 'page' : 'card');
            setDataSourceType((w.data_source_type as any) || 'none');
            setDataSource(w.data_source || '');
            setDataSourceSchema(null);
            setDefaultW(w.default_w || 6);
            setDefaultH(w.default_h || 6);
            setConfigMode(w.configuration_mode || 'none');
            let schema: ConfigField[] = [];
            if (Array.isArray(w.config_schema)) schema = w.config_schema;
            else if (typeof w.config_schema === 'string') { try { schema = JSON.parse(w.config_schema); } catch { schema = []; } }
            setConfigSchema(schema || []);
            setViewMode('preview');
            setPreviewError(null);
            setMessages([{ role: 'assistant', content: `Imported "${w.name || 'widget'}" from file. Review it, then Save draft to keep it as a new widget.` }]);
        } catch (e: any) {
            alert(`Could not import widget: ${e.message || e}`);
        }
    };


    const previewWidget = previewComponent ? (
        <WidgetErrorBoundary
            resetKey={previewComponent}
            onReset={handleReloadPreview}
            onError={(err) => {
                renderCrashedRef.current = true;
                // Its own budget, not the compile one: a render
                // crash only happens *after* a successful
                // compile, which resets that counter — so
                // sharing it would mean no limit at all, and a
                // widget that throws every render would
                // generate, crash and generate again forever.
                if (isGenerating || renderRetryCountRef.current >= MAX_AUTO_RETRIES
                    || codeRef.current === stoppedCodeRef.current) return;
                renderRetryCountRef.current += 1;
                setTimeout(() => handleGenerate(
                    err.message || String(err),
                    { errorKind: 'render' },
                ), 1000);
            }}
        >
            <ExecuteActionPropInjector>
                {React.createElement(previewComponent as any, {
                    id: "preview-widget",
                    app: previewApp.app,
                    data: {
                        dataSource: dataSource,
                        dataSourceType: dataSourceType,
                        ...(configSchema || []).reduce((acc, field) => {
                            if (field.key && field.type === 'link') {
                                acc[field.key] = standInLink(configSchema.filter(f => f.type === 'link').indexOf(field));
                            } else if (field.key) {
                                // Attempt to map back to number if type is number, though string will usually suffice for preview
                                acc[field.key] = field.type === 'number' && field.defaultValue ? Number(field.defaultValue) : field.defaultValue;
                            }
                            return acc;
                        }, {} as Record<string, any>),
                        username: username,
                        variables: variables,
                        setVariable: setVariable
                    }
                })}
            </ExecuteActionPropInjector>
        </WidgetErrorBoundary>
    ) : null;

    // Published mode shows the latest published version, as the library holds it
    // under the widget's plain id (a manager's draft is registered beside it).
    const publishedCandidate = studioMode === 'published' && editingId ? widgetRegistry[editingId] : undefined;
    const publishedDef = publishedCandidate && !publishedCandidate.isDraft ? publishedCandidate : undefined;
    const shownWidget = (
        <LinkStateContext.Provider value={previewLinkState}>
            <WidgetInstanceContext.Provider value="preview-widget">
                {publishedDef ? (
                    <WidgetErrorBoundary resetKey={publishedDef.component}>
                        <ExecuteActionPropInjector>
                            {React.createElement(publishedDef.component, {
                                id: 'preview-widget',
                                app: previewApp.app,
                                data: { ...(publishedDef.defaultProps || {}), username, variables, setVariable },
                            })}
                        </ExecuteActionPropInjector>
                    </WidgetErrorBoundary>
                ) : previewWidget}
            </WidgetInstanceContext.Provider>
        </LinkStateContext.Provider>
    );

    return (
        <div className="flex h-full w-full bg-slate-900 text-slate-100 overflow-hidden font-sans">
            {/* LEFT PANE: Chat Interface (1/3 width) */}
            <div className="w-1/3 flex flex-col border-r border-slate-700 bg-slate-800">
                <div className="p-4 border-b border-slate-700 bg-slate-900 flex justify-between items-center h-14">
                    <div className="flex items-center gap-2 text-indigo-400 font-semibold tracking-wide">
                        <Terminal size={18} />
                        <span>Widget Studio</span>
                    </div>
                    {/* Only what's about the agent and this chat belongs up here; anything
                        about the widget itself sits with the workspace on the right. Reset
                        is here because it starts a new conversation, and in the ⋯ menu
                        people couldn't find it. Not mid-turn: the agent would go on to
                        write its code into the cleared studio. */}
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleReset}
                            disabled={isGenerating}
                            title="Reset: clear the studio to start a new widget. A snapshot of the code is kept in History."
                            className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium rounded-md text-slate-300 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                            <Eraser size={14} />
                            Reset
                        </button>
                        <div className="relative">
                            <button
                                onClick={() => setShowAgentPrefs(v => !v)}
                                title="Agent settings"
                                className={`flex items-center justify-center p-1.5 rounded-md transition-colors ${showAgentPrefs ? 'bg-indigo-600 text-white' : 'text-slate-300 bg-slate-700 hover:bg-slate-600'}`}>
                                <Sliders size={14} />
                            </button>
                            {showAgentPrefs && (
                                <>
                                    {/* Click-away, behind the panel: a popover this small is more
                                        annoying to dismiss with a second click on the gear. */}
                                    <div className="fixed inset-0 z-30" onClick={() => setShowAgentPrefs(false)} />
                                    <div className="absolute right-0 top-full mt-2 z-40 w-72 rounded-lg border border-slate-600 bg-slate-800 p-3 shadow-xl">
                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-2">Agent settings</div>
                                        <label className="flex gap-2 cursor-pointer py-1.5">
                                            <input
                                                type="checkbox"
                                                checked={agentPrefs.reviewAfterChange}
                                                onChange={e => setAgentPrefs(p => ({ ...p, reviewAfterChange: e.target.checked }))}
                                                className="mt-0.5 accent-indigo-500"
                                            />
                                            <span className="text-xs">
                                                <span className="font-medium text-slate-200">Conduct review after change</span>
                                                <span className="block text-slate-400 mt-0.5">
                                                    Once new code compiles, the agent re-reads it for broken behaviour,
                                                    layout and styling problems, and fixes what it finds. It then suggests
                                                    what would make the widget better without building it. Slower, and it
                                                    costs an extra turn.
                                                </span>
                                            </span>
                                        </label>
                                        <label className="flex gap-2 cursor-pointer py-1.5">
                                            <input
                                                type="checkbox"
                                                checked={agentPrefs.askQuestions}
                                                onChange={e => setAgentPrefs(p => ({ ...p, askQuestions: e.target.checked }))}
                                                className="mt-0.5 accent-indigo-500"
                                            />
                                            <span className="text-xs">
                                                <span className="font-medium text-slate-200">Ask before large builds</span>
                                                <span className="block text-slate-400 mt-0.5">
                                                    On a big or vague request the agent asks a couple of questions first
                                                    instead of guessing and building the wrong widget.
                                                </span>
                                            </span>
                                        </label>
                                        <div className="py-1.5 text-xs">
                                            <span className="font-medium text-slate-200">Genie</span>
                                            <div role="radiogroup" aria-label="Genie" className="mt-1 grid grid-cols-3 gap-1">
                                                {GENIE_PERMISSIONS.map(option => (
                                                    <button
                                                        key={option.value}
                                                        type="button"
                                                        role="radio"
                                                        aria-checked={agentPrefs.geniePermission === option.value}
                                                        onClick={() => setAgentPrefs(p => ({ ...p, geniePermission: option.value }))}
                                                        className={`px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                                                            agentPrefs.geniePermission === option.value
                                                                ? 'bg-indigo-600 text-white'
                                                                : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                                                        }`}
                                                    >
                                                        {option.label}
                                                    </button>
                                                ))}
                                            </div>
                                            <span className="block text-slate-400 mt-1">
                                                The agent can ask Genie what a business term means here, as you.
                                                Ask each time shows you the question and why before it is sent; a
                                                message telling it to ask Genie is your OK for that turn.
                                            </span>
                                        </div>
                                        <div className="mt-1 pt-2 border-t border-slate-700 text-[10px] text-slate-500">
                                            Saved in this browser.
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </div>

                {/* Chat History */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {messages.map((m, i) => (
                        <div key={i} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                            <div className={`max-w-[85%] rounded-lg p-3 text-sm shadow-sm ${m.role === 'user' ? 'bg-indigo-600 text-white rounded-br-none' :
                                m.role === 'system' ? 'bg-slate-700/50 text-slate-300 border border-slate-600/50 rounded-bl-none' :
                                    'bg-slate-700 text-slate-200 rounded-bl-none border border-slate-600'
                                }`}>
                                <SentAttachments files={m.attachments || []} />
                                {m.thinking && (
                                    <ThinkingDisclosure text={m.thinking} label="Thoughts" defaultOpen={false} variant="dark" />
                                )}
                                <div className="prose prose-sm prose-invert max-w-none prose-p:my-1 prose-headings:my-2 prose-ul:my-1 prose-li:my-0">
                                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={DARK_CHAT_MARKDOWN}>
                                        {displayText(m.content)}
                                    </ReactMarkdown>
                                </div>
                                {/* The question stays readable on every turn, as a record of
                                    what was asked; only the newest can still be answered. */}
                                {m.genieRequest && (
                                    <GenieApproval
                                        held={m.genieRequest}
                                        onDecide={i === messages.length - 1 && !isGenerating ? handleGenieDecision : undefined}
                                    />
                                )}
                                {/* Only the newest question set is answerable — an older one has
                                    already been answered or abandoned. */}
                                {m.questions && m.questions.length > 0 && i === messages.length - 1 && !isGenerating && (
                                    <button
                                        onClick={() => handleGenerate(undefined, {
                                            allowClarify: false,
                                            overridePrompt: `${lastRequestRef.current} — go ahead and pick sensible defaults for anything you asked about.`,
                                        })}
                                        className="mt-2 px-2.5 py-1 text-xs font-medium rounded-md bg-slate-600 hover:bg-slate-500 text-slate-100 transition-colors"
                                    >
                                        Build it anyway
                                    </button>
                                )}
                                {/* Only on the newest turn: once the widget has moved on, what
                                    the review suggested may no longer be what it would say. */}
                                {m.suggestions && m.suggestions.length > 0 && i === messages.length - 1 && !isGenerating && (
                                    <div className="mt-2.5 pt-2.5 border-t border-slate-600">
                                        <p className="text-[11px] uppercase tracking-wide text-slate-400 mb-1.5">
                                            Do next
                                        </p>
                                        <div className="flex flex-wrap gap-1.5">
                                            {m.suggestions.map((s, n) => (
                                                <button
                                                    key={n}
                                                    onClick={() => applySuggestion(s)}
                                                    title={s.prompt}
                                                    className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                                                        s.kind === 'fix'
                                                            ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40'
                                                            : 'bg-slate-600 hover:bg-slate-500 text-slate-100 border border-slate-500'
                                                    }`}
                                                >
                                                    {s.kind === 'fix' ? <Wrench size={12} /> : <Lightbulb size={12} />}
                                                    {s.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    ))}
                    {isGenerating && (
                        <div className="flex items-start">
                            <div className="bg-slate-700 text-slate-400 rounded-lg p-3 rounded-bl-none text-sm border border-slate-600 max-w-[90%]">
                                <div className="flex items-center gap-2">
                                    <RefreshCw size={14} className="animate-spin" />
                                    <span>
                                        {stages.length
                                            ? `Working through ${stages.length} steps`
                                            : 'Generating widget'}
                                        {elapsed ? ` — ${elapsed}s` : ''}...
                                    </span>
                                </div>
                                {liveThinking.length > 0 && (
                                    <div className="mt-2">
                                        <ThinkingDisclosure
                                            text={liveThinking.join('\n')}
                                            label="Thinking…"
                                            defaultOpen
                                            variant="dark"
                                        />
                                    </div>
                                )}
                                {stages.length > 0 && (
                                    <ul className="mt-2 space-y-1">
                                        {stages.map((stage, i) => (
                                            <li key={i} className="flex items-start gap-2 text-xs">
                                                <StageMark status={stage.status} />
                                                <span className={
                                                    stage.status === 'done' ? 'text-slate-300'
                                                        : stage.status === 'running' ? 'text-indigo-300'
                                                            : stage.status === 'failed' ? 'text-amber-400'
                                                                : 'text-slate-500'
                                                }>
                                                    {stage.title}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {stages.length > 0 && (
                                    <button
                                        onClick={handleStopGeneration}
                                        disabled={stopping}
                                        className="mt-2 text-xs text-slate-400 hover:text-slate-200 underline disabled:no-underline disabled:text-slate-500"
                                    >
                                        {stopping ? 'Stopping after this step…' : 'Stop after this step'}
                                    </button>
                                )}
                                {elapsed >= 90 && stages.length === 0 && (
                                    <div className="mt-1 text-xs text-slate-500">a large change can take a few minutes</div>
                                )}
                            </div>
                        </div>
                    )}
                    <div ref={messagesEndRef} />
                </div>

                {/* Input Area */}
                <div className="p-4 border-t border-slate-700 bg-slate-800/50">
                    {seedNotice && (
                        <div className="mb-2 flex items-start gap-1.5 rounded-md border border-indigo-900/60 bg-indigo-950/40 px-2 py-1.5 text-[11px] text-indigo-200">
                            <span className="flex-1 break-words">
                                Started from {seedNotice.link.sourceName}: a request about <span className="font-mono">{seedNotice.link.asset}</span> is in the message box. Read it and press send when it says what you want.
                                {seedNotice.hadWork && ' The widget you already had open is still here; to start a new one instead, Reset first, then send.'}
                                {seedNotice.backAllowed && seedNotice.link.back && (
                                    <>
                                        {' '}
                                        <a href={seedNotice.link.back} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 underline hover:text-white">
                                            View in {seedNotice.link.sourceName} <ExternalLink size={11} />
                                        </a>
                                    </>
                                )}
                            </span>
                            <button type="button" onClick={() => setSeedNotice(null)} title="Dismiss" className="p-0.5 hover:text-white">
                                <X size={12} />
                            </button>
                        </div>
                    )}
                    {/* Data source context pill */}
                    {dataSourceType !== 'none' && dataSource && (
                        <div className="mb-2 flex items-center gap-2 px-3 py-1.5 bg-slate-700/60 border border-slate-600 rounded-md text-xs text-slate-300">
                            <span className={`px-1.5 py-0.5 rounded font-mono font-bold text-[10px] ${dataSourceType === 'sql' ? 'bg-indigo-900 text-indigo-300' : dataSourceType === 'databricks_api' ? 'bg-orange-900 text-orange-300' : 'bg-emerald-900 text-emerald-300'}`}>
                                {dataSourceType === 'databricks_api' ? 'DATABRICKS API' : dataSourceType.toUpperCase()}
                            </span>
                            <span className="truncate text-slate-400 font-mono">{dataSource.replace(/\s+/g, ' ').slice(0, 80)}{dataSource.length > 80 ? '…' : ''}</span>
                            {rowEstimate !== null && (
                                <span className="ml-auto shrink-0 text-slate-400" title="Rows this query returns. The agent uses this to decide whether to page in SQL or in the browser.">
                                    {rowEstimate.toLocaleString()} rows
                                </span>
                            )}
                        </div>
                    )}
                    {uploadError && (
                        <div className="mb-2 flex items-start gap-1.5 rounded-md border border-rose-900/50 bg-rose-950/40 px-2 py-1.5 text-[11px] text-rose-300">
                            <AlertCircle size={13} className="mt-px shrink-0" />
                            <span className="flex-1 break-words">{uploadError}</span>
                            <button type="button" onClick={clearUploadError} title="Dismiss" className="p-0.5 hover:text-rose-200">
                                <X size={12} />
                            </button>
                        </div>
                    )}
                    {attachments.length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-1.5">
                            {attachments.map(file => (
                                <AttachmentChip key={file.id} file={file} onRemove={removeAttachment} variant="dark" />
                            ))}
                        </div>
                    )}
                    <div className="flex border border-slate-600 rounded-md bg-slate-900 focus-within:border-indigo-500 ring-1 focus-within:ring-indigo-500 overflow-hidden transition-all shadow-inner items-end">
                        <input
                            ref={attachInputRef}
                            type="file"
                            multiple
                            className="hidden"
                            accept=".csv,.tsv,.xlsx,.xlsm,.json,.ndjson,.pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp,.gif"
                            onChange={e => {
                                if (e.target.files?.length) attachFiles(e.target.files);
                                // Reset so re-picking the same file still fires a change.
                                e.target.value = '';
                            }}
                        />
                        <button
                            onClick={() => attachInputRef.current?.click()}
                            disabled={isUploading}
                            title="Attach a spreadsheet, document, or screenshot for the agent to read. You can also paste a screenshot into the message box."
                            className="px-3 py-3 self-stretch text-slate-400 hover:text-indigo-400 disabled:opacity-40 transition-colors"
                        >
                            {isUploading ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
                        </button>
                        <textarea
                            ref={composerRef}
                            className="flex-1 bg-transparent border-none px-4 py-3 text-sm focus:outline-none text-slate-200 placeholder-slate-500 resize-none min-h-[44px] max-h-32 overflow-y-auto"
                            placeholder="Create a bar chart showing total sales..."
                            value={prompt}
                            onChange={e => setPrompt(e.target.value)}
                            onPaste={e => {
                                const files = pastedFiles(e.clipboardData);
                                if (!files.length) return;
                                e.preventDefault();
                                attachFiles(files);
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    // Neither sends nor stops mid-turn: a second job
                                    // would race this one for the editor.
                                    if (!isGenerating) handleGenerate();
                                }
                            }}
                            rows={1}
                        />
                        <SendStopButton
                            variant="dark"
                            running={isGenerating}
                            canSend={!!prompt}
                            onSend={() => handleGenerate()}
                            onStop={handleStopNow}
                            stopTitle="Stop now"
                            className="px-4 py-3 self-stretch"
                        />
                    </div>
                </div>
            </div>

            {/* RIGHT PANE: Workspace (2/3 width) */}
            <div className="w-2/3 flex flex-col bg-slate-900">
                {/* With the sidebar open at 1280px this pane is about 680px wide, which
                    is why the tab icons wait for 2xl, and Publish and Share sit on a
                    bar of their own below. */}
                <div className="flex border-b border-slate-800 bg-slate-900/50 px-4 pt-2 gap-2 h-14 items-end">
                    <button
                        className={`px-3 2xl:px-4 py-2 border-b-2 font-medium text-sm whitespace-nowrap flex items-center gap-2 transition-colors ${viewMode === 'preview' ? 'border-indigo-500 text-indigo-400 bg-slate-800/50' : 'border-transparent text-slate-400 hover:text-slate-300'}`}
                        onClick={() => setViewMode('preview')}
                    >
                        <Eye size={14} className="hidden 2xl:block" /> Live Preview
                    </button>
                    <button
                        className={`px-3 2xl:px-4 py-2 border-b-2 font-medium text-sm whitespace-nowrap flex items-center gap-2 transition-colors ${viewMode === 'code' ? 'border-indigo-500 text-indigo-400 bg-slate-800/50' : 'border-transparent text-slate-400 hover:text-slate-300'}`}
                        onClick={() => setViewMode('code')}
                    >
                        <Code size={14} className="hidden 2xl:block" /> TSX Editor
                    </button>
                    <button
                        className={`px-3 2xl:px-4 py-2 border-b-2 font-medium text-sm whitespace-nowrap flex items-center gap-2 transition-colors ${viewMode === 'config' ? 'border-indigo-500 text-indigo-400 bg-slate-800/50' : 'border-transparent text-slate-400 hover:text-slate-300'}`}
                        onClick={() => setViewMode('config')}
                    >
                        <Settings size={14} className="hidden 2xl:block" /> Configuration
                    </button>

                    <div className="ml-auto mb-1 flex shrink-0 items-center gap-1">
                        <button
                            onClick={() => setShowHistory(v => !v)}
                            className={`h-8 px-1.5 flex items-center gap-1 rounded-md text-xs border transition-colors ${showHistory ? 'bg-indigo-600 border-indigo-500 text-white' : 'text-slate-300 bg-slate-800 border-slate-700 hover:bg-slate-700 hover:text-white'}`}
                            title="History: restore an earlier version of this widget's code"
                            aria-label={checkpoints.length ? `History, ${checkpoints.length} snapshots` : 'History'}
                        >
                            <History size={14} />
                            {checkpoints.length > 0 && <span>{checkpoints.length}</span>}
                        </button>
                        <button
                            onClick={handleReloadPreview}
                            disabled={!code}
                            className="h-8 px-1.5 flex items-center rounded-md text-slate-300 bg-slate-800 border border-slate-700 hover:bg-slate-700 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                            title="Reload: recompile and remount the widget so mount-time data loads fire again"
                            aria-label="Reload"
                        >
                            <RefreshCw size={14} />
                        </button>

                        <span className="mx-1 h-5 w-px bg-slate-700" aria-hidden="true" />

                        <div className="relative">
                            <input
                                ref={importInputRef}
                                type="file"
                                accept="application/json,.json"
                                className="hidden"
                                onChange={e => { const f = e.target.files?.[0]; if (f) handleImportFile(f); e.target.value = ''; }}
                            />
                            <button
                                onClick={() => setShowWidgetMenu(v => !v)}
                                className={`h-8 px-1.5 flex items-center rounded-md border transition-colors ${showWidgetMenu ? 'bg-slate-700 border-slate-600 text-white' : 'text-slate-300 bg-slate-800 border-slate-700 hover:bg-slate-700 hover:text-white'}`}
                                title="More widget actions"
                                aria-label="More widget actions"
                                aria-haspopup="menu"
                                aria-expanded={showWidgetMenu}
                            >
                                <MoreHorizontal size={14} />
                            </button>
                            {showWidgetMenu && (
                                <>
                                    <div className="fixed inset-0 z-30" onClick={() => setShowWidgetMenu(false)} />
                                    <div role="menu" className="absolute right-0 top-full mt-2 z-40 w-52 rounded-lg border border-slate-600 bg-slate-800 py-1 shadow-xl">
                                        <button
                                            role="menuitem"
                                            onClick={() => { setShowWidgetMenu(false); importInputRef.current?.click(); }}
                                            className="w-full px-3 py-2 flex items-center gap-2 text-left text-sm text-slate-200 hover:bg-slate-700 transition-colors"
                                        >
                                            <Upload size={14} className="text-slate-400" /> Import from file…
                                        </button>
                                        <button
                                            role="menuitem"
                                            onClick={() => { setShowWidgetMenu(false); handleExport(); }}
                                            className="w-full px-3 py-2 flex items-center gap-2 text-left text-sm text-slate-200 hover:bg-slate-700 transition-colors"
                                        >
                                            <Download size={14} className="text-slate-400" /> Export to file
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>

                        <button
                            onClick={() => { void handleSave(); }}
                            disabled={isSaving || isPublishingDraft}
                            title="Save your work as a draft. Nobody else sees it until you publish."
                            className={`h-8 flex items-center gap-1.5 px-3 text-sm whitespace-nowrap rounded-md transition-colors font-medium disabled:cursor-not-allowed ${isSaving ? 'bg-indigo-400 text-indigo-100' : 'bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 disabled:hover:bg-indigo-600'}`}>
                            {isSaving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
                            {isSaving ? 'Saving…' : 'Save draft'}
                        </button>
                        {/* Saving keeps you here, so leaving needs its own button —
                            and it is the only exit that clears the widget the
                            studio was opened on. */}
                        <button
                            onClick={onClose}
                            title="Close the studio and go back to your dashboard"
                            aria-label="Close the studio"
                            className="h-8 px-1.5 flex items-center text-slate-300 bg-slate-800 border border-slate-700 hover:bg-slate-700 hover:text-white rounded-md transition-colors">
                            <X size={14} />
                        </button>
                    </div>
                </div>

                {editingId && standing && (
                    <div className="shrink-0 flex items-center gap-2 px-4 py-1.5 border-b border-slate-800 bg-slate-900/80">
                        <DraftBar
                            variant="dark"
                            state={standing.access === 'MANAGE' ? standing.state : undefined}
                            mode={studioMode}
                            onModeChange={setStudioMode}
                            onPublish={() => { void handlePublishDraft(); }}
                            onDiscard={handleDiscardDraft}
                            busy={isSaving || isPublishingDraft}
                        />
                        <div className="ml-auto flex items-center gap-1">
                            {standing.archived && (
                                <span
                                    title={`${archiveNote(standing.archived)} Out of the Widget Library; views that have it still show it.`}
                                    className="h-7 px-2 flex items-center gap-1.5 rounded-md text-xs font-medium border bg-amber-500/15 text-amber-300 border-amber-500/30"
                                >
                                    <Archive size={13} />
                                    Archived
                                </span>
                            )}
                            {standing.access === 'MANAGE' && (
                                <button
                                    onClick={() => { void handleArchive(!standing.archived); }}
                                    title={standing.archived
                                        ? 'Put it back in the Widget Library for everyone it is shared with'
                                        : 'Take it out of the Widget Library. Views that have it keep showing it, and you can restore it.'}
                                    className="h-7 px-2 flex items-center gap-1.5 rounded-md text-xs font-medium text-slate-300 bg-slate-800 border border-slate-700 hover:bg-slate-700 hover:text-white transition-colors"
                                >
                                    {standing.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                                    {standing.archived ? 'Restore' : 'Archive'}
                                </button>
                            )}
                            {standing.access === 'MANAGE' && standing.publishedVersion && (
                                <button
                                    onClick={() => { void handleCertify(!standing.certified); }}
                                    title={standing.certified
                                        ? `Published v${standing.publishedVersion} is certified as reviewed. Click to withdraw that.`
                                        : `Certify published v${standing.publishedVersion} as reviewed. A new version starts uncertified.`}
                                    className={`h-7 px-2 flex items-center gap-1.5 rounded-md text-xs font-medium border transition-colors ${standing.certified ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25' : 'text-slate-300 bg-slate-800 border-slate-700 hover:bg-slate-700 hover:text-white'}`}
                                >
                                    <ShieldCheck size={13} />
                                    {standing.certified ? 'Certified' : 'Certify'}
                                </button>
                            )}
                            {standing.access && (
                                <button
                                    onClick={() => setShowShare(true)}
                                    title={standing.access === 'MANAGE' ? 'Choose who can use or manage this widget' : 'See who this widget is shared with'}
                                    className="h-7 px-2 flex items-center gap-1.5 rounded-md text-xs font-medium text-slate-300 bg-slate-800 border border-slate-700 hover:bg-slate-700 hover:text-white transition-colors"
                                >
                                    <Share2 size={13} />
                                    Share
                                </button>
                            )}
                        </div>
                    </div>
                )}
                {showShare && editingId && standing && (
                    <ShareDialog
                        objectType="widget"
                        objectId={editingId}
                        name={widgetName}
                        published={standing.state !== 'draft_only'}
                        onClose={() => setShowShare(false)}
                        onChanged={() => { void loadCustomWidgets(); }}
                    />
                )}

                {/* Feedback on Save or Publish sits next to the button that caused
                    it, not over the chat. */}
                {saveNotice && (
                    <div className={`px-4 py-2 text-xs flex items-start gap-2 border-b ${saveNotice.tone === 'ok'
                        ? 'bg-emerald-950/40 border-emerald-900/50 text-emerald-300'
                        : 'bg-rose-950/40 border-rose-900/50 text-rose-300'}`}>
                        {saveNotice.tone === 'ok' ? <Check size={13} className="mt-0.5 shrink-0" /> : <AlertTriangle size={13} className="mt-0.5 shrink-0" />}
                        <span className="flex-1 break-words">{saveNotice.text}</span>
                        <button onClick={() => setSaveNotice(null)} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
                            <X size={12} />
                        </button>
                    </div>
                )}

                <div className="flex-1 relative overflow-hidden bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCI+CjxjaXJjbGUgY3g9IjIiIGN5PSIyIiByPSIxIiBmaWxsPSJyZ2JhKDI1NSwyNTUsMjU1LDAuMDMpIi8+Cjwvc3ZnPg==')]">
                    {viewMode === 'preview' ? (
                        <div className="absolute inset-0 flex flex-col">
                        <div className="shrink-0 flex items-center gap-3 px-4 py-2 border-b border-slate-800 bg-slate-900/80 text-xs text-slate-400">
                            <div role="radiogroup" aria-label="Widget kind" className="flex rounded-md border border-slate-700 overflow-hidden">
                                {(['card', 'page'] as const).map(kind => (
                                    <button
                                        key={kind}
                                        role="radio"
                                        aria-checked={layoutKind === kind}
                                        onClick={() => setLayoutKind(kind)}
                                        className={`px-2.5 py-1 transition-colors ${layoutKind === kind ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}
                                    >
                                        {kind === 'card' ? 'Card' : 'Page'}
                                    </button>
                                ))}
                            </div>
                            {publishedDef ? (
                                <span className="text-amber-300/90 truncate" title="Switch to Draft to see and change your working copy">
                                    Published v{standing?.publishedVersion}: what people it’s shared with see. Read-only.
                                </span>
                            ) : (
                                <span className="text-slate-500 truncate">
                                    {layoutKind === 'page' ? 'Fills a whole tab of a view, under its header and tabs.' : 'A card on a tab, alongside other widgets.'}
                                </span>
                            )}
                            {layoutKind === 'page' && (
                                <div role="radiogroup" aria-label="Preview width" className="ml-auto flex rounded-md border border-slate-700 overflow-hidden shrink-0">
                                    {PAGE_WIDTHS.map(w => (
                                        <button
                                            key={w.id}
                                            role="radio"
                                            aria-checked={pageWidth === w.id}
                                            onClick={() => setPageWidth(w.id)}
                                            title={`${w.px}px wide. Classes like md: and lg: still follow your browser window, not this frame.`}
                                            className={`px-2.5 py-1 transition-colors ${pageWidth === w.id ? 'bg-slate-700 text-white' : 'text-slate-300 hover:bg-slate-800'}`}
                                        >
                                            {w.label}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                        {/* The card is centred with auto margins, not justify-center: a
                            centred item wider than its scroller overflows to the left as
                            well, and nothing can scroll there, so it shows clipped and
                            off-centre. Auto margins drop to zero instead and it scrolls. */}
                        <div ref={previewPaneRef} className="flex-1 min-h-0 p-8 overflow-auto w-full flex items-start justify-start">
                            <div className={`min-h-min pb-16 ${layoutKind === 'page' ? 'w-full min-w-0' : 'min-w-min mx-auto'}`}>
                                {previewError && !publishedDef ? (
                                    <div className="w-full max-w-2xl bg-rose-950/40 border border-rose-900/50 rounded-xl p-6 text-rose-200">
                                        <div className="flex items-center gap-2 mb-4">
                                            <AlertCircle className="text-rose-500" size={24} />
                                            <h3 className="font-semibold text-lg">Compilation Error</h3>
                                        </div>
                                        <pre className="text-sm overflow-x-auto whitespace-pre-wrap p-4 bg-black/30 rounded-lg border border-rose-900/20">{previewError}</pre>
                                    </div>
                                ) : (previewComponent || publishedDef) ? (
                                    <div className={layoutKind === 'page' ? 'w-full' : 'min-w-min min-h-min'}>
                                        {layoutKind === 'page' ? (
                                            <PagePreview title={widgetName} width={pageWidth} app={previewApp.app} note={previewApp.note} onShowHome={previewApp.showHome}>
                                                {shownWidget}
                                            </PagePreview>
                                        ) : (
                                            <div
                                                id="widget-preview-capture-area"
                                                style={{
                                                    // Assume ~80px width per grid column, ~60px height per row to give a rough feel for Grid layout.
                                                    width: `${Math.max(300, defaultW * 80)}px`,
                                                    height: `${Math.max(200, defaultH * 60)}px`,
                                                    maxWidth: previewRoom && previewRoom > 0 ? previewRoom : undefined,
                                                    resize: 'both',
                                                    overflow: 'auto'
                                                }}
                                                className="bg-gray-100 rounded-xl shadow-2xl overflow-hidden flex flex-col border border-gray-300 pb-1 pr-1"
                                            >
                                                <BaseWidget
                                                    id="preview-widget"
                                                    title={widgetName}
                                                    helpText={widgetHelpText}
                                                    className="h-full w-full"
                                                    onConfigure={configMode !== 'none' ? () => setViewMode('config') : undefined}
                                                    customActions={openInNewTabLink ? (
                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                window.open(openInNewTabLink, '_blank');
                                                            }}
                                                            className="text-gray-400 hover:text-brand-blue transition-colors"
                                                            title="Open in New Tab"
                                                        >
                                                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
                                                        </button>
                                                    ) : undefined}
                                                >
                                                    {shownWidget}
                                                </BaseWidget>
                                            </div>
                                        )}
                                        {/* Under the widget, because what it captures is the widget
                                            as drawn — including the resize the user just did. */}
                                        <div className="mt-3 flex items-center gap-2">
                                            <button
                                                onClick={handleInjectScreenshot}
                                                disabled={isCapturing || isUploading}
                                                title="Attach a picture of the widget as it looks now to your next message"
                                                className="flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-medium text-slate-300 bg-slate-800 border border-slate-700 hover:bg-slate-700 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                                            >
                                                {isCapturing
                                                    ? <Loader2 size={13} className="animate-spin" />
                                                    : <Camera size={13} />}
                                                {isCapturing ? 'Capturing…' : 'Send screenshot to agent'}
                                            </button>
                                            <span className="text-[11px] text-slate-500">
                                                Then describe what to change about what it sees.
                                            </span>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="w-full max-w-2xl bg-slate-800 rounded-xl border border-slate-700 p-8 shadow-2xl flex flex-col items-center justify-center gap-4 text-center">
                                        <RefreshCw size={32} className="text-indigo-500 mb-2 animate-spin" />
                                        <h3 className="text-lg font-medium text-slate-200">Evaluating Component...</h3>
                                    </div>
                                )}
                            </div>
                        </div>
                        </div>
                    ) : viewMode === 'code' ? (
                        <CodeEditor
                            className="absolute inset-0 bg-[#1e1e1e]"
                            language="tsx"
                            value={code}
                            onChange={handleCodeEdit}
                            ariaLabel="Widget TSX source"
                        />
                    ) : (
                        <div className="absolute inset-0 flex items-start justify-center p-8 overflow-y-auto w-full h-full">
                            <div className="w-full max-w-3xl bg-slate-800 border border-slate-700 rounded-xl p-8 shadow-xl space-y-6">
                                <h2 className="text-xl font-semibold text-slate-100 border-b border-slate-700 pb-4">Widget Configuration</h2>

                                <div className="grid grid-cols-2 gap-6">
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Widget Name</label>
                                        <input
                                            value={widgetName} onChange={e => { markSettingTouched('name'); setWidgetName(e.target.value); }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                        />
                                    </div>
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Description</label>
                                        <textarea
                                            value={widgetDescription} onChange={e => { markSettingTouched('description'); setWidgetDescription(e.target.value); }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500 resize-none h-24"
                                        />
                                    </div>
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Help Text (Optional)</label>
                                        <textarea
                                            value={widgetHelpText} onChange={e => { markSettingTouched('helpText'); setWidgetHelpText(e.target.value); }}
                                            placeholder="Markdown supported. Provide instructions on how to use this widget."
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500 resize-none h-24"
                                        />
                                    </div>
                                    {taxonomyError && (
                                        <div className="col-span-2 flex items-start justify-between gap-4 bg-amber-950/40 border border-amber-800/60 rounded-lg px-3 py-2.5">
                                            <div className="text-xs text-amber-200">
                                                <p className="font-medium">Couldn't load categories and domains.</p>
                                                <p className="text-amber-300/80 mt-0.5">{taxonomyError}</p>
                                            </div>
                                            <button
                                                onClick={loadTaxonomy}
                                                disabled={isLoadingTaxonomy}
                                                className="shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-900/60 hover:bg-amber-900 disabled:opacity-50 border border-amber-700/60 rounded-md text-xs text-amber-100"
                                            >
                                                <RefreshCw size={12} className={isLoadingTaxonomy ? 'animate-spin' : ''} /> Retry
                                            </button>
                                        </div>
                                    )}
                                    <div>
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Category</label>
                                        <select
                                            value={widgetCategory === 'Custom' ? '' : widgetCategory} onChange={e => { markSettingTouched('category'); setWidgetCategory(e.target.value); }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                        >
                                            <option value="" disabled>{isLoadingTaxonomy ? 'Loading categories…' : 'Select a Category...'}</option>
                                            {availableCategories.map(c => (
                                                <option key={c} value={c}>{c}</option>
                                            ))}
                                            {/* If a widget already references a category that is no longer managed,
                                                still expose it so the editor can keep the selection. */}
                                            {widgetCategory && widgetCategory !== 'Custom' && !availableCategories.includes(widgetCategory) && (
                                                <option value={widgetCategory}>{widgetCategory} (legacy)</option>
                                            )}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Domain</label>
                                        <select
                                            value={widgetDomain === 'Custom' ? '' : widgetDomain} onChange={e => { markSettingTouched('domain'); setWidgetDomain(e.target.value); }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                        >
                                            <option value="" disabled>Select a Domain...</option>
                                            {availableDomains.map(d => (
                                                <option key={d} value={d}>{d}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Default Width (cols)</label>
                                        <input
                                            type="number" min="1" max="12"
                                            value={defaultW} onChange={e => { markSettingTouched('defaultW'); setDefaultW(parseInt(e.target.value)); }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                        />
                                        <p className="text-xs text-slate-500 mt-1">Grid width representation (1-12)</p>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Default Height (rows)</label>
                                        <input
                                            type="number" min="1" max="12"
                                            value={defaultH} onChange={e => { markSettingTouched('defaultH'); setDefaultH(parseInt(e.target.value)); }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                        />
                                        <p className="text-xs text-slate-500 mt-1">Grid height representation (1-12)</p>
                                    </div>
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Data Source</label>
                                        {dataSourceType === 'sql' ? (
                                            <div className="space-y-3 p-4 border border-amber-800/60 rounded-lg bg-amber-950/20">
                                                <div className="text-sm font-medium text-amber-200">Legacy SQL data source</div>
                                                <p className="text-xs text-slate-400">
                                                    The studio no longer offers a SQL data source: queries live in the widget's code, and the agent runs and checks them itself.
                                                    This widget was saved with one, so it is kept as it is and every copy already placed on a view keeps working.
                                                    To change the query, ask the agent and it will move the SQL into the code.
                                                </p>
                                                <CodeEditor
                                                    value={dataSource}
                                                    language="sql"
                                                    className="h-24 w-full rounded-lg border border-slate-600 bg-slate-900"
                                                    ariaLabel="Legacy SQL query (read-only)"
                                                />
                                                <div className="flex items-center gap-3">
                                                    <button
                                                        onClick={handleRemoveLegacySql}
                                                        disabled={codeReadsDataSource}
                                                        className="px-4 py-2 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 disabled:hover:bg-slate-700 text-slate-200 rounded-lg text-sm font-medium transition-colors w-max"
                                                    >
                                                        Remove legacy SQL
                                                    </button>
                                                    {codeReadsDataSource && (
                                                        <span className="text-xs text-slate-500">
                                                            The code still reads <code>props.data.dataSource</code>, so removing it now would break the widget.
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        ) : (
                                        <>
                                        <p className="text-xs text-slate-500 mb-2">
                                            For Databricks tables, leave this on NONE and name the table in the chat: the agent writes the SQL into the widget and runs it to check it.
                                        </p>
                                        <div className="flex gap-4 mb-4">
                                            {["none", "api", "databricks_api"].map(type => (
                                                <label key={type} className="flex items-center gap-2 cursor-pointer text-sm text-slate-300">
                                                    <input
                                                        type="radio"
                                                        checked={dataSourceType === type}
                                                        onChange={() => {
                                                            setDataSourceType(type as any);
                                                            setDataSource("");
                                                            setDataSourceSchema(null);
                                                            setDataSourceSample(null);
                                                            setDataSourceTestError(null);
                                                            setDataSourceTestNote(null);
                                                        }}
                                                        className="text-indigo-600 focus:ring-indigo-500 bg-slate-900 border-slate-600"
                                                    />
                                                    {type === 'databricks_api' ? 'DATABRICKS API' : type.toUpperCase()}
                                                </label>
                                            ))}
                                        </div>
                                        </>
                                        )}

                                        {(dataSourceType === 'api' || dataSourceType === 'databricks_api') && (
                                            <div className="space-y-4 p-4 border border-slate-600 rounded-lg bg-slate-800/50">
                                                <label className="block text-sm font-medium text-slate-300 mb-1.5">
                                                    {dataSourceType === 'api' ? 'API Endpoint URL' : 'Databricks API Path'}
                                                </label>
                                                <input
                                                    value={dataSource} onChange={e => setDataSource(e.target.value)}
                                                    className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                    placeholder={dataSourceType === 'api' ? "https://api.example.com/data" : "/api/2.0/serving-endpoints/endpoint-name/invocations"}
                                                />

                                                <button
                                                    onClick={handleTestDataSource}
                                                    disabled={isTestingDataSource || !dataSource}
                                                    className="px-4 py-2 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-slate-200 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors w-max"
                                                >
                                                    {isTestingDataSource ? <RefreshCw size={14} className="animate-spin" /> : <Code size={14} />}
                                                    Test & Extract Schema
                                                </button>

                                                {dataSourceTestError && (
                                                    <div className="p-3 bg-rose-900/30 border border-rose-800/50 rounded-lg text-rose-300 text-xs">
                                                        {dataSourceTestError}
                                                    </div>
                                                )}

                                                {dataSourceTestNote && (
                                                    <div className="p-3 bg-amber-950/40 border border-amber-800/60 rounded-lg text-amber-200 text-xs">
                                                        {dataSourceTestNote}
                                                    </div>
                                                )}

                                                {dataSourceSchema && (
                                                    <div className="space-y-2">
                                                        <div className="text-xs font-semibold text-emerald-400 flex items-center gap-1">
                                                            Schema Extracted Successfully!
                                                        </div>
                                                        <pre className="p-3 bg-slate-900 border border-slate-700 rounded-lg text-slate-300 text-xs overflow-x-auto">
                                                            {JSON.stringify(dataSourceSchema, null, 2)}
                                                        </pre>
                                                        {dataSourceSample && dataSourceSample.length > 0 && (
                                                            <details className="text-xs text-slate-400">
                                                                <summary className="cursor-pointer hover:text-slate-300">
                                                                    {dataSourceSample.length} sample row{dataSourceSample.length === 1 ? '' : 's'} — the agent sees these too
                                                                </summary>
                                                                <pre className="mt-2 p-3 bg-slate-900 border border-slate-700 rounded-lg text-slate-300 overflow-x-auto">
                                                                    {JSON.stringify(dataSourceSample, null, 2)}
                                                                </pre>
                                                            </details>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <div className="col-span-2">
                                        <label className="flex items-center gap-3 cursor-pointer p-3 bg-slate-900 border border-slate-600 rounded-lg hover:border-indigo-500 transition-colors">
                                            <input
                                                type="checkbox"
                                                checked={isExecutable}
                                                onChange={e => { markSettingTouched('isExecutable'); setIsExecutable(e.target.checked); }}
                                                className="w-5 h-5 rounded border-slate-500 bg-slate-800 text-indigo-600 focus:ring-indigo-500 focus:ring-opacity-25"
                                            />
                                            <div>
                                                <div className="text-sm font-medium text-slate-200">Is Executable Action</div>
                                                <div className="text-xs text-slate-400">Enable if this widget submits forms, triggers pipelines, or executes server actions.</div>
                                            </div>
                                        </label>
                                    </div>
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Open in New Tab Link</label>
                                        <input
                                            type="url"
                                            value={openInNewTabLink}
                                            onChange={e => setOpenInNewTabLink(e.target.value)}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                            placeholder="https://example.com"
                                        />
                                        <p className="text-xs text-slate-500 mt-1">If set, a button will appear in the widget header to open this link in a new tab.</p>
                                    </div>
                                    <div className="col-span-2 pt-4 border-t border-slate-700">
                                        <label className="block text-sm font-medium text-slate-300 mb-1.5">Configuration Mode</label>
                                        <select
                                            value={configMode}
                                            onChange={e => {
                                                markSettingTouched('configurationMode');
                                                setConfigMode(e.target.value as any);
                                            }}
                                            className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                        >
                                            <option value="none">None (No custom user configurations)</option>
                                            <option value="config_allowed">Allowed (Users can configure properties)</option>
                                            <option value="config_required">Required (Users MUST configure before rendering)</option>
                                        </select>
                                        <p className="text-xs text-slate-500 mt-1">Allow users to provide dynamic configuration inputs to the widget.</p>
                                    </div>

                                    {configMode !== 'none' && (
                                        <div className="col-span-2 space-y-4">
                                            <div className="flex items-center justify-between">
                                                <label className="block text-sm font-medium text-slate-300">Configuration Schema</label>
                                                <button
                                                    onClick={() => {
                                                        markSettingTouched('configSchema');
                                                        setConfigSchema([...configSchema, { key: '', label: '', type: 'text' }]);
                                                    }}
                                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-medium transition-colors"
                                                >
                                                    <Plus size={14} /> Add Field
                                                </button>
                                            </div>

                                            {configSchema.length === 0 ? (
                                                <div className="text-sm text-slate-500 italic p-4 text-center border border-dashed border-slate-700 rounded-lg">
                                                    No configuration fields added. Click "Add Field" to begin.
                                                </div>
                                            ) : (
                                                <div className="space-y-4">
                                                    {configSchema.map((field, index) => (
                                                        <div key={index} className="p-4 bg-slate-900 border border-slate-700 rounded-lg flex flex-col gap-3 relative group">
                                                            <button
                                                                onClick={() => {
                                                                    markSettingTouched('configSchema');
                                                                    setConfigSchema(configSchema.filter((_, i) => i !== index));
                                                                }}
                                                                className="absolute top-2 right-2 p-1.5 text-slate-500 hover:text-rose-500 hover:bg-rose-500/10 rounded transition-colors opacity-0 group-hover:opacity-100"
                                                                title="Remove Field"
                                                            >
                                                                <Trash2 size={16} />
                                                            </button>

                                                            <div className="grid grid-cols-2 gap-4">
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-400 mb-1">Key (camelCase)</label>
                                                                    <input
                                                                        value={field.key}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, key: e.target.value };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="e.g. chartColor"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-400 mb-1">Label (Display Name)</label>
                                                                    <input
                                                                        value={field.label}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, label: e.target.value };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="e.g. Chart Color"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-400 mb-1">Type</label>
                                                                    <select
                                                                        value={field.type}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            const type = e.target.value as ConfigField['type'];
                                                                            newSchema[index] = type === 'link'
                                                                                ? { ...field, type, defaultValue: undefined, options: undefined }
                                                                                : type === 'select'
                                                                                    ? { ...field, type, options: field.options || [] }
                                                                                    : { ...field, type, options: undefined };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                    >
                                                                        <option value="text">Text / String</option>
                                                                        <option value="number">Number</option>
                                                                        <option value="select">Choice (Select)</option>
                                                                        <option value="textarea">Large Text (Textarea)</option>
                                                                        <option value="link">Link (a tab or web address)</option>
                                                                    </select>
                                                                </div>
                                                                {field.type === 'link' ? (
                                                                    <p className="text-xs text-slate-500 self-end pb-1.5">Whoever places the widget picks a tab of their view or a web address in its settings. The preview stands in tabs.</p>
                                                                ) : field.type === 'select' ? (
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-400 mb-1">Choices</label>
                                                                    <input
                                                                        value={(field.options || []).map(option => `${option.value}:${option.label}`).join(', ')}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const options = e.target.value.split(',').map(part => {
                                                                                const [value, ...label] = part.trim().split(':');
                                                                                return { value: value.trim(), label: (label.join(':').trim() || value.trim()) };
                                                                            }).filter(option => option.value);
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, options };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="open:Open, closed:Closed"
                                                                    />
                                                                    <p className="text-xs text-slate-500 mt-1">Comma-separated value:label pairs.</p>
                                                                    <label className="block text-xs font-medium text-slate-400 mt-2 mb-1">Default choice (Optional)</label>
                                                                    <input
                                                                        value={field.defaultValue || ''}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, defaultValue: e.target.value };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="One of the values above"
                                                                    />
                                                                </div>
                                                                ) : (
                                                                <div>
                                                                    <label className="block text-xs font-medium text-slate-400 mb-1">Default Value (Optional)</label>
                                                                    <input
                                                                        value={field.defaultValue || ''}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, defaultValue: e.target.value };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="Default string/num"
                                                                    />
                                                                </div>
                                                                )}
                                                            </div>
                                                            {field.type !== 'link' && (
                                                                <div className="grid grid-cols-2 gap-4 border-t border-slate-800 pt-3">
                                                                    <label className="flex items-center gap-2 text-xs text-slate-300">
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={!!field.required}
                                                                            onChange={e => {
                                                                                markSettingTouched('configSchema');
                                                                                const newSchema = [...configSchema];
                                                                                newSchema[index] = { ...field, required: e.target.checked };
                                                                                setConfigSchema(newSchema);
                                                                            }}
                                                                            className="rounded border-slate-600 bg-slate-800 text-indigo-600"
                                                                        />
                                                                        Required
                                                                    </label>
                                                                    <input
                                                                        value={field.placeholder || ''}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, placeholder: e.target.value };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="Placeholder (optional)"
                                                                    />
                                                                    <input
                                                                        value={field.helpText || ''}
                                                                        onChange={e => {
                                                                            markSettingTouched('configSchema');
                                                                            const newSchema = [...configSchema];
                                                                            newSchema[index] = { ...field, helpText: e.target.value };
                                                                            setConfigSchema(newSchema);
                                                                        }}
                                                                        className="col-span-2 w-full bg-slate-800 border border-slate-600 rounded px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                                                                        placeholder="Help shown under this field (optional)"
                                                                    />
                                                                </div>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {showHistory && (
                        <CodeHistoryPanel
                            checkpoints={checkpoints}
                            currentCode={code}
                            widgetId={editingId}
                            onRestore={restoreCode}
                            onClose={() => setShowHistory(false)}
                        />
                    )}
                </div>
                {viewMode !== 'config' && (
                    <WidgetDiagnostics
                        findings={lintFindings}
                        runtime={runtimeLog}
                        runtimeStatus={shownRuntimeStatus}
                        busy={isGenerating}
                        onFix={fixPrompt => handleGenerate(undefined, { overridePrompt: fixPrompt })}
                    />
                )}
            </div>
        </div>
    );
}
