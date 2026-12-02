import React, { useState, useEffect, useRef } from 'react';
import { Responsive } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { ExternalLink, Link2, Check } from 'lucide-react';
import { useDashboardStore, type WidgetLayout } from '../store/dashboardStore';
import { resolveWidget, widgetRegistry, useWidgetRegistry } from '../widgetRegistry';
import { BaseWidget } from './BaseWidget';
import { ExecuteActionPropInjector } from '../contexts/ActionContext';
import { WidgetInstanceContext } from '../hooks/useLinkState';
import clsx from 'clsx';
import { canvasTone, cardClasses, cardSpacing, effectiveTheme, isPage } from '../store/appSpec';
import { PageTab } from './PageTab';
import { useAppApi } from '../appApi';

// Authored widgets are stored under UUIDs; built-in types ship with the app and are always registered.
const AUTHORED_WIDGET = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Custom WidthProvider since it's missing in RGL v2.1.0 exports
const WidthProvider = (ComposedComponent: React.ComponentType<any>) => {
  return (props: any) => {
    const [width, setWidth] = useState(1200);
    const elementRef = useRef<HTMLDivElement>(null);
    const mounted = useRef(false);

    useEffect(() => {
      mounted.current = true;
      if (elementRef.current) {
        setWidth(elementRef.current.offsetWidth);
      }

      const resizeObserver = new ResizeObserver((entries) => {
        if (!mounted.current) return;
        for (const entry of entries) {
          // use contentBoxSize or contentRect
          setWidth(entry.contentRect.width);
        }
      });

      if (elementRef.current) {
        resizeObserver.observe(elementRef.current);
      }

      return () => {
        mounted.current = false;
        resizeObserver.disconnect();
      };
    }, []);

    return (
      <div ref={elementRef} className={props.className} style={{ ...props.style, width: '100%' }}>
        <ComposedComponent
          {...props}
          width={width}
          // Remove className/style from child to avoid duplication if RGL applies them
          className=""
          style={{}}
        />
      </div>
    );
  };
};

const ResponsiveGridLayout = WidthProvider(Responsive);

const handledDrops = new WeakSet<Event>();

const ShareWidgetButton: React.FC<{ onShare: () => Promise<boolean> }> = ({ onShare }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async (e) => {
        e.stopPropagation();
        const ok = await onShare();
        if (ok) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1800);
        }
      }}
      className={`transition-colors ${copied ? 'text-green-600' : 'text-gray-400 hover:text-brand-blue'}`}
      title={copied ? 'Link copied!' : 'Copy direct link to this widget'}
    >
      {copied ? <Check className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}
    </button>
  );
};

