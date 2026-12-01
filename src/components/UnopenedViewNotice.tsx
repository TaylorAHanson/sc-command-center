import React from 'react';
import { EyeOff, RefreshCw, WifiOff } from 'lucide-react';
import type { UnopenedView } from '../store/dashboardStore';

/**
 * What a link to a view that couldn't be opened shows, in place of the view.
 * Without it the canvas fell back to the Welcome panel, which read as "the link
 * took me to the home page" and hid why. A view that isn't there and one that
 * isn't shared with this person answer the same (the server never confirms that
 * something exists), so the first case names both.
 */
export const UnopenedViewNotice: React.FC<{
  view: UnopenedView;
  onRetry: () => void;
  onDismiss: () => void;
}> = ({ view, onRetry, onDismiss }) => {
  const unavailable = view.reason === 'unavailable';
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto bg-brand-navy/30 backdrop-blur-sm p-6">
      <div
        role="dialog"
        aria-labelledby="unopened-view-title"
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl ring-1 ring-black/5"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-amber-50 p-2 text-amber-600">
            {unavailable ? <EyeOff size={20} aria-hidden="true" /> : <WifiOff size={20} aria-hidden="true" />}
          </div>
          <div className="min-w-0">
            <h2 id="unopened-view-title" className="text-lg font-semibold text-gray-900">
              {unavailable ? 'This view isn’t available to you' : 'This view couldn’t be opened'}
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              {unavailable
                ? 'It may not be shared with you, or it may have been deleted. Ask whoever sent you the link to share it with you.'
                : 'The app couldn’t read it just now. Check your connection and try again.'}
            </p>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            Close
          </button>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-md bg-brand-blue px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-navy"
          >
            <RefreshCw size={15} aria-hidden="true" />
            Try again
          </button>
        </div>
      </div>
    </div>
  );
};
