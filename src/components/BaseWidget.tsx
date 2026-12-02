import React, { useState } from 'react';
import { X, GripHorizontal, Maximize2, Minimize2, Settings, HelpCircle } from 'lucide-react';
import { useActionLogger } from '../hooks/useActionLogger';
import { ActionProvider } from '../contexts/ActionContext';
import { cardClasses } from '../store/appSpec';

const DEFAULT_LOOK = cardClasses(null);

interface BaseWidgetProps {
  id: string;
  title: string;
  children: React.ReactNode;
  onRemove?: () => void;
  onFullscreen?: () => void;
  onConfigure?: () => void;
  isFullscreen?: boolean;
  version?: number;
  latestVersion?: number;
  availableVersions?: number[];
  /** A version number pins the card to it; null follows the latest published version. */
  onChangeVersion?: (version: number | null) => void;
  /** The version the card is pinned to (`props._version`), or null when it follows the latest. */
  pinnedVersion?: number | null;
  /** The card shows the caller's unpublished draft of the widget (a view's draft mode). */
  isDraft?: boolean;
  helpText?: string;

  customActions?: React.ReactNode;
  /** The view's card style; see `cardClasses`. */
  look?: { frame: string; header: string; title: string; bare?: boolean };
  className?: string;
  // react-grid-layout injects these props
  style?: React.CSSProperties;
  className_rgl?: string;
  onMouseDown?: React.MouseEventHandler;
  onMouseUp?: React.MouseEventHandler;
  onTouchEnd?: React.TouchEventHandler;
  [key: string]: any;
}

