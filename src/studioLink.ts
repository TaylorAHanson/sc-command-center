// A link from another app asking Widget Studio to start a widget over one asset:
//
//   ?studio=new&src=<app slug>&src_name=<app name>&asset=<catalog.schema.name>
//    &kind=metric_view|table|view&domain=<slug>&domain_name=<name>&back=<https link back>
//
// Sent by a governed data catalog app's "Create widget in Command Center" button.
// It rides in the query string, like a view link (linkedPlace.ts), so it survives
// the Databricks sign-in. `takeStudioLink` reads it once as the page loads and
// strips it from the address, so a reload or a copied link doesn't repeat it.
//
// Everything here is untrusted: it came from a link anyone could have written.
// So every value is checked against a narrow shape. A bad asset, kind or source
// drops the whole link; a bad optional part is dropped on its own. The prompt is
// built from those checked values alone: the asset name, the kind, and the
// domain's name (short plain text, quoted, with no quote of its own to break out
// with) or else its slug. It only ever fills in the composer — nothing is sent
// until the person reads it and presses send. The back link is shown only when the server says
// its host is on the admin's list (`studio_link_back_hosts`).
//
// Whether links are honoured at all is the `studio_links` capability, off by
// default. No imports, so tests/studio_link.test.ts can load this straight from src/.

export const STUDIO_PARAM = 'studio';

const LINK_PARAMS = new Set([STUDIO_PARAM, 'src', 'src_name', 'asset', 'kind', 'domain', 'domain_name', 'back']);

export type StudioLinkKind = 'metric_view' | 'table' | 'view';

export interface StudioLink {
  /** Slug of the app that sent the link. */
  source: string;
  /** Its display name, for "View in …"; the slug when the link carried none. */
  sourceName: string;
  /** Unity Catalog full name, as written (backticks kept). */
  asset: string;
  kind: StudioLinkKind;
  /** The domain's slug, as the sending app names it in its own links. */
  domain: string | null;
  /** The domain's display name, preferred over the slug in the prompt. */
  domainName: string | null;
  /** Absolute http(s) URL, not yet checked against the allowed hosts. */
  back: string | null;
}

const KINDS: ReadonlySet<string> = new Set(['metric_view', 'table', 'view']);
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
// Letters, digits, spaces and a little punctuation: a brand name, never markup or a prompt.
const SOURCE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &._-]{0,59}$/u;
// 1–3 dotted parts, each plain or `backticked`. Backticks may add spaces only: a
// name with punctuation in it is refused rather than passed to the model as text.
const UC_PART = '(?:[A-Za-z0-9_-]{1,255}|`[A-Za-z0-9_ -]{1,255}`)';
const UC_FULL_NAME = new RegExp(`^${UC_PART}(?:\\.${UC_PART}){0,2}$`);
// A domain's display name goes into the prompt, so it is held to words: letters,
// digits, single spaces and a little punctuation, never a quote or a line break.
const DOMAIN_NAME = /^[\p{L}\p{N}](?:[\p{L}\p{N}&'(),./_-]| (?! ))*$/u;
export const MAX_DOMAIN_NAME = 60;
const MAX_BACK_LENGTH = 2000;

export const isUcFullName = (value: string): boolean => UC_FULL_NAME.test(value);

const backLink = (raw: string | null): string | null => {
  if (!raw || raw.length > MAX_BACK_LENGTH) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
};

/** The studio link `search` carries, or null when there's none or any part fails its check. */
export const readStudioLink = (search: string): StudioLink | null => {
  const params = new URLSearchParams(search);
  if (params.get(STUDIO_PARAM) !== 'new') return null;
  const source = (params.get('src') || '').trim().toLowerCase();
  const asset = (params.get('asset') || '').trim();
  const kind = (params.get('kind') || '').trim();
  if (!SLUG.test(source) || !isUcFullName(asset) || !KINDS.has(kind)) return null;

  const rawName = (params.get('src_name') || '').trim();
  const sourceName = SOURCE_NAME.test(rawName) ? rawName : source;
  const rawDomain = (params.get('domain') || '').trim().toLowerCase();
  const domain = SLUG.test(rawDomain) ? rawDomain : null;
  const rawDomainName = (params.get('domain_name') || '').trim();
  const domainName = rawDomainName.length <= MAX_DOMAIN_NAME && DOMAIN_NAME.test(rawDomainName) ? rawDomainName : null;
  return {
    source, sourceName, asset, kind: kind as StudioLinkKind, domain, domainName, back: backLink(params.get('back')),
  };
};

/** `search` without the studio link's parameters, keeping anything else as written. */
export const withoutStudioLink = (search: string): string => {
  const rest = search.replace(/^\?/, '').split('&').filter(part => {
    if (!part) return false;
    const name = part.split('=', 1)[0];
    try {
      return !LINK_PARAMS.has(decodeURIComponent(name));
    } catch {
      return true;
    }
  });
  return rest.length ? `?${rest.join('&')}` : '';
};

const KIND_LABEL: Record<StudioLinkKind, string> = {
  metric_view: 'metric view',
  table: 'table',
  view: 'view',
};

/** The first request the composer is filled with. Built from checked names only. */
export const seedPrompt = (link: StudioLink): string => {
  const what = `${KIND_LABEL[link.kind]} \`${link.asset}\``;
  const research = link.kind === 'metric_view'
    ? 'Look up its measures and dimensions first'
    : 'Look up its columns and a few sample rows first';
  const domainLabel = link.domainName ? `"${link.domainName}"` : link.domain;
  const domain = domainLabel ? ` It belongs to the ${domainLabel} domain.` : '';
  return `Build a widget over the ${what}.${domain} ${research}, then suggest a good first view of it and build that.`;
};

let held: StudioLink | null = null;

/** Reads the studio link out of the address and removes it, without a history entry. */
export const takeStudioLink = (): void => {
  try {
    const { pathname, search, hash } = window.location;
    const params = new URLSearchParams(search);
    if (!params.has(STUDIO_PARAM)) return;
    held = readStudioLink(search);
    window.history.replaceState(window.history.state, '', pathname + withoutStudioLink(search) + hash);
  } catch {
    /* file: or test */
  }
};

export const pendingStudioLink = (): StudioLink | null => held;

export const clearStudioLink = (): void => {
  held = null;
};
