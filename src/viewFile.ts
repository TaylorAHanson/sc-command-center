/**
 * A view as a file: the `.view.json` a view's ⋯ → Export to file downloads and
 * the sidebar's Import view… reads. The server writes and reads the format
 * (`server/services/view_bundle.py`); this side only saves the file and says
 * what an import left out.
 */

export interface ImportedWidget { id: string; name?: string | null }

/** What `POST /api/apps/import` answers. */
export interface ViewImportResult {
  id: string;
  name: string;
  widgets_created: ImportedWidget[];
  widgets_reused: ImportedWidget[];
  /** Widgets the view places that were neither in the file nor usable here. */
  widgets_missing: string[];
  /** Agents the view pinned that aren't here, or that the importer can't use. */
  agents_cleared: string[];
}

export const viewFileName = (name: string): string => {
  const slug = (name || 'view').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'view';
  return `${slug}.view.json`;
};

export const downloadJson = (payload: unknown, filename: string): void => {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What to tell the importer when the view didn't arrive whole; null when it did. */
export const importCaveats = (result: ViewImportResult): string | null => {
  const notes: string[] = [];
  if (result.widgets_missing.length) {
    notes.push(`${plural(result.widgets_missing.length, 'widget wasn’t', 'widgets weren’t')} in the file and ${result.widgets_missing.length === 1 ? 'isn’t' : 'aren’t'} available here, so ${result.widgets_missing.length === 1 ? 'its card shows' : 'their cards show'} as missing.`);
  }
  if (result.agents_cleared.length) {
    notes.push(`The view’s ${plural(result.agents_cleared.length, 'pinned agent isn’t', 'pinned agents aren’t')} available here, so the assistant opens with the default agent instead. Pin one from the assistant panel.`);
  }
  return notes.length ? notes.join(' ') : null;
};