// Forward ref is required by react-grid-layout
export const BaseWidget = React.forwardRef<HTMLDivElement, BaseWidgetProps>(({
  id,
  title,
  children,
  onRemove,
  onFullscreen,
  onConfigure,
  isFullscreen,
  version,
  latestVersion,
  availableVersions,
  onChangeVersion,
  pinnedVersion,
  isDraft,
  helpText,
  customActions,
  look = DEFAULT_LOOK,
  className,
  style,
  className_rgl,
  onMouseDown,
  onMouseUp,
  onTouchEnd,
  ...props
}, ref) => {
  const { runAction } = useActionLogger({
    widgetId: id,
    widgetName: title
  });
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const locked = className?.includes('locked-widget');
  const bar = look.bare
    ? `drag-handle select-none absolute top-1.5 right-1.5 z-10 flex items-center gap-1.5 px-1.5 py-1 rounded-md bg-white/95 border border-gray-200 shadow-sm opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity ${locked ? 'cursor-default' : 'cursor-move'}`
    : `drag-handle select-none h-8 ${look.header} flex items-center justify-between px-3 ${locked ? 'cursor-default' : 'cursor-move'}`;

  return (
    <div
      ref={ref}
      style={style}
      className={`${className ?? ''} ${className_rgl ?? ''} bg-white text-brand-navy ${look.frame} flex flex-col overflow-hidden${look.bare ? ' relative group' : ''}`}
      onMouseDown={onMouseDown}
      onMouseUp={onMouseUp}
      onTouchEnd={onTouchEnd}
      {...props}
    >
      <div className={bar}>
        <div className={`flex items-center gap-2 min-w-0 ${look.title}`} title={title}>
          {!locked && <GripHorizontal className="w-4 h-4 text-gray-400 shrink-0" />}
          {!look.bare && <span className="truncate">{title}</span>}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onChangeVersion && availableVersions && availableVersions.length > 0 && version !== undefined && (() => {
            // Latest follows each new publish; a number pins the card. They used to
            // read the same ("v4"), and picking the newest pinned the card there,
            // so a card could never go back to following new versions.
            const pinned = pinnedVersion ? Number(pinnedVersion) : null;
            const newest = latestVersion || Math.max(...availableVersions);
            const versions = pinned && !availableVersions.includes(pinned) ? [...availableVersions, pinned] : availableVersions;
            const behind = pinned !== null && newest > pinned;
            const title = pinned !== null
              ? `Pinned to v${pinned}.${behind ? ` Update available: v${newest}.` : ''} Pick Latest to follow new versions.`
              : isDraft
                ? `Latest: showing your unpublished draft here; others see v${newest}. Pick a version to pin this card to it.`
                : 'Follows the latest published version. Pick a version to pin this card to it.';
            return (
              <div className="relative mr-1 flex items-center bg-gray-100 rounded px-1" title={title}>
                <select
                  value={pinned !== null ? String(pinned) : 'latest'}
                  onChange={(e) => {
                    e.stopPropagation();
                    onChangeVersion(e.target.value === 'latest' ? null : Number(e.target.value));
                  }}
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="text-[10px] font-medium bg-transparent border-none text-gray-500 py-0.5 pl-1 pr-4 focus:ring-0 cursor-pointer"
                >
                  <option value="latest">{isDraft && pinned === null ? 'Latest (your draft)' : `Latest (v${newest})`}</option>
                  {versions.map((v: number) => (
                    <option key={v} value={v}>v{v}</option>
                  ))}
                </select>
                {behind && (
                  <span className="absolute top-1 right-1 flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-blue opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-brand-blue"></span>
                  </span>
                )}
              </div>
            );
          })()}
          {customActions && (
            <div className="flex items-center gap-1 mr-1 border-r border-gray-200 pr-1">
              {customActions}
            </div>
          )}
          {helpText && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setIsHelpOpen(true);
              }}
              className="text-gray-400 hover:text-brand-blue transition-colors"
              title="Help"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          )}
          {onConfigure && (
            <button
              onClick={(e) => {
                e.stopPropagation(); // prevent drag start
                onConfigure();
              }}
              className="text-gray-400 hover:text-brand-blue transition-colors"
              title="Widget settings"
            >
              <Settings className="w-4 h-4" />
            </button>
          )}
          {onFullscreen && (
            <button
              onClick={(e) => {
                e.stopPropagation(); // prevent drag start
                onFullscreen();
              }}
              className="text-gray-400 hover:text-brand-blue transition-colors"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
          {onRemove && (
            <button
              onClick={(e) => {
                e.stopPropagation(); // prevent drag start
                if (isFullscreen && onFullscreen) {
                  onFullscreen();
                } else {
                  onRemove();
                }
              }}
              className="text-gray-400 hover:text-red-500 transition-colors"
              title={isFullscreen ? "Close" : "Remove Widget"}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      <div 
        className="flex-1 p-4 overflow-auto relative min-h-0 min-w-0"
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) {
            window.getSelection()?.removeAllRanges();
          }
        }}
      >
        <ActionProvider value={runAction}>
          {children}
        </ActionProvider>
      </div>

      {isHelpOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm" onClick={(e) => { e.stopPropagation(); setIsHelpOpen(false); }}>
          <div 
            className="bg-white rounded-xl shadow-2xl border border-gray-100 w-full max-w-2xl max-h-[80vh] flex flex-col mx-4 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 bg-gray-50/50">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-brand-blue/10 rounded-lg">
                  <HelpCircle className="w-5 h-5 text-brand-blue" />
                </div>
                <h3 className="text-lg font-semibold text-gray-900 tracking-tight">{title} - Help</h3>
              </div>
              <button 
                onClick={(e) => { e.stopPropagation(); setIsHelpOpen(false); }}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 overflow-y-auto bg-white">
              <div className="prose prose-sm md:prose-base max-w-none text-gray-600 space-y-4 whitespace-pre-wrap leading-relaxed">
                {helpText}
              </div>
            </div>
            
            <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex justify-end">
              <button
                onClick={(e) => { e.stopPropagation(); setIsHelpOpen(false); }}
                className="px-5 py-2.5 bg-white text-gray-700 font-medium rounded-lg border border-gray-200 hover:bg-gray-50 hover:text-gray-900 hover:border-gray-300 transition-all shadow-sm focus:outline-none focus:ring-2 focus:ring-gray-200"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

BaseWidget.displayName = "BaseWidget";