export const DashboardGrid: React.FC = () => {
  const { activeApp, activeAppTab, updateLayout, removeWidget, addWidget, openConfigModal, updateWidget, activeDomain, username, variables, setVariable, generateWidgetShareLink, pendingWidgetId, clearPendingWidget, canEditLayout, standalone, modeOf } = useDashboardStore();
  const { loading: isRegistryLoading } = useWidgetRegistry();
  const appApi = useAppApi();
  const cardLook = React.useMemo(() => cardClasses(effectiveTheme(activeApp).cards), [activeApp]);
  const spacing = cardSpacing(effectiveTheme(activeApp).cards);
  const tone = canvasTone(effectiveTheme(activeApp).background);
  const [droppingItem, setDroppingItem] = useState<{ i: string; w: number; h: number } | undefined>();
  const [draggedWidget, setDraggedWidget] = useState<{ type: string; w: number; h: number } | null>(null);
  const [fullscreenWidget, setFullscreenWidget] = useState<{ id: string; type: string; title: string } | null>(null);
  const isReadOnly = !canEditLayout(activeApp);
  // A view's draft shows its widgets' drafts too, so a manager sees what Publish would put out.
  const draftMode = activeApp?.access === 'MANAGE' && modeOf(activeApp) === 'draft';

  // Once the widget registry is loaded, any widget on the current tab whose type no
  // longer exists in the registry is an orphan (widget was deleted). The intent was
  // to drop those and save, but `updateLayout` saves only a move or resize, and
  // leaving widgets out moves nothing — so in practice this never writes, and the
  // orphan is hidden by `visibleWidgets` below instead.
  useEffect(() => {
    if (isRegistryLoading || !activeApp || !activeAppTab || isReadOnly) return;
    const orphans = activeAppTab.widgets.filter(w => !resolveWidget(w.type, w.props?._version, draftMode));
    if (orphans.length === 0) return;
    const cleaned = activeAppTab.widgets.filter(w => !orphans.includes(w));
    updateLayout(activeApp.id, activeAppTab.id, cleaned as WidgetLayout[]);
  }, [isRegistryLoading, activeApp?.id, activeAppTab?.id, activeAppTab?.widgets, isReadOnly, draftMode]);

  const visibleWidgets = React.useMemo(() => {
    return activeAppTab?.widgets.filter(widget => {
      const def = resolveWidget(widget.type, widget.props?._version, draftMode);
      // Hide widgets whose definition is missing once the registry has finished loading.
      // While loading we keep them so we don't render an empty grid mid-load. A
      // reader keeps an authored one too, as a placeholder: its author may not have
      // published it yet, and a hole in the layout would read as a broken view.
      if (!def) return isRegistryLoading || (isReadOnly && AUTHORED_WIDGET.test(widget.type));
      if (activeDomain && def.domain && def.domain !== activeDomain) return false;
      return true;
    }) || [];
  }, [activeAppTab?.widgets, activeDomain, isRegistryLoading, isReadOnly, draftMode]);

  const layouts = React.useMemo(() => {
    return {
      lg: visibleWidgets.map(w => ({
        ...w,
        static: isReadOnly || false
      }))
    };
  }, [visibleWidgets, isReadOnly]);

  // Stable `data` object per widget. Previously we built `{ ...props, username,
  // variables, setVariable }` inline in the render map, so EVERY DashboardGrid
  // re-render (drag-hover, fullscreen toggle, share-copy, any store change)
  // handed each widget a brand-new object reference. Widgets that key an effect
  // on `data` (a common generated pattern) then re-ran that effect — refetching
  // SQL / redrawing charts — on every render, which compounds into the gradual
  // slowdown. Memoizing keeps each widget's `data` referentially stable unless
  // its own props (or the shared username/variables) actually change.
  const dataById = React.useMemo(() => {
    const map: Record<string, any> = {};
    for (const w of visibleWidgets) {
      map[w.i] = { ...w.props, username, variables, setVariable };
    }
    return map;
  }, [visibleWidgets, username, variables, setVariable]);

  const handleLayoutChange = (layout: WidgetLayout[]) => {
    if (activeApp && activeAppTab && !isReadOnly) {
      // Remove static property before saving (we add it dynamically)
      const layoutWithoutStatic = layout.map(({ static: _, ...rest }) => rest);
      updateLayout(activeApp.id, activeAppTab.id, layoutWithoutStatic as WidgetLayout[]);
    }
  };

  // Native HTML5 drop handler
  const handleNativeDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();

    // One drop event adds one widget, however many handlers or mounted grids it reaches.
    if (handledDrops.has(e.nativeEvent)) return;
    handledDrops.add(e.nativeEvent);

    console.log('🎯 Native drop event triggered!', {
      draggedWidget,
      activeAppTab: !!activeAppTab,
      target: e.target,
      currentTarget: e.currentTarget,
      dataTransferTypes: Array.from(e.dataTransfer.types)
    });

    // Try to get widget data from dataTransfer as fallback
    let widgetType = draggedWidget?.type;
    let w = draggedWidget?.w || 4;
    let h = draggedWidget?.h || 4;

    try {
      const typeFromTransfer = e.dataTransfer.getData('application/widget-type');
      if (typeFromTransfer) widgetType = typeFromTransfer;

      const wStr = e.dataTransfer.getData('application/widget-w');
      const hStr = e.dataTransfer.getData('application/widget-h');
      if (wStr) w = parseInt(wStr, 10);
      if (hStr) h = parseInt(hStr, 10);
    } catch (err) {
      console.warn('Could not read from dataTransfer:', err);
    }

    if (!widgetType || !activeApp || !activeAppTab) {
      console.warn('Drop failed - missing widget type or active tab', { widgetType, activeAppTab: !!activeAppTab });
      setDroppingItem(undefined);
      setDraggedWidget(null);
      return;
    }

    // Calculate grid position from mouse coordinates
    // Find the actual grid layout element
    const gridElement = e.currentTarget.querySelector('.react-grid-layout') as HTMLElement;
    if (!gridElement) {
      console.warn('Could not find grid element');
      setDroppingItem(undefined);
      setDraggedWidget(null);
      return;
    }

    // Get the grid container's position
    const gridRect = gridElement.getBoundingClientRect();
    // Use the actual drop position relative to the grid
    const x = e.clientX - gridRect.left;
    const y = e.clientY - gridRect.top;

    // Grid properties
    const cols = 12; // lg breakpoint
    const rowHeight = 60;
    const margin = spacing.margin;
    const colWidth = (gridRect.width - margin[0] * (cols + 1)) / cols;

    // Calculate grid coordinates
    const gridX = Math.max(0, Math.min(Math.floor((x - margin[0]) / (colWidth + margin[0])), cols - w));
    const gridY = Math.max(0, Math.floor((y - margin[1]) / (rowHeight + margin[1])));

    console.log('Adding widget at grid position', {
      widgetType,
      x: gridX,
      y: gridY,
      w,
      h,
      appId: activeApp.id,
      tabId: activeAppTab.id
    });

    const appId = activeApp.id;
    const tabId = activeAppTab.id;
    const def = widgetRegistry[widgetType];
    const initialConfig: Record<string, any> = { ...(def?.defaultProps || {}) };
    def?.configSchema?.forEach(field => {
      if (field.defaultValue !== undefined) initialConfig[field.key] = field.defaultValue;
    });
    if (def?.configurationMode === 'config_required') {
      openConfigModal(widgetType, (config) => {
        addWidget(appId, tabId, widgetType, {
          x: gridX,
          y: gridY,
          w,
          h
        }, { ...initialConfig, ...config });
      });
    } else {
      addWidget(appId, tabId, widgetType, {
        x: gridX,
        y: gridY,
        w,
        h
      }, initialConfig);
    }

    console.log('Widget added - check dashboard for widget at position', { gridX, gridY });

    // Clean up
    setDroppingItem(undefined);
    setDraggedWidget(null);
  };

  const handleNativeDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    // Always prevent default if this is a widget drag to allow drop
    if (e.dataTransfer.types.includes('application/widget-type')) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      // Log occasionally to verify it's being called (throttle to avoid spam)
      if (Math.random() < 0.01) {
        // console.log('DragOver on grid container');
      }
    }
  };

  const handleDropDragOver = (e: DragEvent) => {
    // Allow drop and return widget dimensions for preview
    e.preventDefault();

    // Try to get from dataTransfer, but also use stored state
    let w = 4;
    let h = 4;

    try {
      const wStr = e.dataTransfer?.getData('application/widget-w');
      const hStr = e.dataTransfer?.getData('application/widget-h');
      if (wStr) w = parseInt(wStr, 10);
      if (hStr) h = parseInt(hStr, 10);
    } catch (err) {
      // Fallback to stored state
      if (draggedWidget) {
        w = draggedWidget.w;
        h = draggedWidget.h;
      }
    }

    return { w, h };
  };

  // Set up global drag listeners to track widget being dragged
  // MUST be called before any early returns to maintain hooks order
  useEffect(() => {
    const handleGlobalDragStart = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('application/widget-type')) {
        try {
          const widgetType = e.dataTransfer.getData('application/widget-type');
          const w = parseInt(e.dataTransfer.getData('application/widget-w') || '4', 10);
          const h = parseInt(e.dataTransfer.getData('application/widget-h') || '4', 10);
          setDraggedWidget({ type: widgetType, w, h });
          setDroppingItem({ i: 'dropping', w, h });
        } catch (err) {
          console.warn('Could not read drag data:', err);
        }
      }
    };

    const handleGlobalDragEnd = () => {
      // Clear state if drag ends without drop (give drop handler time to fire)
      // Use a longer timeout to ensure drop handler completes first
      setTimeout(() => {
        // Only clear if still set (drop handler will clear it if drop succeeded)
        setDroppingItem(prev => {
          if (prev) {
            return undefined;
          }
          return prev;
        });
        setDraggedWidget(prev => {
          if (prev) {
            return null;
          }
          return prev;
        });
      }, 500);
    };

    document.addEventListener('dragstart', handleGlobalDragStart);
    document.addEventListener('dragend', handleGlobalDragEnd);

    return () => {
      document.removeEventListener('dragstart', handleGlobalDragStart);
      document.removeEventListener('dragend', handleGlobalDragEnd);
    };
  }, []);

  // A link to a widget opens it full-screen once its tab is on screen.
  useEffect(() => {
    if (!pendingWidgetId || !activeAppTab) return;
    const target = activeAppTab.widgets.find(w => w.i === pendingWidgetId);
    if (!target) return;
    if (isPage(activeAppTab)) {
      clearPendingWidget();
      return;
    }
    const def = widgetRegistry[target.type];
    setFullscreenWidget({ id: target.i, type: target.type, title: def?.name || target.type });
    clearPendingWidget();
  }, [pendingWidgetId, activeAppTab?.id, activeAppTab?.widgets.length]);

  // Handle escape key for fullscreen
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && fullscreenWidget) {
        setFullscreenWidget(null);
      }
    };
    document.addEventListener('keydown', handleEscape);
    if (fullscreenWidget) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [fullscreenWidget]);

  // Use a ref to track if we're dragging over
  const containerRef = useRef<HTMLDivElement>(null);

  // Early return after all hooks
  if (!activeApp || !activeAppTab) return null;
  if (isPage(activeAppTab)) return <PageTab app={activeApp} tab={activeAppTab} readOnly={isReadOnly} appApi={appApi} />;
  const appId = activeApp.id;
  const tabId = activeAppTab.id;

  return (
    <div
      ref={containerRef}
      className="h-full w-full"
      onDrop={(e) => {
        if (isReadOnly) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        handleNativeDrop(e);
      }}
      onDragOver={(e) => {
        if (isReadOnly) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.dataTransfer.types.includes('application/widget-type')) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
        }
        handleNativeDragOver(e);
      }}
      onDragEnter={(e) => {
        if (isReadOnly) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.dataTransfer.types.includes('application/widget-type')) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      style={{ position: 'relative', minHeight: '100%' }}
    >
      {/*
        We use a single breakpoint so the user's layout is the single source of truth.
        The grid is always 12 columns wide; column width simply scales with viewport
        width. This eliminates the previous behavior where shrinking below 1200px
        triggered RGL to re-flow widgets into an "md" layout that then never reverted
        when the window widened again. The result: drag/resize-friendly at any size
        and an automatic snap-back when the window grows because the saved layout
        never changes with viewport width.
      */}
      {/* Beside the grid, not in it: the grid drops any child that isn't one of
          its items. It lets drops through to the grid underneath. */}
      {visibleWidgets.length === 0 && (
        <div className={clsx(
          'absolute inset-0 flex items-center justify-center pointer-events-none',
          tone === 'dark' ? 'text-white/70' : tone === 'image' ? 'text-gray-600' : 'text-gray-400',
        )}>
          <div className={clsx('text-center', tone === 'image' && 'px-6 py-4 rounded-lg bg-white/90 shadow-sm')}>
            <p className="text-lg mb-2">This tab is empty</p>
            <p className="text-sm">
              {isReadOnly
                ? "Nothing has been placed here yet."
                : "Drag widgets here from the Widget Library to get started."}
            </p>
          </div>
        </div>
      )}
      <ResponsiveGridLayout
        className="layout"
        layouts={layouts}
        useCSSTransforms={false}
        breakpoints={{ lg: 0 }}
        cols={{ lg: 12 }}
        rowHeight={60}
        onLayoutChange={(currentLayout: any) => {
          handleLayoutChange(currentLayout as WidgetLayout[]);
        }}
        draggableHandle={isReadOnly ? "" : ".drag-handle"}
        margin={spacing.margin}
        containerPadding={spacing.padding}
        isDroppable={!isReadOnly}
        isDraggable={!isReadOnly}
        isResizable={!isReadOnly}
        droppingItem={droppingItem}
        onDropDragOver={handleDropDragOver as any}
      >
        {visibleWidgets.map((widget: WidgetLayout) => {
          const def = resolveWidget(widget.type, widget.props?._version, draftMode);
          
          if (!def && !isRegistryLoading) {
            return (
              <div
                key={widget.i}
                className="bg-white/80 border border-dashed border-gray-300 rounded h-full flex flex-col justify-center items-center text-center p-4 text-gray-500"
              >
                <p className="text-sm font-medium">Not published yet</p>
                <p className="text-xs mt-1">This widget hasn’t been published, or has been removed.</p>
              </div>
            );
          }
          if (!def) {
            // Registry is still loading - render a lightweight skeleton placeholder.
            // Once loading completes the parent effect removes the widget entirely.
            return (
              <div key={widget.i} className="bg-gray-50 border border-gray-100 p-4 rounded h-full animate-pulse flex flex-col justify-center items-center">
                <div className="w-8 h-8 bg-gray-200 rounded-full mb-2"></div>
                <div className="h-2 bg-gray-200 rounded w-24"></div>
              </div>
            );
          }

          const Component = def.component;

          const extraActions: React.ReactNode[] = [];
          if (def.openInNewTabLink || widget.type === 'iframe') {
            const url = def.openInNewTabLink || widget.props?.url || 'https://forecast.weather.gov/MapClick.php?lat=32.7157&lon=-117.1611';
            if (url) {
              extraActions.push(
                <button
                  key="open-new-tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    window.open(url, '_blank');
                  }}
                  className="text-gray-400 hover:text-brand-blue transition-colors"
                  title="Open in New Tab"
                >
                  <ExternalLink className="w-4 h-4" />
                </button>
              );
            }
          }
          // A view on its own has no workspace to open a shared widget in.
          if (!standalone) extraActions.push(
            <ShareWidgetButton
              key="share-widget"
              onShare={async () => {
                const link = generateWidgetShareLink(widget.i);
                if (!link) return false;
                try {
                  await navigator.clipboard.writeText(link);
                } catch {
                  const ta = document.createElement('textarea');
                  ta.value = link;
                  document.body.appendChild(ta);
                  ta.select();
                  document.execCommand('copy');
                  document.body.removeChild(ta);
                }
                return true;
              }}
            />
          );
          const customActions = extraActions.length > 0 ? <>{extraActions}</> : null;

          return (
            <div 
              key={widget.i}
              className={fullscreenWidget?.id === widget.i ? '!fixed z-[9999] bg-black/90 p-4 flex items-center justify-center !transform-none !top-0 !left-0 !w-[100vw] !h-[100vh]' : ''}
            >
              <div className={fullscreenWidget?.id === widget.i ? 'w-full h-full bg-white rounded-lg shadow-2xl flex flex-col overflow-hidden' : 'w-full h-full'}>
                <BaseWidget
                  id={widget.i}
                  title={def.name}
                  version={def.version}
                  latestVersion={def.latestVersion}
                  availableVersions={def.availableVersions}
                  isDraft={def.isDraft}
                  helpText={def.helpText}
                  onChangeVersion={isReadOnly ? undefined : (version: number | null) => {
                    // Latest (null) removes the pin, so the card follows each new publish.
                    const props = { ...(widget.props || {}) };
                    if (version === null) delete props._version;
                    else props._version = version;
                    updateWidget(appId, tabId, widget.i, { props });
                  }}
                  pinnedVersion={widget.props?._version ?? null}
                  customActions={customActions}
                  look={cardLook}
                  isFullscreen={fullscreenWidget?.id === widget.i}
                  onRemove={isReadOnly && fullscreenWidget?.id !== widget.i ? undefined : () => removeWidget(appId, tabId, widget.i)}
                  onFullscreen={() => {
                    if (fullscreenWidget?.id === widget.i) {
                      setFullscreenWidget(null);
                    } else {
                      setFullscreenWidget({ id: widget.i, type: widget.type, title: def.name });
                    }
                  }}
                  onConfigure={
                  (def.configurationMode === 'config_required' || def.configurationMode === 'config_allowed') && !isReadOnly
                    ? () => openConfigModal(widget.type, (config) => updateWidget(appId, tabId, widget.i, { props: config }), widget.props || {})
                    : undefined
                }
                className={`h-full w-full ${isReadOnly ? 'locked-widget' : ''}`}
              >
                <React.Suspense fallback={
                  <div className="flex items-center justify-center h-full w-full text-gray-400">
                    <div className="animate-pulse flex flex-col items-center">
                      <div className="w-6 h-6 border-2 border-brand-blue border-t-transparent rounded-full animate-spin mb-2"></div>
                      <span className="text-xs">Loading Widget...</span>
                    </div>
                  </div>
                }>
                  <WidgetInstanceContext.Provider value={widget.i}>
                    <ExecuteActionPropInjector>
                      <Component
                        id={widget.i}
                        data={dataById[widget.i]}
                        app={appApi}
                        key={widget.i}
                      />
                    </ExecuteActionPropInjector>
                  </WidgetInstanceContext.Provider>
                </React.Suspense>
              </BaseWidget>
              </div>
            </div>
          );
        })}
      </ResponsiveGridLayout>
    </div>
  );
};
