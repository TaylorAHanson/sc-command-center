// Where a link handed out of the app says to go: `?view=<app>&tab=<tab>&widget=<id>`.
//
// Inside the app a place is the hash (`#/app/<app>/<tab>`, see store/appRoute.ts),
// but a link someone is sent can't rely on it. The browser never sends the part
// after `#` to the server, so when opening a link takes the person through the
// Databricks sign-in first (their first visit, the app's consent screen, an expired
// session), the sign-in brings them back to the path and query alone and the view
// the link named is gone: they land on whatever opens with no link, and the same
// link works on the second try. So the place rides in the query string, which the
// sign-in keeps, and `liftedAddress` moves it into the hash as the page loads,
// before anything reads the address. Everything past that sees the hash it always
// has. Links from before, all hash, still open; they just don't survive a sign-in.
//
// No imports, so tests/linked_place.test.ts can load this straight from src/.

export const VIEW_PARAM = 'view';
export const TAB_PARAM = 'tab';
export const WIDGET_PARAM = 'widget';

/** A place as `parseAppRoute` reads it: names or ids, decoded. */
export interface LinkedPlace {
  appId: string;
  tabId: string | null;
  widgetId: string | null;
}

const PLACE_PARAMS = new Set([VIEW_PARAM, TAB_PARAM, WIDGET_PARAM]);

const nameOf = (part: string): string => {
  const raw = part.split('=', 1)[0].replace(/\+/g, ' ');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

// The other parameters exactly as they were written, not re-encoded: what the view
// is set to (`v.*`, `w.*`) is compared by its raw text (`linkStatePart`).
const othersIn = (search: string, dropped: ReadonlySet<string>): string[] =>
  search.replace(/^\?/, '').split('&').filter(part => part && !dropped.has(nameOf(part)));

/**
 * `search` with the place put first, so a link reads `?view=supply-hub&tab=inventory&v.region=West`.
 * A place already in `search` is replaced.
 */
export const withLinkedPlace = (search: string, place: LinkedPlace): string => {
  const own = new URLSearchParams();
  own.set(VIEW_PARAM, place.appId);
  if (place.tabId) own.set(TAB_PARAM, place.tabId);
  if (place.widgetId) own.set(WIDGET_PARAM, place.widgetId);
  return `?${[own.toString(), ...othersIn(search, PLACE_PARAMS)].join('&')}`;
};

/**
 * The address once the place a query names is in the hash, or null when the
 * query names none. The link's place wins over a hash that names another.
 * Without a tab, a widget stays in the query, where `parseAppRoute` reads it.
 */
export const liftedAddress = (search: string, hash: string): { search: string; hash: string } | null => {
  const params = new URLSearchParams(search);
  const view = params.get(VIEW_PARAM);
  if (!view) {
    if (!params.has(VIEW_PARAM) && !params.has(TAB_PARAM)) return null;
    // A stray, empty `view=` or a `tab` alone names nowhere; drop it and keep the hash.
    const rest = othersIn(search, new Set([VIEW_PARAM, TAB_PARAM]));
    return { search: rest.length ? `?${rest.join('&')}` : '', hash };
  }
  const tab = params.get(TAB_PARAM);
  const widget = params.get(WIDGET_PARAM);
  const parts = ['#/app', encodeURIComponent(view)];
  if (tab) {
    parts.push(encodeURIComponent(tab));
    if (widget) parts.push('w', encodeURIComponent(widget));
  }
  const dropped = new Set([VIEW_PARAM, TAB_PARAM, ...(tab && widget ? [WIDGET_PARAM] : [])]);
  const rest = othersIn(search, dropped);
  return { search: rest.length ? `?${rest.join('&')}` : '', hash: parts.join('/') };
};

/** Moves a link's place from the query into the hash, without a history entry. */
export const liftLinkedPlace = (): void => {
  try {
    const { pathname, search, hash } = window.location;
    const lifted = liftedAddress(search, hash);
    if (!lifted) return;
    window.history.replaceState(window.history.state, '', pathname + lifted.search + lifted.hash);
  } catch {
    /* file: or test */
  }
};
