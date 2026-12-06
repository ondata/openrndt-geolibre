import type { FeatureCollection } from "geojson";
import {
  DATE_FIELDS,
  INSPIRE_THEMES,
  PAGE_SIZE,
  PANEL_ID,
  RNDT_BASE_URL,
  SEARCH_FIELDS,
  SERVICE_TYPES,
  SORT_OPTIONS,
  WFS_MAX_FEATURES,
  type Option,
} from "./constants";
import { toWgs84 } from "./crs";
import { FootprintsLayer } from "./footprints-layer";
import {
  ARCGIS_KIND,
  arcgisExportUrl,
  arcgisQueryUrl,
  arcgisRestFromWmts,
  parseArcgisCount,
  parseArcgisLayer,
  parseArcgisService,
  parseArcgisUrl,
  scaleNote,
  throwArcgisError,
  type ArcgisUrl,
} from "./arcgis";
import { answersWithImage, browserBlockNote, browserGetsImage, browserNeedsHttp, browserReaches, drawnBbox, fetchJson, fetchText, fetchTextFrom, GEO_EDITOR_PLUGIN_ID, isDesktop, reachableEndpoint, testTile, Unreachable, type RndtHost, type WmsLayerOptions } from "./host";
import {
  bestMatchingLayer,
  buildGetFeatureUrl,
  buildHitsUrl,
  parseHitsCount,
  capabilitiesUrl,
  fixAxisOrder,
  GEOGRAPHIC_CRS,
  getStylesUrl,
  parseWfsCapabilities,
  parseWmsCapabilities,
  pickJsonFormat,
  pickWmsCrs,
  preselectedName,
  PROBE_TILE_SIZE,
  probeBbox3857,
  probeGetMapUrl,
  arcgisWmsFromWmts,
  serviceBaseUrl,
  supportsWebMercator,
  upgradeToHttps,
  wmsLayerBounds,
  type WfsCapabilities,
  type WmsCapabilities,
  type WmsLayer,
} from "./ogc";
import { clearHistory, loadHistory, matchesEntry, saveHistory, whenLabel, withEntry, withTopUpdated, withoutEntry, type HistoryEntry } from "./history";
import type { PanelState } from "./project-state";
import { shareUrl, type LinkLayer, type LinkSearch } from "./url-params";
import { fmt, isItalian, tr, trCount } from "./i18n";
import { IT } from "./i18n-it";
import { agentText } from "./agent-text";
import { parseWmtsCapabilities, planWmtsLayer, wmtsCapabilitiesUrl, wmtsProbeUrl, type WmtsCapabilities, type WmtsLayer, type WmtsPlan } from "./wmts";
import { detailLoading, TOOL_WAIT_MS, type AssistantAdd, type AssistantSearch } from "./assistant";
import { bboxError, buildCurlCommand, buildSearchUrl, clampBbox, emptyForm, idForm, joinNames, recordIdIn, splitNames, type Bbox, type ResourceKind, type LinkKind, type SearchForm, type SpatialRel, type TextMode } from "./query";
import { footprints, parseSearchResponse, provenance, type RndtRecord, type RndtService } from "./records";
import {
  appendErrorLog,
  clearErrorLog,
  errorLogJsonl,
  loadSettings,
  readErrorLog,
  saveSettings,
  type Settings,
} from "./settings";
import {
  findTitle,
  improvesTitle,
  isDamagedTitle,
  lookupLayerTitleByCode,
  lookupLayerTitles,
  lookupOneLayerTitle,
  readableTitle,
} from "./layer-names";

type Child = Node | string | null | undefined | false;
type Where = "anywhere" | "view" | "drawn" | "box";
/** Where a search comes from, for the history: see `remember`. */
type SearchOrigin = "new" | "refine" | "page" | "none";
/** What a search ended with: the page shown, an error, or null when a newer search took its place. */
/** What pressing a control of the panel ended with. */
export type PressOutcome = { status: "done" | "error" | "waiting" | "running"; message: string; choices?: string[] };
export type SearchOutcome = { form: SearchForm; total: number; start: number; records: RndtRecord[] } | { error: string } | null;

/** Minimal DOM builder: `on*` props become listeners, the rest are properties or attributes. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2), value as EventListener);
    } else if (key === "className" || key === "textContent" || key === "value" || key === "checked" || key === "disabled" || key === "selected") {
      (el as unknown as Record<string, unknown>)[key] = value;
      // form.reset() goes back to the defaults, not to the current state.
      if (key === "checked") (el as unknown as HTMLInputElement).defaultChecked = value === true;
      if (key === "selected") (el as unknown as HTMLOptionElement).defaultSelected = value === true;
    } else {
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

function select(options: Option[], value: string, props: Record<string, unknown> = {}): HTMLSelectElement {
  return h(
    "select",
    { className: "ordt-input", ...props },
    ...options.map((o) => h("option", { value: o.value, selected: o.value === value }, o.label)),
  );
}

function radioGroup(name: string, options: Option[], value: string, onChange: () => void, className = "ordt-radios"): HTMLElement {
  return h(
    "div",
    { className, role: "radiogroup" },
    ...options.map((o) =>
      h(
        "label",
        { className: "ordt-radio" },
        h("input", { type: "radio", name, value: o.value, checked: o.value === value, onchange: onChange }),
        o.label,
      ),
    ),
  );
}

function checkedValue(root: HTMLElement, name: string): string {
  return root.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? "";
}

/** Show a question with one button per choice inside `container`; resolves with the chosen value. */
function askChoice(container: HTMLElement, message: string, choices: Option[]): Promise<string> {
  return new Promise((resolve) => {
    container.dataset.kind = "info";
    container.replaceChildren(
      message,
      h(
        "span",
        { className: "ordt-row ordt-choices" },
        ...choices.map((c) =>
          h("button", { className: "ordt-button", type: "button", onclick: () => resolve(c.value) }, c.label),
        ),
      ),
    );
  });
}

/** What `within` gives when the time is up. */
const SLOW = Symbol("slow");

const SLOW_CATALOGUE =
  "The catalogue is slow to answer: the search goes on in the panel. Tell the user; call search again in a while to read the page.";

const NOT_OPEN = "The RNDT panel is not open: open it from the Plugins menu.";

/** A tool's answer when the user pressed the assistant's Stop: the panel's own work goes on. */
const STOPPED = "Stopped by the user.";

/** How long a tool waits for the panel to render after asking GeoLibre to open it. */
const MOUNT_WAIT_MS = 2000;

/**
 * The promise's value, or SLOW when it takes more than `ms` or `signal`
 * aborts (the user's Stop, GeoLibre after opengeos/GeoLibre#3161): the work
 * itself goes on.
 */
function within<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | typeof SLOW> {
  return new Promise((resolve, reject) => {
    const stop = () => (clearTimeout(timer), resolve(SLOW));
    const timer = setTimeout(stop, ms);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    );
  });
}

/** Resolves when `done` holds, after `timeoutMs` or when `signal` aborts, checking every 100 ms. */
function waitUntil(done: () => boolean, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = Date.now() + timeoutMs;
    const check = () => (done() || signal?.aborted || Date.now() >= end ? resolve() : setTimeout(check, 100));
    check();
  });
}

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A WMS layer not offered in EPSG:3857: no other service of the record will do better. */
class NotInWebMercator extends Error {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isFeatureCollection(value: unknown): value is FeatureCollection {
  if (!value || typeof value !== "object") return false;
  const v = value as { type?: unknown; features?: unknown };
  return v.type === "FeatureCollection" && Array.isArray(v.features);
}

function isGeoJsonUrl(url: string): boolean {
  return /\.(geo)?json(\?|#|$)/i.test(url) || /[?&](f|format|outputformat)=[^&]*json/i.test(url);
}

/** A service as shown in the panel: OGC links to the same endpoint are merged. */
interface ServiceGroup extends RndtService {
  /** Layer or feature type named by any of the merged links. */
  layerHint: string | null;
  /** Set on a WMS or ArcGIS REST service the record does not declare, derived from this ArcGIS WMTS link. */
  derivedFrom?: string;
}

/** The name a layer is shown and added with: its title when it reads as one. ArcGIS names its WMS layers 0, 1, 2…: then even a code-like title says more. */
function shownTitle(l: { name: string; title: string }): string | null {
  return readableTitle(l.name, l.title) ?? (/^\d+$/.test(l.name) && l.title.trim() ? l.title.trim() : null);
}

/** Time each server has to answer the layer check of Share (#44). */
const SHARE_PROBE_TIMEOUT_MS = 2500;

/** A WMS read for adding its layers: by Add to map, or by a link (#44). */
interface PreparedWms {
  caps: WmsCapabilities;
  byName: Map<string, WmsLayer>;
  /** Said under the layers when the GetMap address is not the one the capabilities declare. */
  endpointNote: string | null | undefined;
  serverDraws3857: boolean;
  hostTakesCrs: boolean;
  crsOf: (layer: WmsLayer) => string | null;
  /** Why a layer with no `crsOf` cannot be shown, in words for the panel and a link (#69). */
  whyNot: (layer: WmsLayer) => string;
  /** The system the map is drawn in, when not Web Mercator (GeoLibre 3.5.1). */
  mapCrs: string | null;
}

/** An ArcGIS REST service read for adding its layers. */
interface PreparedArcgis {
  arcgis: ArcgisUrl;
  info: ReturnType<typeof parseArcgisService>;
  image: boolean;
  layers: ReturnType<typeof parseArcgisService>["layers"];
  /** The tile template a layer is added with, also what a saved project keeps of it. */
  tileUrl: (name: string) => string;
}

/** A WMTS read for adding its layers: how each layer is added, or why not. */
interface PreparedWmts {
  caps: WmtsCapabilities;
  plans: Map<string, WmtsPlan>;
  byName: Map<string, WmtsLayer>;
}

/** One tile of a WMTS layer in the project, in the view (#66). */
function wmtsLayerProbeUrl(source: Record<string, unknown>, view: Bbox | null): string | null {
  const template = Array.isArray(source.tiles) ? source.tiles[0] : null;
  if (typeof template !== "string") return null;
  const zoom = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);
  return wmtsProbeUrl(template, view, zoom(source.minzoom, 0), zoom(source.maxzoom, 22));
}

/**
 * A small GetMap of a WMS layer in the project, at the centre of the view,
 * from what the project keeps of it (#44): in its own system when that is
 * EPSG:3857 or geographic, else in EPSG:3857, as only CORS is asked.
 */
function wmsProbeUrl(source: Record<string, unknown>, layer: string, view: Bbox | null): string | null {
  const { url, version, crs } = source;
  if (typeof url !== "string") return null;
  const system = typeof crs === "string" && GEOGRAPHIC_CRS.includes(crs) ? crs : "EPSG:3857";
  try {
    return probeGetMapUrl(url, typeof version === "string" ? version : "1.3.0", layer, view, system);
  } catch {
    return null;
  }
}

/** One image of an ArcGIS tile layer in the project, at the centre of the view (#44). */
function arcgisProbeUrl(source: Record<string, unknown>, view: Bbox | null): string | null {
  const template = Array.isArray(source.tiles) ? source.tiles[0] : null;
  return typeof template === "string" ? template.replace("{bbox-epsg-3857}", probeBbox3857(view)) : null;
}

/**
 * Which layer of which service of the record a layer is, kept in its
 * metadata next to the provenance: Share reads it to put the layer in a
 * link (#44), and GeoLibre's Metadata dialog shows it.
 */
function layerSource(kind: "wms" | "wmts" | "arcgis", name: string): Record<string, string> {
  return { serviceType: kind === "wms" ? "WMS" : kind === "wmts" ? "WMTS" : "ArcGIS", layerName: name };
}

/** One key for every link to the same ArcGIS REST service, scheme and case aside. */
function arcgisKey(url: string): string | null {
  const parsed = parseArcgisUrl(url);
  return parsed ? parsed.serviceUrl.replace(/^https?:\/\//i, "").toLowerCase() : null;
}

/**
 * The record's services plus, for each ArcGIS WMTS, the WMS and the ArcGIS
 * REST service of the same service (both reproject on request, where a WMTS
 * draws only in its own tile grids). Each is added only when the record does
 * not already declare it.
 */
function servicesWithDerivedWms(services: RndtService[]): ServiceGroup[] {
  const groups = groupServices(services);
  const key = (url: string) => serviceBaseUrl(url).replace(/^https?:\/\//i, "").toLowerCase();
  const declared = new Set(groups.filter((g) => g.kind === "WMS").map((g) => key(g.url)));
  const declaredRest = new Set(groups.filter((g) => g.kind === ARCGIS_KIND).map((g) => arcgisKey(g.url)));
  const derived: ServiceGroup[] = [];
  for (const group of groups) {
    if (group.kind !== "WMTS") continue;
    const wms = arcgisWmsFromWmts(group.url);
    if (wms && !declared.has(key(wms))) {
      declared.add(key(wms));
      derived.push({ kind: "WMS", url: wms, layerHint: null, derivedFrom: group.url });
    }
    const rest = arcgisRestFromWmts(group.url);
    if (rest && !declaredRest.has(arcgisKey(rest))) {
      declaredRest.add(arcgisKey(rest));
      derived.push({ kind: ARCGIS_KIND, url: rest, layerHint: null, derivedFrom: group.url });
    }
  }
  return [...groups, ...derived];
}

/**
 * Records often list the same WMS/WFS twice (a GetCapabilities link and a
 * GetMap/GetFeature link naming the layer). Merge them by endpoint and keep the
 * layer name as a hint for preselection.
 */
export function groupServices(services: RndtService[]): ServiceGroup[] {
  const groups = new Map<string, ServiceGroup>();
  for (const service of services) {
    let key = service.url;
    let hint = preselectedName(service.url);
    const arcgis = service.kind === ARCGIS_KIND ? parseArcgisUrl(service.url) : null;
    if (arcgis) {
      // `…/MapServer` and `…/MapServer/3` are one service; the layer is a hint.
      key = `${ARCGIS_KIND} ${arcgisKey(service.url)}`;
      hint = arcgis.layerId;
    } else if (["WMS", "WFS", "WCS", "WMTS"].includes(service.kind)) {
      try {
        // The scheme is left out: a record may declare the same endpoint as
        // http:// and https:// (Emilia-Romagna WMS, 2026-09-27). A final
        // /ows, /wms, /wfs... is one GeoServer endpoint: Liguria records list
        // both geoserver/M1440/ows?service=WMS and geoserver/M1440/wms.
        const base = serviceBaseUrl(service.url).replace(/^https?:\/\//i, "").toLowerCase();
        key = `${service.kind} ${base.replace(/\/(?:ows|wms|wfs|wcs|wmts)(?=$|\?)/, "/ows")}`;
      } catch {
        // Not a parseable URL: keep it on its own.
      }
    }
    const existing = groups.get(key);
    if (existing) {
      existing.layerHint ??= hint;
      if (/^http:/i.test(existing.url) && /^https:/i.test(service.url)) existing.url = service.url;
    } else {
      // An ArcGIS group keeps the service URL: the layer comes from the hint.
      groups.set(key, { ...service, url: arcgis ? arcgis.serviceUrl : service.url, layerHint: hint });
    }
  }
  return Array.from(groups.values());
}

/** The type of a record as the catalogue gives it (dataset, series, service), in the panel's language. */
function recordType(type: string): string {
  const names: Record<string, string> = {
    dataset: tr("recordType.dataset", "dataset"),
    series: tr("recordType.series", "series"),
    service: tr("recordType.service", "service"),
  };
  return names[type] ?? type;
}

/** "Added 2 of 3 layers, named with their titles." */
function addedText(added: number, of: number): string {
  return trCount("service.added", "Added {{added}} of {{n}} layer, named with their titles.", "Added {{added}} of {{n}} layers, named with their titles.", of, {
    added: fmt(added),
  });
}

/** Layers already in the project, not added twice. */
function alreadyText(names: string[]): string {
  return trCount(
    "service.already",
    "Already on the map, not added again: {{names}}. Remove it from Layers to add it again.",
    "Already on the map, not added again: {{names}}. Remove them from Layers to add them again.",
    names.length,
    { names: names.join("; ") },
  );
}

/** The question before a large download, WFS or ArcGIS. */
function manyFeatures(total: number): string {
  return tr("features.many", "{{total}} features in this area. Downloading them all can be slow and use a lot of memory.", { total: fmt(total) });
}

function downloadChoices(): { value: string; label: string }[] {
  return [
    { value: "all", label: tr("features.all", "Download all") },
    { value: "first", label: tr("features.first", "First {{n}} only", { n: fmt(WFS_MAX_FEATURES) }) },
    { value: "cancel", label: tr("features.cancel", "Cancel") },
  ];
}

/** "3 layers", "1 layer". */
function layerCount(n: number): string {
  return trCount("layers.count", "{{n}} layer", "{{n}} layers", n);
}

/** Scroll a layer list to its first ticked row: the preselected layer may be far down. */
function showTicked(list: HTMLElement): void {
  const row = list.querySelector("input:checked")?.closest<HTMLElement>(".ordt-layer");
  if (row) list.scrollTop = row.offsetTop - 4;
}

/**
 * The layer to tick when the list opens: the one the record's link names, else,
 * for a dataset record, the layer closest to its title. A service record
 * describes the whole service: nothing is picked for the user.
 */
function wantedLayer(record: RndtRecord, service: ServiceGroup, layers: { name: string; title: string }[]): string | null {
  if (service.layerHint) return service.layerHint;
  return record.type === "service" ? null : bestMatchingLayer(record.title, layers);
}

/** Layers that can be ticked. */
function enabledCount(layers: { name: string }[], disabledReason: (name: string) => string | null): number {
  return layers.filter((l) => !disabledReason(l.name)).length;
}

/** Where the plugin lives: code, releases, issues. */
const PLUGIN_REPO_URL = "https://github.com/ondata/openrndt-geolibre";

/** GitHub mark, from Primer Octicons (mark-github-16, MIT). */
const GITHUB_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></svg>';

/** The plugin repo as a GitHub icon (the panel header takes plain text only). */
function repoLink(): HTMLAnchorElement {
  const link = h("a", {
    className: "ordt-link ordt-repo",
    href: PLUGIN_REPO_URL,
    target: "_blank",
    rel: "noopener",
    title: tr("footer.repoTitle", "The plugin on GitHub: code, releases, issues"),
    "aria-label": tr("footer.repoLabel", "The plugin on GitHub"),
  });
  link.innerHTML = GITHUB_MARK; // a constant, not user data
  return link;
}

/** RNDT contact, from the footer of geodati.gov.it (AgID). */
const RNDT_EMAIL = "info@rndt.gov.it";

/** An email the panel prepares and the user pastes into a mail program. */
export interface Email {
  to: string[];
  cc: string[];
  subject: string;
  body: string;
}

/**
 * An email to who publishes a record, for any request: it names the record and
 * leaves a place for the request. It goes to the record's point of contact,
 * with no copy to RNDT, which a question on a licence or an update does not
 * concern. With no address in the record it goes to RNDT and asks whom to
 * write to. In Italian, the language of the catalogue.
 */
export function contactEmail(record: RndtRecord): Email {
  const what = record.type === "service" ? "servizio" : "dataset";
  const about = [
    `Scheda: ${record.title}`,
    `Identificativo: ${record.id}`,
    `Pagina della scheda: ${record.htmlUrl}`,
    ...(record.organisation ? [`Ente: ${record.organisation}`] : []),
  ];
  if (record.contactEmails.length > 0) {
    return {
      to: record.contactEmails,
      cc: [],
      subject: `Richiesta sul ${what} ${record.title}`,
      body: [
        "Buongiorno,",
        "",
        `vi scrivo come referenti di un ${what} indicato nel Repertorio Nazionale dei Dati Territoriali (RNDT), che ho trovato con GeoLibre (plugin openrndt-geolibre).`,
        "",
        ...about,
        "",
        "[Scrivi qui la tua richiesta: un chiarimento sul dato, la licenza, un aggiornamento, un formato]",
        "",
        "Grazie e buon lavoro",
      ].join("\n"),
    };
  }
  return {
    to: [RNDT_EMAIL],
    cc: [],
    subject: `Contatto per il ${what} ${record.title}`,
    body: [
      "Buongiorno,",
      "",
      `vi ringrazio per il catalogo RNDT. Vorrei scrivere all'ente responsabile di questa scheda, che non indica un indirizzo email del punto di contatto.${
        record.organisation ? "" : " La scheda non indica nemmeno l'ente responsabile."
      } Potete indicarmi a chi rivolgermi?`,
      "",
      ...about,
      "",
      "Grazie e buon lavoro",
    ].join("\n"),
  };
}

/**
 * A report on a service that failed to load, with what is needed to check it:
 * record, service, error, time (UTC). It is addressed to the record's point of
 * contact, who runs the service, with RNDT in copy; to RNDT alone when the
 * record names no contact. In Italian, the language of the catalogue.
 */
export function errorReport(
  record: RndtRecord,
  service: RndtService,
  error: string,
  now = new Date(),
): Email {
  const toContact = record.contactEmails.length > 0;
  const app = isDesktop() ? "GeoLibre Desktop" : "GeoLibre";
  const intro = toContact
    ? `vi scrivo come referenti del servizio ${service.kind} indicato in una scheda del Repertorio Nazionale dei Dati Territoriali (RNDT). Ho provato ad aggiungerlo a una mappa (${app}, plugin openrndt-geolibre), ma il caricamento ha dato errore. Metto in copia il RNDT.`
    : `vi ringrazio per il catalogo RNDT. Ho provato ad aggiungere a una mappa un servizio ${service.kind} indicato in una scheda del catalogo (${app}, plugin openrndt-geolibre), ma il caricamento ha dato errore.`;
  return {
    to: toContact ? record.contactEmails : [RNDT_EMAIL],
    cc: toContact ? [RNDT_EMAIL] : [],
    subject: `Errore nel caricamento del servizio ${service.kind} - ${record.title}`,
    body: [
      "Buongiorno,",
      "",
      intro,
      "",
      `Scheda: ${record.title}`,
      `Identificativo: ${record.id}`,
      `Pagina della scheda: ${record.htmlUrl}`,
      ...(record.organisation ? [`Ente: ${record.organisation}`] : []),
      `Servizio: ${service.url}`,
      `Errore: ${error}`,
      `Data e ora (UTC): ${now.toISOString().slice(0, 16).replace("T", " ")}`,
      "",
      "Vi segnalo il problema nel caso sia utile per verificare il servizio o la scheda.",
      "",
      "Grazie e buon lavoro",
    ].join("\n"),
  };
}

/** An email as text to paste into a new one: recipients and subject first. */
export function emailText(report: Email): string {
  return [
    `A: ${report.to.join(", ")}`,
    ...(report.cc.length ? [`Cc: ${report.cc.join(", ")}`] : []),
    `Oggetto: ${report.subject}`,
    "",
    report.body,
  ].join("\n");
}

/** Layers above which the layer menu gets a filter field (Veneto WFS: 1,068). */
const FILTER_THRESHOLD = 30;

/**
 * Above this many layers the list opens folded: only the ticked rows and a
 * "Show all" button, so the next service of the record stays in sight (a WFS
 * with 1,068 feature types pushed the WMS below the fold, 2026-10-02).
 */
const FOLD_THRESHOLD = 8;
/** Group layers of one WMS that get a test tile: each is a request, and the list waits for them. */
const MAX_GROUP_TESTS = 10;

const LINK_KINDS: LinkKind[] = ["WMS", "WFS", "ArcGIS REST"];
const KIND_OPTIONS = (): Option[] => [
  { value: "all", label: tr("kind.all", "All") },
  { value: "data", label: tr("kind.data", "Data") },
  { value: "services", label: tr("kind.services", "Services") },
];
const TEXT_MODES = (): Option[] => [
  { value: "all", label: tr("mode.all", "All words") },
  { value: "any", label: tr("mode.any", "Any word") },
  { value: "lucene", label: "Lucene" },
];

/**
 * The options of constants.ts in the panel's language (#3). Their English
 * labels stay there for "Copy for an agent"; an INSPIRE theme in Italian is
 * its catalogue value, already the Italian name.
 */
const themeOptions = (): Option[] => INSPIRE_THEMES.map((o) => (isItalian() ? { ...o, label: o.value } : o));
const optionsIn = (options: Option[], labels: Record<string, string>): Option[] => options.map((o) => ({ ...o, label: labels[o.value] ?? o.label }));
const serviceTypeOptions = () =>
  optionsIn(SERVICE_TYPES, {
    view: tr("serviceType.view", "View (WMS, WMTS)"),
    download: tr("serviceType.download", "Download (WFS, ATOM)"),
    discovery: tr("serviceType.discovery", "Discovery (CSW)"),
    transformation: tr("serviceType.transformation", "Transformation"),
    invoke: tr("serviceType.invoke", "Invoke"),
    other: tr("serviceType.other", "Other"),
  });
const searchFieldOptions = () =>
  optionsIn(SEARCH_FIELDS, {
    "": tr("field.anywhere", "Anywhere"),
    title: tr("field.title", "Title"),
    description: tr("field.abstract", "Abstract"),
    apiso_Lineage_txt: tr("field.lineage", "Lineage"),
    apiso_AccessConstraints_s: tr("field.limitation", "Use limitation"),
  });
const dateFieldOptions = () =>
  optionsIn(DATE_FIELDS, {
    apiso_RevisionDate_dt: tr("dateField.revision", "Revision"),
    apiso_PublicationDate_dt: tr("dateField.publication", "Publication"),
    apiso_CreationDate_dt: tr("dateField.creation", "Creation"),
    sys_created_dt: tr("dateField.catalogue", "Added to catalogue"),
    apiso_Modified_dt: tr("dateField.modified", "Record modified"),
  });
const sortOptions = () =>
  optionsIn(SORT_OPTIONS, {
    "": tr("sort.relevance", "Relevance"),
    "title:asc": tr("sort.titleAsc", "Title A-Z"),
    "title:desc": tr("sort.titleDesc", "Title Z-A"),
    "apiso_Modified_dt:desc": tr("sort.newest", "Metadata date, newest first"),
    "apiso_Modified_dt:asc": tr("sort.oldest", "Metadata date, oldest first"),
  });

/** A help example: clicking it fills text, mode and field, then searches. */
interface SearchExample {
  mode: TextMode;
  text: string;
  /** "Search in" value; "" is Anywhere. */
  field?: string;
  note: string;
}

const SEARCH_EXAMPLES = (): SearchExample[] => [
  {
    mode: "all",
    text: "catastale comune misiliscemi",
    note: tr("example.all", "every word must appear"),
  },
  {
    mode: "any",
    text: "idrografia fiumi",
    note: tr("example.any", "one word is enough: more results"),
  },
  { mode: "lucene", text: '"comune di misiliscemi"', note: tr("example.phrase", "exact phrase") },
  { mode: "lucene", text: "catastale AND NOT comune", note: tr("example.not", "exclude a word") },
  {
    mode: "lucene",
    text: 'catastale AND NOT EnteResponsabile_s:"Agenzia delle Entrate"',
    note: tr("example.org", "leave out an organisation (from about 8,100 records to about 440); the name must be exact, case included"),
  },
  { mode: "all", text: "misilis*", note: tr("example.star", "* truncates a word, in every mode") },
];

/** One entry per "Search in" option, same order as SEARCH_FIELDS. */
const FIELD_EXAMPLES = (): SearchExample[] => [
  { mode: "all", text: "ortofoto", field: "", note: tr("fieldHelp.anywhere", "the whole record") },
  { mode: "all", text: "ortofoto", field: "title", note: tr("fieldHelp.title", "the title only") },
  {
    mode: "all",
    text: "ortofoto",
    field: "description",
    note: tr("fieldHelp.abstract", "the abstract, the description of the resource"),
  },
  {
    mode: "all",
    text: "ortofoto",
    field: "apiso_Lineage_txt",
    note: tr("fieldHelp.lineage", "how the data were produced: sources, methods, processing"),
  },
  {
    mode: "all",
    text: "*CC*",
    field: "apiso_AccessConstraints_s",
    note: tr(
      "fieldHelp.limitation",
      "conditions of use and access, e.g. the licence. The statement is stored as one exact, case-sensitive value: a plain word matches only if it is the whole statement, so surround words with *",
    ),
  },
];

/** One entry per "Where" option, same order as WHERE_OPTIONS (defined below). */
const WHERE_HELP = (): { value: Where; note: string; box?: string }[] => [
  { value: "anywhere", note: tr("whereHelp.anywhere", "no area filter, the whole catalogue") },
  {
    value: "view",
    note: tr("whereHelp.view", "the part of the map visible when you press Search; moving the map afterwards does not search again"),
  },
  {
    value: "drawn",
    note: tr(
      "whereHelp.drawn",
      "the rectangle around all the shapes drawn with GeoEditor, not their exact outline; a single point becomes a square of about 100 m. Choosing it turns GeoEditor on",
    ),
  },
  {
    value: "box",
    note: tr("whereHelp.box", "four numbers in degrees (WGS84): west, south, east, north. Example, the province of Palermo:"),
    box: "12.95, 37.60, 14.30, 38.30",
  },
];

/** A "?" button that shows and hides `box`, an inline help panel. */
/** Shortcuts under the date range: days back from today. */
const DATE_PRESETS = (): [string, number][] => [
  [tr("datePreset.week", "Last week"), 7],
  [tr("datePreset.month", "Last month"), 30],
  [tr("datePreset.year", "Last year"), 365],
];

/** yyyy-mm-dd in local time (`toISOString` would give the UTC day). */
function localIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function helpToggle(box: HTMLElement, label: string): HTMLButtonElement {
  const button = h(
    "button",
    {
      className: "ordt-help-toggle",
      type: "button",
      "aria-expanded": "false",
      "aria-controls": box.id,
      "aria-label": label,
      title: label,
      onclick: () => {
        box.hidden = !box.hidden;
        button.setAttribute("aria-expanded", String(!box.hidden));
      },
    },
    "?",
  );
  return button;
}

/** An inline help panel, hidden until its "?" is pressed. */
function helpBox(id: string, ...children: (Node | string)[]): HTMLElement {
  return h("div", { className: "ordt-help", id, hidden: true }, ...children);
}

/**
 * A ⋯ button with its menu; picking an item closes the menu. The menu opens
 * under the button, or above it when it would end under the footer or the edge
 * of the window and there is room above (the ⋯ of the detail view is often the
 * last row of the panel).
 */
function menuWrap(menu: HTMLElement, label: string): HTMLElement {
  const button: HTMLButtonElement = h(
    "button",
    {
      className: "ordt-button ordt-menu-button",
      type: "button",
      "aria-label": label,
      title: label,
      "aria-haspopup": "menu",
      onclick: () => {
        menu.hidden = !menu.hidden;
        menu.classList.remove("ordt-menu-up");
        if (menu.hidden) return;
        // Open downwards unless that leaves the visible part of the panel and
        // there is room above. The panel scrolls inside a GeoLibre container
        // that clips the menu at its edges; the footer limits it only when it
        // sits at the bottom of that view, and the search bar and the other
        // bars stuck at the top cover it (a record alone in the results opened
        // its menu under the search bar).
        const panel = button.closest(".ordt-panel");
        let scroller = panel?.parentElement ?? null;
        while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        const view = scroller?.getBoundingClientRect();
        let floor = Math.min(window.innerHeight, view ? view.bottom : Infinity);
        const footer = panel?.querySelector(".ordt-footer")?.getBoundingClientRect();
        if (footer && footer.height && footer.bottom >= floor - 2) floor = footer.top;
        const top = button.getBoundingClientRect().top;
        let ceiling = Math.max(0, view ? view.top : 0);
        for (const bar of panel?.querySelectorAll(".ordt-search-bar, .ordt-results-head, .ordt-detail-bar") ?? []) {
          const rect = bar.getBoundingClientRect();
          if (rect.height && rect.bottom <= top) ceiling = Math.max(ceiling, rect.bottom);
        }
        const box = menu.getBoundingClientRect();
        if (box.bottom > floor && top - box.height - 4 >= ceiling) menu.classList.add("ordt-menu-up");
      },
    },
    "⋯",
  );
  menu.addEventListener("click", (event) => {
    // An item that confirms in its own label ("Copied…") keeps the menu open.
    const item = (event.target as HTMLElement).closest("button");
    if (item && !item.hasAttribute("data-keep-open")) menu.hidden = true;
  });
  return h("span", { className: "ordt-menu-wrap" }, button, menu);
}

/**
 * A button that copies an email to the clipboard, with its recipients written
 * beside it: the desktop app opens no mailto: link. One shape for the error
 * report of a service and for the email to the organisation of a record.
 */
function copyEmailControl(label: string, email: Email, to: string, className: string, title: string): HTMLElement {
  const button = h("button", { className: `ordt-button ${className}`, type: "button", title }, label);
  button.addEventListener("click", () => {
    void navigator.clipboard?.writeText(emailText(email)).then(
      () => {
        button.textContent = tr("email.copied", "Copied: paste it into a new email");
        setTimeout(() => (button.textContent = label), 3000);
      },
      () => undefined,
    );
  });
  return h("span", { className: "ordt-report-wrap" }, button, " ", h("span", { className: "ordt-muted" }, tr("email.to", "(to {{to}})", { to })));
}

/** "Copy error report", under the error of a service that failed to load. */
function reportControl(record: RndtRecord, service: RndtService, error: string): HTMLElement {
  const report = errorReport(record, service, error);
  return copyEmailControl(
    tr("report.copy", "Copy error report"),
    report,
    report.cc.length ? tr("report.toWithCopy", "{{to}}, RNDT in copy", { to: report.to.join(", ") }) : report.to.join(", "),
    "ordt-report",
    tr("report.title", "Copy recipients, subject and text of an email about this error"),
  );
}

/** A titled part of "Search help": the panel inside is always shown there. */
function helpSection(title: string, box: HTMLElement): HTMLElement {
  box.hidden = false;
  return h("section", { className: "ordt-help-section" }, h("h3", {}, title), box);
}

/** A help panel made of plain paragraphs. */
function textHelp(id: string, paragraphs: string[]): HTMLElement {
  return helpBox(id, ...paragraphs.map((text) => h("p", {}, text)));
}

/** A "Label: explanation" list item, as in the "Where" help. */
function termItem(term: string, note: string): HTMLElement {
  return h("li", {}, h("strong", {}, term), `: ${note}`);
}

/*
 * Figures in the help texts were measured on geodati.gov.it on 2026-09-27
 * (23,831 records) and rounded, so they stay true as the catalogue grows.
 */
const RESOURCES_HELP = (): [string, string][] => [
  [tr("kind.all", "All"), tr("kindHelp.all", "data and services")],
  [tr("kind.data", "Data"), tr("kindHelp.data", "records describing datasets and dataset series, about 20,700")],
  [
    tr("kind.services", "Services"),
    tr(
      "kindHelp.services",
      "records describing a web service (WMS, WFS, ATOM and others), about 3,200; a menu lets you pick the service type. INSPIRE theme and Open data only do not apply to services",
    ),
  ],
];

const RESOURCES_NOTE = () =>
  tr(
    "kindHelp.note",
    "This is the type of the record, not what you can do with it: a dataset record often links to a WMS or WFS too. The cadastral maps are about 7,700 dataset records, each with a WMS and a WFS, while the national cadastral service is a single service record. To find what you can add to the map, use Available as.",
  );

const AVAILABLE_AS_HELP = () => [
  tr(
    "availableHelp.what",
    "Keeps the records that link to a WMS, a WFS or an ArcGIS REST service, the services this plugin can add to the map, whatever the record type. With more boxes ticked, one of them is enough: idrografia finds about 1,130 records, 590 of them with a WMS or WFS.",
  ),
  tr(
    "availableHelp.how",
    "The check looks for wms or wfs in the link address, so it matches the WMS and WFS badges of the results in about 99 cases out of 100. ArcGIS REST looks for a MapServer, ImageServer or FeatureServer under rest/services: about 1,600 records, about 650 of them with no WMS or WFS (Arpae Emilia-Romagna, Regione Lombardia, Arpa Piemonte).",
  ),
];

const THEME_HELP = () => [
  tr(
    "themeHelp.what",
    "One of the 34 INSPIRE themes, as declared by the publisher. Almost every dataset has one; services have none, so with Services this filter is ignored.",
  ),
];

/** Under the two fields greyed out with Services (#33). */
const SERVICES_NO_THEME = () => tr("services.noTheme", "Not with Services: the catalogue gives services no theme.");
const SERVICES_NO_LICENCE = () => tr("services.noLicence", "Not with Services: the catalogue gives services no licence.");

const KEYWORDS_HELP = () => [
  tr(
    "keywordsHelp.match",
    "Keywords as the publisher wrote them. The match is exact and case-sensitive: opendata finds thousands of records, OpenData only a few.",
  ),
  tr("keywordsHelp.several", "Separate several keywords with commas: a record needs just one of them."),
];

const ORGANISATION_HELP = () => [
  tr(
    "orgHelp.owner",
    "The owner of the resource, with its name as in the IPA index of public administrations, not the metadata contact. Part of the name is enough and case does not matter: piemonte finds Regione Piemonte.",
  ),
  tr(
    "orgHelp.publisher",
    "Data are listed under whoever published them: data commissioned by a municipality but published by its Region appear under the Region.",
  ),
  tr(
    "orgHelp.several",
    "Separate several organisations with commas; put a name that holds a comma in double quotes. Hide these hides them instead: entrate hides Agenzia delle Entrate, which alone publishes about a third of the catalogue (its municipal cadastral maps).",
  ),
  tr(
    "orgHelp.menu",
    "In the results, the ⋯ menu of a record keeps only its organisation or hides it, or keeps only the records of its owner by the IPA code at the start of its id (r_piemon), which also finds other spellings of the name and records that name no organisation.",
  ),
];

const OPEN_DATA_HELP = () => [
  tr(
    "openDataHelp.what",
    "Records whose publisher filled in the open data field. It is a declaration, not a check: the field may hold a licence (CC BY 4.0), just the words open data, or even a non-commercial licence.",
  ),
  tr("openDataHelp.left", "Records that state an open licence only in another field are left out. Ignored with Services."),
];

const DATE_HELP = (): [string, string][] => [
  [tr("dateField.revision", "Revision"), tr("dateHelp.revision", "the last update of the resource")],
  [tr("dateField.publication", "Publication"), tr("dateHelp.publication", "when the resource was published")],
  [tr("dateField.creation", "Creation"), tr("dateHelp.creation", "when the resource was produced")],
  [
    tr("dateField.catalogue", "Added to catalogue"),
    tr(
      "dateHelp.catalogue",
      "when the record entered the RNDT catalogue, not a date of the resource. Every record has it, but 23,342 records carry 25 April 2026, when the catalogue was loaded in bulk: it tells new records only after that day",
    ),
  ],
  [
    tr("dateField.modified", "Record modified"),
    tr("dateHelp.modified", "when the record was last changed, not a date of the resource. Every record has it; Newest and Oldest sort by it"),
  ],
];

/**
 * "Relevance" without any text is the order the catalogue indexed the records
 * in (measured 2026-10-02: `updated` grows by milliseconds page after page),
 * so the newest metadata come first instead. The form keeps "Relevance": as
 * soon as a text is typed, the catalogue weighs it.
 */
export function withEffectiveSort(form: SearchForm): SearchForm {
  return form.sort === "" && form.text.trim() === "" ? { ...form, sort: "apiso_Modified_dt:desc" } : form;
}

const SORT_HELP = (): [string, string][] => [
  [
    tr("sort.relevance", "Relevance"),
    tr(
      "sortHelp.relevance",
      "the records that best match the words searched come first. Without any text the catalogue has nothing to weigh and gives the records in the order it indexed them, so the newest metadata come first instead",
    ),
  ],
  [tr("sortHelp.titleTerm", "Title"), tr("sortHelp.title", "alphabetical order")],
  [
    tr("sortHelp.dateTerm", "Metadata date"),
    tr("sortHelp.date", "when the record was last updated in the catalogue. It is not one of the dates of the Date filter"),
  ],
];

const SORT_NOTE = () =>
  tr("sortHelp.note", "The catalogue cannot sort by the resource dates (revision, publication, creation): it ignores that request.");
/**
 * The area chip of a history entry, written in the language of the day it was
 * saved (#3): read in English and in Italian alike.
 */
const both = (key: string, english: string) => [english, IT[key] ?? english];
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AREA_INSIDE = new RegExp(`^(${both("chip.inside", "Inside: {{area}}").map((t) => escapeRe(t.replace("{{area}}", ""))).join("|")})`);
const AREA_NAME = new RegExp(
  `^(${[...both("chip.view", "Map view"), ...both("chip.drawn", "Drawn shapes"), ...both("chip.saved", "Saved area"), ...both("chip.box", "Box {{box}}").map((t) => t.replace("{{box}}", ""))]
    .map(escapeRe)
    .join("|")})`,
);

/** The search bar's text box and button join the form through this id. */
const FORM_ID = "ordt-search-form";

const WHERE_OPTIONS = (): Option[] => [
  { value: "anywhere", label: tr("where.anywhere", "Anywhere") },
  { value: "view", label: tr("where.view", "Current map view") },
  { value: "drawn", label: tr("where.drawn", "Drawn shapes (GeoEditor)") },
  { value: "box", label: tr("where.box", "Box (west, south, east, north)") },
];
const ORG_MODES = (): Option[] => [
  { value: "only", label: tr("orgMode.only", "Show only these") },
  { value: "hide", label: tr("orgMode.hide", "Hide these") },
];
const SPATIAL_RELS = (): Option[] => [
  { value: "Intersects", label: tr("spatial.touches", "Touches the area") },
  { value: "Within", label: tr("spatial.inside", "Inside the area") },
];

/**
 * The RNDT search panel. Renders into the container GeoLibre hands to
 * `registerRightPanel`, owns the footprints layer and talks to the host API.
 */
export class RndtPanel {
  private root: HTMLElement | undefined;
  private formEl!: HTMLFormElement;
  private statusEl!: HTMLElement;
  private listEl!: HTMLElement;
  private pagerEl!: HTMLElement;
  /** The same pager above the list (#12), so the next page needs no scrolling. */
  private pagerTopEl!: HTMLElement;
  /** Text box and Search button, kept at the top while the panel scrolls. */
  private searchBarEl!: HTMLElement;
  /** One line with the filters of the last search, shown while the form is folded. */
  private summaryEl!: HTMLElement;
  private filtersLinkEl!: HTMLButtonElement;
  private zoomLinkEl: HTMLButtonElement | false | undefined;
  private emptyEl!: HTMLElement;
  private detailBarEl!: HTMLElement;
  private summaryToggleEl!: HTMLButtonElement;
  private chipsEl!: HTMLElement;
  private clearAllEl!: HTMLButtonElement;
  /** Under the chips: theme or open data set with Services, so not sent, and the way to datasets. */
  private skippedEl!: HTMLElement;
  /** Number of active advanced filters, next to "Advanced filters". */
  private advancedCountEl!: HTMLElement;
  /** "Search help": the help of the fields that have no "?" of their own. */
  private helpEl!: HTMLElement;
  /** Pager, curl, sort and the ⋯ menu, kept below the search bar. */
  private resultsHeadEl!: HTMLElement;
  private resultActionsEl!: HTMLElement;
  private sortEl!: HTMLSelectElement;
  private zoomRowEl!: HTMLElement;
  private helpToggleEl!: HTMLButtonElement;
  private footerEl!: HTMLElement;
  /** "Settings": per-user options, stored on this computer only. */
  private settingsEl!: HTMLElement;
  private settingsToggleEl!: HTMLButtonElement;
  private logCountEl!: HTMLElement;
  private settings: Settings = loadSettings();
  /** Recent searches, newest first (see `history.ts`). */
  private history: HistoryEntry[] = loadHistory();
  private historyEl!: HTMLElement;
  private historyCountEl!: HTMLElement;
  /** The highlighted entry of the open list, or -1 for the search box. */
  private historyHi = -1;
  private historyConfirm = false;
  /** Whether the text in the box was typed since the list opened: only then it narrows the list. */
  private historyTyped = false;
  /** Whether the first entry of the history is the search on screen. */
  private tracksTop = false;
  /** Set before a submit that changes the search on screen (a chip removed) instead of starting one. */
  private refining = false;
  /** The box of a search run again from the history or a project, and what its area was called. */
  private savedArea: { box: string; label: string } | null = null;
  private footprintsLayer: FootprintsLayer | null = null;
  private records: RndtRecord[] = [];
  private total = 0;
  private start = 1;
  /** The record shown in the detail view, or null while the list is shown. */
  private detailId: string | null = null;
  private detailEl!: HTMLElement;
  private requestSeq = 0;
  private lastForm: SearchForm | null = null;
  /** Called when what `projectState` gives changes: a search done, a record opened or closed, results cleared (#61). */
  onStateChange: (() => void) | null = null;
  /** Gives each layer list its own radio group name. */
  private layerListSeq = 0;
  /** Layer rows of the open detail view, to tell apart layers that would get the same name. */
  private detailRows: { kind: string; code: string; title: () => string; row: HTMLElement }[] = [];
  /** WMS layers added from this panel ("GetMap URL|layer" → GeoLibre layer id), to spot them in the project. */
  private addedWms = new Map<string, string>();
  private projectWmsCache: Map<string, string> | null = null;
  /** Watches the sticky bars' heights; stopped when the panel is destroyed. */
  private stickyObserver: ResizeObserver | null = null;
  private copyQueryEl!: HTMLButtonElement;
  private copyAgentLabelEl!: HTMLElement;
  private shareLabelEl!: HTMLElement;
  private copyAgentHintEl!: HTMLElement;
  private footprintsToggleEl!: HTMLButtonElement;
  /** A search asked by a link before the first mount. */
  private pendingLink: LinkSearch | null = null;
  private pendingLayers: LinkLayer[] = [];
  private pendingFit: ((bbox: Bbox) => void) | undefined;
  /** Under the filters: how the layers of a link were added (#44). */
  private linkNoteEl!: HTMLElement;
  /** A state given by a project before the first mount. */
  private pendingState: PanelState | null = null;
  /** The id the last search opened by itself (an id typed as text), or null. */
  private lastId: string | null = null;

  constructor(private readonly app: RndtHost) {}

  /**
   * Render into the host container. GeoLibre calls `render` every time the
   * panel becomes active and empties the container on close, so the same DOM
   * (form, results) is reused: closing and reopening keeps the state.
   */
  mount(container: HTMLElement): () => void {
    if (!this.root) {
      this.root = h("div", { className: "ordt-panel" });
      this.formEl = this.buildForm();
      this.searchBarEl = this.buildSearchBar();
      this.summaryEl = this.buildSummary();
      this.linkNoteEl = h("p", { className: "ordt-note ordt-link-note", hidden: true });
      this.statusEl = h("div", { className: "ordt-status", role: "status", "aria-live": "polite" });
      this.listEl = h("ol", { className: "ordt-results" });
      this.pagerEl = h("div", { className: "ordt-pager" });
      this.pagerTopEl = h("div", { className: "ordt-pager ordt-pager-top" }, this.statusEl);
      this.resultsHeadEl = this.buildResultsHead();
      this.settingsEl = this.buildSettings();
      this.emptyEl = h("div", { className: "ordt-empty ordt-small", hidden: true });
      this.detailBarEl = h("div", { className: "ordt-detail-bar ordt-small", hidden: true });
      this.detailEl = h("section", { className: "ordt-detail-view", hidden: true, "aria-label": tr("detail.aria", "Record details") });
      this.footerEl = this.buildFooter();
      this.root.append(
        this.searchBarEl,
        this.formEl,
        this.helpEl,
        this.settingsEl,
        this.summaryEl,
        this.linkNoteEl,
        this.resultsHeadEl,
        this.listEl,
        this.emptyEl,
        this.pagerEl,
        this.detailBarEl,
        this.detailEl,
        this.footerEl,
      );
      // The desktop app keeps target="_blank" links in an in-app window: hand
      // them to the system browser when the host can.
      this.root.addEventListener("click", (event) => {
        const link = (event.target as HTMLElement).closest?.<HTMLAnchorElement>('a[target="_blank"]');
        if (!link || !this.app.openExternalUrl || !/^https?:/i.test(link.href)) return;
        event.preventDefault();
        this.app.openExternalUrl(link.href);
      });
      // A click anywhere else closes the open ⋯ menus.
      this.root.addEventListener("click", (event) => {
        for (const menu of this.root!.querySelectorAll<HTMLElement>(".ordt-menu:not([hidden])")) {
          if (!menu.parentElement!.contains(event.target as Node)) menu.hidden = true;
        }
      });
      this.trackStickyHeights();
      this.setStatus(tr("status.start", "Search the Italian national catalogue of spatial data (RNDT)."));
    }
    container.append(this.root);
    // A link is the newer request: it wins over the state of the project.
    const [link, layers, fit, state] = [this.pendingLink, this.pendingLayers, this.pendingFit, this.pendingState];
    this.pendingLink = this.pendingState = null;
    this.pendingLayers = [];
    this.pendingFit = undefined;
    if (link || layers.length) this.searchFromLink(link, layers, fit);
    else if (state) this.restore(state);
    return () => this.root?.remove();
  }

  /**
   * Run the search a link asks for (`?rndt=`, `?rndtKind=`, … see
   * url-params.ts): now, or at the first mount when GeoLibre has not rendered
   * the panel yet. The link's form replaces the whole form, every field it
   * leaves out at its default and the area Anywhere without a box, so the same
   * link finds the same records for everyone. Its layers are added alongside;
   * `fit`, given when the link sets no view, moves the map to them (#49).
   */
  searchFromLink(link: LinkSearch | null, layers: LinkLayer[] = [], fit?: (bbox: Bbox) => void): void {
    if (!this.root) {
      this.pendingLink = link;
      this.pendingLayers = layers;
      this.pendingFit = fit;
      return;
    }
    if (link) {
      this.writeForm(link.form);
      this.formEl.requestSubmit();
    }
    void this.addLinkLayers(layers, fit);
  }

  /** What a project saves of the panel: the last search, its page, the open record. Null before any search. */
  projectState(): PanelState | null {
    if (!this.root || !this.lastForm) return this.pendingState;
    // The form keeps the sort order chosen ("Relevance" when the catalogue was
    // asked the newest first); a record opened by its id is saved as that text.
    const form = this.lastId
      ? { ...emptyForm(), text: this.lastId }
      : { ...this.lastForm, sort: this.field<HTMLSelectElement>("sort").value };
    return { v: 1, form, start: this.start, recordId: this.detailId };
  }

  /**
   * Bring back a search saved in a project: now, or at the first mount.
   * GeoLibre gives the state again when the map is re-created (a basemap
   * swap): one equal to what the panel shows does nothing.
   */
  restore(state: PanelState): void {
    if (!this.root) {
      this.pendingState = state;
      return;
    }
    if (JSON.stringify(state) === JSON.stringify(this.projectState())) return;
    this.writeForm(state.form);
    // The box of a project is a saved area too. A search a project brings was not made here: not in the history.
    if (state.form.bbox) this.savedArea = { box: this.field<HTMLInputElement>("box").value.trim(), label: tr("chip.saved", "Saved area") };
    void this.search(state.start, undefined, state.recordId, "none");
  }

  /**
   * Back to an empty panel: a project that carries no search was opened, and
   * the search on screen belongs to the project before it. A form filled in
   * but never searched is left alone.
   */
  reset(): void {
    this.pendingState = null;
    if (!this.root || !this.lastForm) return;
    this.formEl.reset();
    this.field<HTMLInputElement>("text").value = "";
    this.afterReset();
    this.clearResults();
    this.chipsEl.replaceChildren();
    this.lastId = null;
    this.setStatus(tr("status.start", "Search the Italian national catalogue of spatial data (RNDT)."));
  }

  /** Put a search into the form's fields, the inverse of `readForm`. The area becomes a box, or Anywhere. */
  private writeForm(form: SearchForm): void {
    const setRadio = (name: string, value: string) => {
      const radio = this.formEl.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
      if (radio) radio.checked = true;
    };
    const setChecks = (name: string, values: string[]) => {
      for (const box of this.formEl.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
        box.checked = values.includes(box.value);
      }
    };
    this.field<HTMLInputElement>("text").value = form.text;
    setRadio("textMode", form.textMode);
    this.field<HTMLSelectElement>("field").value = form.field;
    setRadio("kind", form.kind);
    setChecks("availableAs", form.availableAs);
    setChecks("serviceType", form.serviceTypes);
    this.field<HTMLSelectElement>("theme").value = form.inspireThemes[0] ?? "";
    this.field<HTMLInputElement>("keywords").value = form.keywords;
    this.field<HTMLInputElement>("ipa").value = form.ipa;
    this.field<HTMLInputElement>("organisation").value = form.organisation;
    this.setOrgMode(form.invertOrganisation ? "hide" : "only");
    this.field<HTMLInputElement>("openData").checked = form.openDataOnly;
    this.field<HTMLSelectElement>("dateField").value = form.dateField;
    this.field<HTMLInputElement>("dateFrom").value = form.dateFrom;
    this.field<HTMLInputElement>("dateTo").value = form.dateTo;
    this.field<HTMLSelectElement>("sort").value = form.sort;
    const where = this.field<HTMLSelectElement>("where");
    where.value = form.bbox ? "box" : "anywhere";
    where.dispatchEvent(new Event("change"));
    this.field<HTMLInputElement>("box").value = form.bbox ? form.bbox.join(", ") : "";
    setRadio("spatialRel", form.spatialRel);
    this.syncClearButtons();
    this.syncKind();
  }

  /**
   * The fields that follow the Type: Service type shows with Services only;
   * INSPIRE theme and Open data only are greyed out with Services, their
   * values kept for Data or All. The catalogue gives services neither field
   * (0 of 3,163 services, 2026-10-07), so the query leaves them out (#33).
   */
  private syncKind(): void {
    const services = checkedValue(this.formEl, "kind") === "services";
    this.formEl.querySelector<HTMLElement>(".ordt-service-types")!.hidden = !services;
    this.field<HTMLSelectElement>("theme").disabled = services;
    this.field<HTMLInputElement>("openData").disabled = services;
    for (const note of this.formEl.querySelectorAll<HTMLElement>(".ordt-services-note")) note.hidden = !services;
    this.updateAdvancedCount();
  }

  /**
   * Build the panel again after GeoLibre switches language (#3): its labels
   * are set once, as DOM. The search shown comes back, run again, with the
   * record that was open; what was typed and not searched is lost. A panel not
   * on screen is built at its next mount.
   */
  relabel(): void {
    if (!this.root) return;
    const container = this.root.parentElement;
    const state = this.projectState();
    this.requestSeq++;
    this.stickyObserver?.disconnect();
    this.stickyObserver = null;
    document.removeEventListener("mousedown", this.onPressOutsideBar, true);
    this.root.remove();
    this.root = undefined;
    this.lastForm = null;
    this.lastId = null;
    this.detailId = null;
    this.records = [];
    this.detailRows = [];
    this.pendingState = state;
    if (container) this.mount(container);
  }

  /** Remove the panel DOM and the footprints (plugin deactivation). */
  destroy(): void {
    this.requestSeq++;
    // Removing the panel resizes its bars: an observer left on would run
    // after `root` is gone (an uncaught error in GeoLibre's Diagnostics, 2026-10-03).
    this.stickyObserver?.disconnect();
    this.stickyObserver = null;
    this.footprintsLayer?.remove();
    this.footprintsLayer = null;
    document.removeEventListener("mousedown", this.onPressOutsideBar, true);
    this.root?.remove();
    this.root = undefined;
  }

  /**
   * The footprints overlay, created on first use: at startup a project can
   * reactivate the plugin before the map exists.
   */
  private footprintsOverlay(): FootprintsLayer | null {
    if (!this.footprintsLayer) {
      const map = this.app.getMap?.();
      if (map) {
        this.footprintsLayer = new FootprintsLayer(
          map,
          (id) => this.openDetail(id),
          (id) => this.markHovered(id),
          this.app,
        );
      }
    }
    return this.footprintsLayer;
  }

  // ---------------------------------------------------------------- form

  /**
   * Put an organisation in the Organisation filter and search again, keeping
   * the other filters. "More filters" opens so the active filter is visible.
   */
  private filterByOrganisation(name: string): void {
    this.field<HTMLInputElement>("organisation").value = joinNames([name]);
    this.setOrgMode("only");
    this.syncClearButtons();
    this.formEl.querySelector<HTMLDetailsElement>(".ordt-more")!.open = true;
    this.formEl.requestSubmit();
  }

  /** Put an owner's IPA code in its filter and search again, keeping the other filters (#54). */
  private filterByIpa(code: string): void {
    this.field<HTMLInputElement>("ipa").value = code;
    this.formEl.querySelector<HTMLDetailsElement>(".ordt-more")!.open = true;
    this.formEl.requestSubmit();
  }

  /** "Show only these" or "Hide these" under Organisation. */
  private setOrgMode(mode: "only" | "hide"): void {
    this.formEl.querySelector<HTMLInputElement>(`input[name="orgMode"][value="${mode}"]`)!.checked = true;
  }

  /** Hide an organisation (Organisation + Hide these) and search again. */
  private excludeOrganisation(name: string): void {
    const input = this.field<HTMLInputElement>("organisation");
    // Already hiding: add to the list. Keeping some: switch to hiding this one.
    const names = checkedValue(this.formEl, "orgMode") === "hide" ? splitNames(input.value) : [];
    if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
    input.value = joinNames(names);
    this.setOrgMode("hide");
    this.syncClearButtons();
    this.formEl.querySelector<HTMLDetailsElement>(".ordt-more")!.open = true;
    this.formEl.requestSubmit();
  }

  /** Search in a help example's box, keeping the rest of the form. */
  private runBoxExample(box: string): void {
    const where = this.formEl.querySelector<HTMLSelectElement>(
      'select[name="where"]',
    )!;
    where.value = "box";
    where.dispatchEvent(new Event("change"));
    this.formEl.querySelector<HTMLInputElement>('input[name="box"]')!.value =
      box;
    this.formEl.requestSubmit();
  }

  /** Fill text, mode and "Search in" from a help example, then search. */
  private runExample(example: SearchExample): void {
    this.field<HTMLInputElement>("text").value = example.text;
    this.formEl.querySelector<HTMLInputElement>(
      `input[name="textMode"][value="${example.mode}"]`,
    )!.checked = true;
    this.formEl.querySelector<HTMLSelectElement>(
      'select[name="field"]',
    )!.value = example.field ?? "";
    this.formEl.requestSubmit();
  }

  private buildForm(): HTMLFormElement {
    const serviceTypes = h(
      "fieldset",
      { className: "ordt-fieldset ordt-service-types", hidden: true },
      h("legend", {}, tr("label.serviceType", "Service type")),
      ...serviceTypeOptions().map((o) =>
        h("label", { className: "ordt-check" }, h("input", { type: "checkbox", name: "serviceType", value: o.value }), o.label),
      ),
    );
    const toggleServiceTypes = () => this.syncKind();

    const boxInput = h("input", {
      className: "ordt-input",
      name: "box",
      placeholder: "12.3, 41.7, 12.7, 42.0",
      hidden: true,
      "aria-label": tr("label.boxAria", "Box as west, south, east, north"),
    });
    const spatialRel = radioGroup("spatialRel", SPATIAL_RELS(), "Intersects", () => undefined);
    spatialRel.classList.add("ordt-spatial-rel", "ordt-small");
    spatialRel.setAttribute("aria-label", tr("label.spatialAria", "Records whose extent"));
    const whereSelect = select(WHERE_OPTIONS(), "view", {
      name: "where",
      "aria-label": tr("label.where", "Where"),
      onchange: () => {
        boxInput.hidden = whereSelect.value !== "box";
        spatialRel.hidden = whereSelect.value === "anywhere";
        if (whereSelect.value === "drawn") void this.prepareDrawing();
      },
    });

    const themes = select([{ value: "", label: tr("theme.any", "Any theme") }, ...themeOptions()], "", {
      name: "theme",
      "aria-label": tr("label.theme", "INSPIRE theme"),
    });

    const exampleButton = (example: SearchExample) =>
      h(
        "button",
        {
          className: "ordt-link ordt-example",
          type: "button",
          onclick: () => this.runExample(example),
        },
        example.text,
      );
    const modeHelp = h(
      "div",
      { className: "ordt-help", id: "ordt-search-help", hidden: true },
      h("p", {}, tr("help.tryExample", "Click an example to try it.")),
      h(
        "ul",
        {},
        ...SEARCH_EXAMPLES().map((example) =>
          h(
            "li",
            {},
            exampleButton(example),
            ` ${TEXT_MODES().find((o) => o.value === example.mode)!.label}: ${example.note}`,
          ),
        ),
      ),
      h(
        "p",
        {},
        tr("help.lucene", 'Lucene sends the text as it is, so characters such as / : ( ) " are query syntax: 42/2004 works in All words but is an error in Lucene.'),
      ),
      h(
        "p",
        {},
        tr("help.recordId", 'A record id alone, as "Copy id" gives it (r_veneto:c11023040561_RovereVer), opens that record whatever the filters.'),
      ),
    );
    const fieldHelp = h(
      "div",
      { className: "ordt-help", id: "ordt-field-help", hidden: true },
      h("p", {}, tr("help.field", "Where the words are looked for. Click an example to try it.")),
      h(
        "ul",
        {},
        ...FIELD_EXAMPLES().map((example) =>
          h(
            "li",
            {},
            h(
              "strong",
              {},
              searchFieldOptions().find((o) => o.value === example.field)!.label,
            ),
            `: ${example.note}. `,
            exampleButton(example),
          ),
        ),
      ),
      h(
        "p",
        {},
        tr("help.fieldLucene", "Lucene ignores this choice: write the field in the query, e.g. title:ortofoto."),
      ),
    );
    const fieldSelect = select(searchFieldOptions(), "", {
      name: "field",
      "aria-label": tr("label.searchIn", "Search in"),
    });
    const whereHelp = h(
      "div",
      { className: "ordt-help", id: "ordt-where-help", hidden: true },
      h(
        "ul",
        {},
        ...WHERE_HELP().map((entry) =>
          h(
            "li",
            {},
            h(
              "strong",
              {},
              WHERE_OPTIONS().find((o) => o.value === entry.value)!.label,
            ),
            `: ${entry.note}`,
            entry.box
              ? h(
                  "span",
                  {},
                  " ",
                  h(
                    "button",
                    {
                      className: "ordt-link ordt-example",
                      type: "button",
                      onclick: () => this.runBoxExample(entry.box!),
                    },
                    entry.box,
                  ),
                )
              : null,
          ),
        ),
      ),
      h(
        "p",
        {},
        tr(
          "whereHelp.touches",
          "A record's extent is a rectangle. With Touches the area a record is found when its extent touches the area, so national and regional records show up too: in the Palermo box, catastale finds 125 records, the cadastral maps of the municipalities (a rectangle also touches the neighbouring provinces) and the national cadastral services.",
        ),
      ),
      h(
        "p",
        {},
        tr(
          "whereHelp.inside",
          "With Inside the area only records whose extent lies entirely within the area are kept: catastale in the Palermo box finds 85, all municipal cadastral maps. Regional records that reach beyond the area are left out too.",
        ),
      ),
    );

    const resourcesHelp = helpBox(
      "ordt-resources-help",
      h("ul", {}, ...RESOURCES_HELP().map(([term, note]) => termItem(term, note))),
      h("p", {}, RESOURCES_NOTE()),
    );
    const availableAsHelp = textHelp("ordt-available-as-help", AVAILABLE_AS_HELP());
    const themeHelp = textHelp("ordt-theme-help", THEME_HELP());
    const keywordsHelp = textHelp("ordt-keywords-help", KEYWORDS_HELP());
    const organisationHelp = textHelp("ordt-organisation-help", ORGANISATION_HELP());
    const openDataHelp = textHelp("ordt-open-data-help", OPEN_DATA_HELP());
    const dateHelp = helpBox(
      "ordt-date-help",
      h("p", {}, tr("dateHelp.intro", "The first three are dates of the resource, not of its metadata:")),
      h("ul", {}, ...DATE_HELP().map(([term, note]) => termItem(term, note))),
      h(
        "p",
        {},
        tr(
          "dateHelp.few",
          "Publishers usually fill in only one of the first three: depending on the type, 44% to 64% of the records lack it, and a date range leaves them out. If you get few results, try another date type. With both dates empty there is no date filter.",
        ),
      ),
    );
    const sortHelp = helpBox(
      "ordt-sort-help",
      h("ul", {}, ...SORT_HELP().map(([term, note]) => termItem(term, note))),
      h("p", {}, SORT_NOTE()),
    );

    this.copyQueryEl = h(
      "button",
      {
        className: "ordt-button ordt-curl",
        type: "button",
        disabled: true,
        title: tr("results.curl", "Copy query as curl"),
        "aria-label": tr("results.curl", "Copy query as curl"),
        onclick: () => this.copyQuery(),
      },
      "curl",
    );

    this.footprintsToggleEl = h(
      "button",
      { className: "ordt-link", type: "button", disabled: true, onclick: () => this.toggleFootprints() },
      tr("footprints.hide", "Hide footprints"),
    );

    this.advancedCountEl = h("span", { className: "ordt-count", hidden: true });
    this.helpEl = h(
      "div",
      { className: "ordt-help-all", id: "ordt-help-all", hidden: true },
      helpSection(tr("help.modes", "Search modes"), modeHelp),
      helpSection(tr("label.searchIn", "Search in"), fieldHelp),
      helpSection(tr("label.type", "Type"), resourcesHelp),
      helpSection(tr("label.where", "Where"), whereHelp),
      helpSection(tr("label.availableAs", "Available as"), availableAsHelp),
      helpSection(tr("label.sortBy", "Sort by"), sortHelp),
      helpSection(
        tr("help.history", "Recent searches"),
        textHelp("ordt-history-help", [
          tr(
            "historyHelp.list",
            "A click in the search box lists your last 20 searches, newest first, with their filters; a record opened by its id is listed with its title. A click runs one again; typing narrows the list; × removes an entry.",
          ),
          tr(
            "historyHelp.area",
            "A search made on the map view is run again on the area it had then. The list stays on this computer; Settings turns it off.",
          ),
        ]),
      ),
    );

    const form = h(
      "form",
      {
        className: "ordt-form",
        id: FORM_ID,
        onsubmit: (event: Event) => {
          event.preventDefault();
          const origin = this.refining ? "refine" : "new";
          this.refining = false;
          this.showHistory(false);
          void this.search(1, undefined, null, origin);
        },
        onchange: () => this.updateAdvancedCount(),
        oninput: () => this.updateAdvancedCount(),
      },
      h("div", { className: "ordt-label" }, tr("label.type", "Type"), radioGroup("kind", KIND_OPTIONS(), "all", toggleServiceTypes, "ordt-segmented")),
      serviceTypes,
      h("div", { className: "ordt-label" }, tr("label.where", "Where"), whereSelect),
      boxInput,
      spatialRel,
      h(
        "div",
        { className: "ordt-label" },
        tr("label.availableAs", "Available as"),
        h(
          "div",
          { className: "ordt-pills", role: "group", "aria-label": tr("label.availableAs", "Available as") },
          ...LINK_KINDS.map((kind) =>
            h("label", { className: "ordt-pill" }, h("input", { type: "checkbox", name: "availableAs", value: kind }), kind),
          ),
        ),
      ),
      h(
        "details",
        { className: "ordt-more" },
        h(
          "summary",
          {},
          h("span", {}, tr("form.advanced", "Advanced filters"), " ", this.advancedCountEl),
          h("span", { className: "ordt-more-hint" }, tr("form.advancedHint", "text, theme, organisation, dates, sort")),
        ),
        h("div", { className: "ordt-label" }, tr("label.match", "Match"), radioGroup("textMode", TEXT_MODES(), "all", () => undefined, "ordt-segmented")),
        h("div", { className: "ordt-label" }, tr("label.searchIn", "Search in"), fieldSelect),
        h(
          "div",
          { className: "ordt-label" },
          h("span", { className: "ordt-label-head" }, tr("label.theme", "INSPIRE theme"), helpToggle(themeHelp, tr("help.onThemes", "Help on INSPIRE themes"))),
          themeHelp,
          themes,
          h("p", { className: "ordt-note ordt-services-note", hidden: true }, SERVICES_NO_THEME()),
        ),
        h(
          "div",
          { className: "ordt-label" },
          h(
            "span",
            { className: "ordt-label-head" },
            tr("label.keywords", "Keywords"),
            " ",
            h("span", { className: "ordt-hint" }, tr("form.keywordsHint", "· exact, case-sensitive, comma-separated")),
            helpToggle(keywordsHelp, tr("help.onKeywords", "Help on keywords")),
          ),
          keywordsHelp,
          h("input", {
            className: "ordt-input",
            name: "keywords",
            placeholder: "opendata, Idrografia",
            "aria-label": tr("label.keywords", "Keywords"),
          }),
        ),
        h(
          "div",
          { className: "ordt-label" },
          h(
            "span",
            { className: "ordt-label-head" },
            tr("label.organisation", "Organisation"),
            " ",
            h("span", { className: "ordt-hint" }, tr("form.commaHint", "· comma-separated")),
            helpToggle(organisationHelp, tr("help.onOrganisation", "Help on organisation")),
          ),
          organisationHelp,
          h(
            "div",
            { className: "ordt-row" },
            h("input", {
              className: "ordt-input ordt-grow",
              name: "organisation",
              placeholder: "Regione Piemonte",
              "aria-label": tr("label.organisation", "Organisation"),
              oninput: () => this.syncClearButtons(),
            }),
            this.clearButton("organisation", tr("clear.organisation", "organisation")),
          ),
          radioGroup("orgMode", ORG_MODES(), "only", () => undefined, "ordt-segmented"),
        ),
        h(
          "div",
          { className: "ordt-label" },
          h("span", { className: "ordt-label-head" }, tr("label.ipa", "IPA code of the owner"), " ", h("span", { className: "ordt-hint" }, tr("form.commaHint", "· comma-separated"))),
          h("input", {
            className: "ordt-input",
            name: "ipa",
            placeholder: "r_piemon",
            "aria-label": tr("label.ipa", "IPA code of the owner"),
          }),
          h(
            "span",
            { className: "ordt-hint" },
            tr("form.ipaHint", "The prefix of the record id, before the colon: it keeps together the spellings of one owner, and finds records with no organisation."),
          ),
        ),
        h(
          "div",
          { className: "ordt-row" },
          h("label", { className: "ordt-check" }, h("input", { type: "checkbox", name: "openData" }), tr("label.openData", "Open data only")),
          helpToggle(openDataHelp, tr("help.onOpenData", "Help on open data")),
        ),
        openDataHelp,
        h("p", { className: "ordt-note ordt-services-note", hidden: true }, SERVICES_NO_LICENCE()),
        h(
          "div",
          { className: "ordt-label" },
          h("span", { className: "ordt-label-head" }, tr("label.date", "Date"), helpToggle(dateHelp, tr("help.onDates", "Help on dates"))),
          dateHelp,
          h(
            "div",
            { className: "ordt-date-row" },
            select(dateFieldOptions(), "apiso_RevisionDate_dt", { name: "dateField", "aria-label": tr("label.dateType", "Date type") }),
            h("input", { className: "ordt-input", type: "date", name: "dateFrom", "aria-label": tr("label.from", "From") }),
            h("input", { className: "ordt-input", type: "date", name: "dateTo", "aria-label": tr("label.to", "To") }),
          ),
          h(
            "div",
            { className: "ordt-row ordt-small ordt-date-presets" },
            ...DATE_PRESETS().map(([label, days]) =>
              h("button", { className: "ordt-link", type: "button", onclick: () => this.setDateFrom(days) }, label),
            ),
          ),
          h("span", { className: "ordt-hint" }, tr("form.dateHint", "Most records carry only one of the three resource dates.")),
        ),
        h("div", { className: "ordt-label" }, tr("label.sortBy", "Sort by"), select(sortOptions(), "", { name: "sort", "aria-label": tr("label.sortBy", "Sort by") })),
        h(
          "div",
          { className: "ordt-row ordt-small" },
          h("button", { className: "ordt-button ordt-primary", type: "submit" }, tr("form.search", "Search")),
          h("button", { className: "ordt-link", type: "button", onclick: () => this.clearFilters() }, tr("form.clearAll", "Clear all")),
        ),
      ),
    );
    return form;
  }

  /** Text box and Search button: outside the form so they can stay on top, tied to it by `form`. */
  private buildSearchBar(): HTMLElement {
    this.historyEl = h("div", { className: "ordt-history", id: "ordt-history", role: "listbox", "aria-label": tr("help.history", "Recent searches"), hidden: true });
    // The panel's own list of recent searches takes the place of the browser's autocomplete.
    const input: HTMLInputElement = h("input", {
      className: "ordt-input ordt-grow",
      name: "text",
      type: "search",
      form: FORM_ID,
      placeholder: tr("form.placeholder", "Search titles, abstracts, keywords…"),
      "aria-label": tr("form.textAria", "Free text"),
      autocomplete: "off",
      role: "combobox",
      "aria-expanded": "false",
      "aria-controls": "ordt-history",
      onfocus: () => this.showHistory(true),
      onclick: () => this.showHistory(true),
      oninput: () => {
        this.historyHi = -1;
        this.historyTyped = true;
        this.showHistory(true);
      },
      onkeydown: (event: KeyboardEvent) => this.historyKey(event),
    });
    // mousedown, not click: the box keeps the focus, and the list does not close before the choice is read.
    this.historyEl.addEventListener("mousedown", (event) => {
      event.preventDefault();
      const target = event.target as HTMLElement;
      const action = target.closest<HTMLElement>("[data-history]")?.dataset.history;
      const item = target.closest<HTMLElement>(".ordt-history-item");
      const entry = item ? this.shownHistory()[Number(item.dataset.index)] : undefined;
      if (action === "remove" && entry) this.removeFromHistory(entry);
      else if (action === "ask") this.historyConfirm = true;
      else if (action === "keep") this.historyConfirm = false;
      else if (action === "clear") this.forgetHistory();
      else if (entry) return this.runEntry(entry);
      this.renderHistory();
    });
    return h(
      "div",
      { className: "ordt-row ordt-search-bar" },
      input,
      h("button", { className: "ordt-button ordt-primary", type: "submit", form: FORM_ID }, tr("form.search", "Search")),
      this.historyEl,
    );
  }

  /**
   * The entries the list shows: all of them, or the ones holding the letters
   * typed. The text the box holds when the list opens is the search on screen,
   * not something typed to find an entry: it does not narrow the list.
   */
  private shownHistory(): HistoryEntry[] {
    if (!this.historyTyped) return this.history;
    const typed = this.field<HTMLInputElement>("text").value;
    return this.history.filter((entry) => matchesEntry(entry, typed));
  }

  /** Open the list under the search box, or close it. With nothing to show it stays closed. */
  private showHistory(show: boolean): void {
    if (!show) {
      this.historyHi = -1;
      this.historyConfirm = false;
      this.historyTyped = false;
    }
    this.historyEl.hidden = !show;
    // Listened on the document, not the panel: a press on the map or elsewhere in GeoLibre closes it too (#42).
    if (show) document.addEventListener("mousedown", this.onPressOutsideBar, true);
    else document.removeEventListener("mousedown", this.onPressOutsideBar, true);
    this.renderHistory();
  }

  /** A press outside the search bar closes the list of recent searches. */
  private readonly onPressOutsideBar = (event: MouseEvent) => {
    // The path, not `contains`: the list redraws itself on a press, and its old rows are detached by now.
    if (!event.composedPath().includes(this.searchBarEl)) this.showHistory(false);
  };

  private renderHistory(): void {
    const input = this.field<HTMLInputElement>("text");
    const shown = this.shownHistory();
    if (!shown.length) this.historyEl.hidden = true;
    input.setAttribute("aria-expanded", String(!this.historyEl.hidden));
    if (this.historyCountEl) {
      const n = this.history.length;
      this.historyCountEl.textContent = trCount("history.count", "{{n}} search", "{{n}} searches", n);
    }
    if (this.historyEl.hidden) return this.historyEl.replaceChildren();
    this.historyHi = Math.min(this.historyHi, shown.length - 1);
    const filtered = shown.length < this.history.length;
    const total = this.history.length;
    this.historyEl.replaceChildren(
      h(
        "div",
        { className: "ordt-history-head ordt-muted" },
        h("span", {}, filtered ? tr("history.filtered", "{{shown}} of {{total}} recent searches", { shown: fmt(shown.length), total: fmt(total) }) : tr("help.history", "Recent searches")),
        h("span", {}, "↑↓ Enter · Esc"),
      ),
      h(
        "div",
        { className: "ordt-history-list" },
        ...shown.map((entry, index) => {
          const record = entry.kind === "record";
          const sub = record ? entry.recordId! : entry.filters.length ? entry.filters.join(" · ") : tr("history.noFilters", "No filters");
          return h(
            "div",
            {
              className: "ordt-history-item",
              role: "option",
              "data-index": String(index),
              "aria-selected": String(index === this.historyHi),
              onmouseenter: () => {
                this.historyHi = index;
                for (const el of this.historyEl.querySelectorAll(".ordt-history-item")) {
                  el.setAttribute("aria-selected", String(el === this.historyEl.querySelectorAll(".ordt-history-item")[index]));
                }
              },
            },
            h(
              "div",
              { className: "ordt-history-main" },
              h(
                "div",
                { className: "ordt-history-row" },
                record || entry.form.text.trim()
                  ? h("span", { className: "ordt-history-text" }, record ? entry.title : entry.form.text.trim())
                  : h("em", { className: "ordt-history-text ordt-muted" }, tr("history.noText", "No text")),
                h("span", { className: "ordt-history-when ordt-muted" }, whenLabel(entry.time)),
              ),
              h(
                "div",
                { className: "ordt-history-row ordt-muted" },
                record && h("span", { className: "ordt-history-kind" }, tr("history.record", "Record")),
                h("span", { className: record ? "ordt-history-sub ordt-history-id" : "ordt-history-sub", title: sub }, sub),
                !record && h("span", { className: "ordt-history-count" }, fmt(entry.total)),
              ),
            ),
            h(
              "button",
              { className: "ordt-history-remove", type: "button", tabIndex: -1, "data-history": "remove", title: tr("history.remove", "Remove from history"), "aria-label": tr("history.remove", "Remove from history") },
              "×",
            ),
          );
        }),
      ),
      this.historyConfirm
        ? h(
            "div",
            { className: "ordt-history-foot" },
            h("span", {}, trCount("history.clearAsk", "Clear {{n}} search?", "Clear all {{n}} searches?", total)),
            h("button", { className: "ordt-link ordt-danger", type: "button", tabIndex: -1, "data-history": "clear" }, tr("history.clear", "Clear")),
            h("button", { className: "ordt-link", type: "button", tabIndex: -1, "data-history": "keep" }, tr("history.keep", "Keep")),
          )
        : h(
            "div",
            { className: "ordt-history-foot" },
            h("button", { className: "ordt-link ordt-danger", type: "button", tabIndex: -1, "data-history": "ask" }, tr("history.clearAll", "Clear history")),
            h("span", { className: "ordt-muted" }, tr("history.local", "On this computer only")),
          ),
    );
    this.historyEl.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }

  /**
   * Keys of the search box with the list: ↓ opens it or goes down, ↑ goes up
   * and back to the box, Enter runs the highlighted entry (with none, the form
   * is submitted as always), Esc closes and keeps the text, Delete removes the
   * highlighted entry. Highlighting does not rewrite the box: an entry carries
   * filters too.
   */
  private historyKey(event: KeyboardEvent): void {
    const open = !this.historyEl.hidden;
    const shown = this.shownHistory();
    if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault();
      this.historyHi = open ? Math.min(shown.length - 1, this.historyHi + 1) : 0;
      this.showHistory(true);
    } else if (event.key === "ArrowUp" && open) {
      event.preventDefault();
      this.historyHi = Math.max(-1, this.historyHi - 1);
      this.renderHistory();
    } else if (event.key === "Enter" && open && this.historyHi >= 0) {
      event.preventDefault();
      this.runEntry(shown[this.historyHi]);
    } else if (event.key === "Escape" && open) {
      // A search input empties itself on Esc: here Esc only closes the list.
      event.preventDefault();
      this.showHistory(false);
    } else if (event.key === "Delete" && open && this.historyHi >= 0) {
      event.preventDefault();
      this.removeFromHistory(shown[this.historyHi]);
      this.renderHistory();
    }
  }

  private removeFromHistory(entry: HistoryEntry): void {
    if (this.history[0] === entry) this.tracksTop = false;
    this.history = withoutEntry(this.history, entry);
    saveHistory(this.history);
  }

  private forgetHistory(): void {
    this.history = [];
    this.tracksTop = false;
    this.historyConfirm = false;
    clearHistory();
  }

  /**
   * Run an entry of the history again, from page 1, with all its filters. Its
   * area is the box saved then: the map goes to it, and its chip reads "Saved
   * area", since the view of now has nothing to do with it.
   */
  private runEntry(entry: HistoryEntry): void {
    this.showHistory(false);
    if (entry.kind === "record") {
      this.field<HTMLInputElement>("text").value = entry.recordId!;
      void this.search(1);
      return;
    }
    this.writeForm(entry.form);
    if (entry.form.bbox) {
      const named = entry.filters.map((f) => f.replace(AREA_INSIDE, "")).find((f) => AREA_NAME.test(f));
      this.savedArea = { box: this.field<HTMLInputElement>("box").value.trim(), label: named ?? tr("chip.saved", "Saved area") };
      this.app.fitBounds?.(entry.form.bbox);
    }
    void this.search(1);
  }

  /**
   * Keep the search just made in the history. A search started from the box, a
   * link or an entry adds one; a change of the search on screen (`refine`: a
   * chip removed; `page`: a page, the order) updates the entry on top. Not
   * kept: a search with no results, one restored from a project (`none`), any
   * with the setting off.
   */
  private remember(origin: SearchOrigin, form: SearchForm, record: RndtRecord | null): void {
    if (origin === "none" || !this.settings.rememberSearches || this.total === 0) {
      this.tracksTop = false;
      return;
    }
    if (origin === "page" && !this.tracksTop) return;
    const saved = this.savedArea && this.isSavedArea() ? this.savedArea.label : null;
    const entry: HistoryEntry = {
      kind: record ? "record" : "search",
      form: { ...form },
      filters: record ? [] : this.activeChips().map((chip) => (saved ? chip.label.replace(tr("chip.saved", "Saved area"), saved) : chip.label)),
      recordId: record ? record.id : null,
      title: record ? record.title : "",
      total: this.total,
      time: new Date().toISOString(),
    };
    this.history = origin === "new" || !this.tracksTop ? withEntry(this.history, entry) : withTopUpdated(this.history, entry);
    this.tracksTop = true;
    saveHistory(this.history);
    this.renderHistory();
  }

  /** Whether the box in the form is the one a saved search brought. */
  private isSavedArea(): boolean {
    return !!this.savedArea && this.field<HTMLInputElement>("box").value.trim() === this.savedArea.box;
  }

  /** Active filters as removable chips, "Edit filters" and "Clear all". Shown only with a filter: see {@link syncSummary}. */
  private buildSummary(): HTMLElement {
    this.chipsEl = h("div", { className: "ordt-chips" });
    this.summaryToggleEl = h(
      "button",
      { className: "ordt-link", type: "button", onclick: () => this.showFilters(this.formEl.hidden === true) },
      tr("summary.edit", "Edit filters"),
    );
    this.clearAllEl = h(
      "button",
      {
        className: "ordt-link",
        type: "button",
        title: tr("summary.clearTitle", "Remove all filters and search again; the text stays"),
        onclick: () => {
          this.clearFilters();
          this.refining = true;
          this.formEl.requestSubmit();
        },
      },
      tr("form.clearAll", "Clear all"),
    );
    this.skippedEl = h("p", { className: "ordt-note ordt-skipped", hidden: true });
    return h(
      "div",
      { className: "ordt-summary ordt-small", hidden: true },
      this.chipsEl,
      h("span", { className: "ordt-summary-links" }, this.summaryToggleEl, this.clearAllEl),
      this.skippedEl,
    );
  }

  /** Pager with the status between its arrows, curl, sort, the ⋯ menu; below, Zoom to results, Hide footprints and, with no filter, Filters. */
  private buildResultsHead(): HTMLElement {
    this.sortEl = select(sortOptions(), "", {
      className: "ordt-input ordt-sort",
      "aria-label": tr("results.sortAria", "Sort results"),
      onchange: () => this.changeSort(),
    });
    this.copyAgentLabelEl = h("span", {}, tr("menu.copyAgent", "Copy for an agent"));
    this.shareLabelEl = h("span", {}, tr("menu.share", "Share"));
    this.copyAgentHintEl = h("span", { className: "ordt-menu-hint ordt-muted" });
    const menu = h(
      "div",
      { className: "ordt-menu", role: "menu", hidden: true },
      h(
        "button",
        { className: "ordt-menu-item ordt-share", type: "button", "data-keep-open": "", onclick: () => void this.share(this.shareLabelEl) },
        this.shareLabelEl,
      ),
      h(
        "button",
        { className: "ordt-menu-item ordt-copy-agent", type: "button", "data-keep-open": "", onclick: () => this.copyForAgent() },
        this.copyAgentLabelEl,
        this.copyAgentHintEl,
      ),
      h("button", { className: "ordt-menu-item ordt-danger", type: "button", onclick: () => this.clearResults() }, tr("menu.clearResults", "Clear results")),
    );
    this.resultActionsEl = h(
      "div",
      { className: "ordt-head-tools", hidden: true },
      this.copyQueryEl,
      this.sortEl,
      menuWrap(menu, tr("menu.more", "More actions")),
    );
    this.zoomLinkEl =
      this.app.fitBounds && h("button", { className: "ordt-link", type: "button", onclick: () => this.zoomToResults() }, tr("results.zoom", "Zoom to results"));
    // The handle of the folded form when no chip row is there to hold it.
    this.filtersLinkEl = h(
      "button",
      { className: "ordt-link ordt-filters-link", type: "button", hidden: true, onclick: () => this.showFilters(this.formEl.hidden === true) },
      tr("results.filters", "Filters"),
    );
    this.zoomRowEl = h("div", { className: "ordt-row ordt-small", hidden: true }, this.zoomLinkEl, this.footprintsToggleEl, this.filtersLinkEl);
    return h(
      "div",
      { className: "ordt-results-head" },
      h("div", { className: "ordt-head-row" }, this.pagerTopEl, this.resultActionsEl),
      this.zoomRowEl,
    );
  }

  private buildFooter(): HTMLElement {
    this.helpToggleEl = h(
      "button",
      {
        className: "ordt-link",
        type: "button",
        "aria-expanded": "false",
        "aria-controls": this.helpEl.id,
        onclick: () => this.showHelp(this.helpEl.hidden === true),
      },
      tr("footer.help", "Search help"),
    );
    this.settingsToggleEl = h(
      "button",
      {
        className: "ordt-link",
        type: "button",
        "aria-expanded": "false",
        "aria-controls": this.settingsEl.id,
        onclick: () => this.showSettings(this.settingsEl.hidden === true),
      },
      `⚙ ${tr("settings.title", "Settings")}`,
    );
    return h(
      "div",
      { className: "ordt-footer ordt-small" },
      h(
        "a",
        { className: "ordt-link", href: "https://geodati.gov.it/geoportale/", target: "_blank", rel: "noopener" },
        tr("footer.catalogue", "Italian geospatial catalogue"),
      ),
      h(
        "span",
        { className: "ordt-footer-links" },
        this.settingsToggleEl,
        this.helpToggleEl,
        // The panel header belongs to GeoLibre and takes plain text only.
        repoLink(),
      ),
    );
  }

  private buildSettings(): HTMLElement {
    const logBox = h("input", {
      type: "checkbox",
      name: "logErrors",
      checked: this.settings.logErrors,
      onchange: () => {
        this.settings = { ...this.settings, logErrors: logBox.checked };
        saveSettings(this.settings);
      },
    });
    this.logCountEl = h("span", { className: "ordt-muted" });
    const historyBox: HTMLInputElement = h("input", {
      type: "checkbox",
      name: "rememberSearches",
      checked: this.settings.rememberSearches,
      onchange: () => {
        this.settings = { ...this.settings, rememberSearches: historyBox.checked };
        saveSettings(this.settings);
        // Who turns it off wants nothing left.
        if (!historyBox.checked) this.forgetHistory();
        this.renderHistory();
      },
    });
    this.historyCountEl = h("span", { className: "ordt-muted ordt-history-size" });
    return h(
      "section",
      { className: "ordt-settings", id: "ordt-settings", hidden: true },
      h("h3", {}, tr("settings.title", "Settings")),
      h("label", { className: "ordt-check" }, historyBox, tr("settings.remember", "Remember my last 20 searches")),
      h(
        "p",
        { className: "ordt-note" },
        tr(
          "settings.rememberNote",
          "Text, filters and area of each search, and the record opened by id. They are listed under the search box. Turning this off also clears the list.",
        ),
      ),
      h(
        "div",
        { className: "ordt-row ordt-small" },
        this.historyCountEl,
        h(
          "button",
          {
            className: "ordt-link ordt-clear-history",
            type: "button",
            onclick: () => {
              this.forgetHistory();
              this.renderHistory();
            },
          },
          tr("history.clearAll", "Clear history"),
        ),
      ),
      h("label", { className: "ordt-check" }, logBox, tr("settings.log", "Log service URLs that fail (unreachable or errors)")),
      h(
        "p",
        { className: "ordt-note" },
        tr(
          "settings.logNote",
          "Each failure adds a line: time (UTC), record, organisation, service type, URL, error. Up to 1,000 lines, the oldest leave first. Settings, history and log stay on this computer.",
        ),
      ),
      h(
        "div",
        { className: "ordt-row ordt-small" },
        this.logCountEl,
        h("button", { className: "ordt-link", type: "button", onclick: () => this.exportErrorLog() }, tr("settings.export", "Export JSON Lines")),
        h(
          "button",
          {
            className: "ordt-link",
            type: "button",
            onclick: () => {
              clearErrorLog();
              this.updateLogCount();
            },
          },
          tr("settings.clearLog", "Clear log"),
        ),
      ),
    );
  }

  private showSettings(show: boolean): void {
    this.settingsEl.hidden = !show;
    this.settingsToggleEl.setAttribute("aria-expanded", String(show));
    if (!show) return;
    // The footer stays in the detail view, the settings box does not: back to the list.
    this.closeDetail(false);
    this.updateLogCount();
    this.settingsEl.scrollIntoView?.({ block: "start" });
  }

  private updateLogCount(): void {
    const count = readErrorLog().length;
    this.logCountEl.textContent = trCount("settings.logCount", "{{n}} entry", "{{n}} entries", count);
  }

  /** Save the log through the host's "Save as" dialog, or as a download on the web. */
  private exportErrorLog(): void {
    const content = errorLogJsonl(readErrorLog());
    const filename = "openrndt-errors.jsonl";
    if (this.app.exportTextFile) {
      this.app.exportTextFile(filename, content, { description: "JSON Lines", extensions: ["jsonl"], mimeType: "application/jsonl" });
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: "application/jsonl" }));
    h("a", { href: url, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  /** Add a failing service to the log, when the user turned it on. */
  private logError(record: RndtRecord, service: RndtService, error: string): void {
    if (!this.settings.logErrors) return;
    appendErrorLog({
      time: new Date().toISOString(),
      recordId: record.id,
      recordTitle: record.title,
      organisation: record.organisation,
      serviceKind: service.kind,
      url: service.url,
      error,
    });
    if (!this.settingsEl.hidden) this.updateLogCount();
  }

  /** Show "Search help" above the results, with the filters it explains; or hide it. */
  private showHelp(show: boolean): void {
    this.helpEl.hidden = !show;
    this.helpToggleEl.setAttribute("aria-expanded", String(show));
    if (!show) return;
    // As for Settings: the help sits with the filters, outside the detail view.
    this.closeDetail(false);
    this.showFilters(true);
    this.helpEl.scrollIntoView?.({ block: "start" });
  }

  /** Sort from the results header: the same search again, from the first page. */
  private changeSort(): void {
    this.field<HTMLSelectElement>("sort").value = this.sortEl.value;
    this.updateAdvancedCount();
    if (this.lastForm) void this.search(1, { ...this.lastForm, sort: this.sortEl.value }, null, "page");
  }

  /** Empty every filter, the area too (Anywhere); the text and the sort order stay. Nothing is searched. */
  private clearFilters(): void {
    const text = this.field<HTMLInputElement>("text").value;
    const sort = this.field<HTMLSelectElement>("sort").value;
    this.formEl.reset();
    this.field<HTMLInputElement>("text").value = text;
    this.field<HTMLSelectElement>("sort").value = sort;
    this.field<HTMLSelectElement>("where").value = "anywhere";
    this.afterReset();
  }

  /** Unfold or fold the filters; the chip line stays as their handle. */
  private showFilters(show: boolean): void {
    this.formEl.hidden = !show;
    this.summaryToggleEl.textContent = show ? tr("summary.hide", "Hide filters") : tr("summary.edit", "Edit filters");
    this.filtersLinkEl.textContent = show ? tr("summary.hide", "Hide filters") : tr("results.filters", "Filters");
    // Filters set in the advanced part must be visible when editing.
    if (show && this.advancedCount() > 0) this.formEl.querySelector<HTMLDetailsElement>(".ordt-more")!.open = true;
  }

  private updateStickyHeights(): void {
    if (!this.root) return;
    this.root.style.setProperty("--ordt-bar-h", `${this.searchBarEl.offsetHeight}px`);
    this.root.style.setProperty("--ordt-head-h", `${this.resultsHeadEl.offsetHeight}px`);
    this.root.style.setProperty("--ordt-foot-h", `${this.footerEl.offsetHeight}px`);
  }

  /**
   * The results header sticks just below the search bar, and a record scrolled
   * into view must clear both: their heights go into CSS variables.
   */
  private trackStickyHeights(): void {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => this.updateStickyHeights());
    observer.observe(this.searchBarEl);
    observer.observe(this.resultsHeadEl);
    observer.observe(this.footerEl);
    this.stickyObserver = observer;
  }

  /** Filters set in "Advanced filters", sort order included. */
  private advancedCount(): number {
    const mode = checkedValue(this.formEl, "textMode");
    const services = checkedValue(this.formEl, "kind") === "services";
    return [
      mode && mode !== "all",
      this.field("field").value,
      !services && this.field("theme").value,
      this.field("keywords").value.trim(),
      this.field("organisation").value.trim(),
      this.field("ipa").value.trim(),
      !services && this.field<HTMLInputElement>("openData").checked,
      this.field("dateFrom").value || this.field("dateTo").value,
      this.field("sort").value,
    ].filter(Boolean).length;
  }

  private updateAdvancedCount(): void {
    const count = this.advancedCount();
    this.advancedCountEl.hidden = count === 0;
    this.advancedCountEl.textContent = String(count);
  }

  /**
   * One chip per active filter, each with the way to remove it. Read from the
   * form, so a chip always matches what the next search sends. The text has
   * no chip (it is in the search bar), nor has the sort order (in the header).
   */
  private activeChips(): { label: string; clear: () => void }[] {
    const selected = (name: string) => this.field<HTMLSelectElement>(name).selectedOptions[0]?.text ?? "";
    const setRadio = (name: string, value: string) =>
      (this.formEl.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!.checked = true);
    const chips: { label: string; clear: () => void }[] = [];

    const mode = checkedValue(this.formEl, "textMode");
    if (mode && mode !== "all") {
      chips.push({ label: TEXT_MODES().find((o) => o.value === mode)!.label, clear: () => setRadio("textMode", "all") });
    }
    if (this.field("field").value) {
      chips.push({ label: tr("chip.in", "In {{field}}", { field: selected("field") }), clear: () => (this.field("field").value = "") });
    }
    const kind = checkedValue(this.formEl, "kind");
    if (kind && kind !== "all") {
      chips.push({
        label: KIND_OPTIONS().find((o) => o.value === kind)!.label,
        clear: () => {
          setRadio("kind", "all");
          for (const box of this.formEl.querySelectorAll<HTMLInputElement>('input[name="serviceType"]')) box.checked = false;
          this.syncKind();
        },
      });
    }
    for (const box of this.formEl.querySelectorAll<HTMLInputElement>('input[name="serviceType"]:checked, input[name="availableAs"]:checked')) {
      chips.push({ label: box.closest("label")!.textContent!.trim(), clear: () => (box.checked = false) });
    }
    const where = this.field<HTMLSelectElement>("where");
    if (where.value !== "anywhere") {
      const area =
        where.value === "box"
          ? this.isSavedArea()
            ? tr("chip.saved", "Saved area")
            : tr("chip.box", "Box {{box}}", { box: this.field("box").value.trim() })
          : where.value === "view"
            ? tr("chip.view", "Map view")
            : tr("chip.drawn", "Drawn shapes");
      chips.push({
        label: checkedValue(this.formEl, "spatialRel") === "Within" ? tr("chip.inside", "Inside: {{area}}", { area }) : area,
        clear: () => {
          where.value = "anywhere";
          where.dispatchEvent(new Event("change"));
        },
      });
    }
    // With Services the query leaves theme and open data out: no chip for them (#33).
    if (this.field("theme").value && kind !== "services") {
      chips.push({ label: selected("theme"), clear: () => (this.field("theme").value = "") });
    }
    const keywords = this.field("keywords").value.trim();
    if (keywords) {
      chips.push({ label: tr("chip.keywords", "Keywords: {{keywords}}", { keywords }), clear: () => (this.field("keywords").value = "") });
    }
    const organisation = this.field<HTMLInputElement>("organisation");
    const names = splitNames(organisation.value);
    const hiding = checkedValue(this.formEl, "orgMode") === "hide";
    for (const name of names) {
      chips.push({
        label: hiding ? tr("chip.hiding", "Hiding: {{name}}", { name }) : tr("chip.only", "Only: {{name}}", { name }),
        clear: () => {
          organisation.value = joinNames(names.filter((n) => n !== name));
          this.syncClearButtons();
        },
      });
    }
    const ipa = this.field("ipa").value.trim();
    if (ipa) {
      chips.push({ label: `IPA: ${ipa}`, clear: () => (this.field("ipa").value = "") });
    }
    if (this.field<HTMLInputElement>("openData").checked && kind !== "services") {
      chips.push({ label: tr("label.openData", "Open data only"), clear: () => (this.field<HTMLInputElement>("openData").checked = false) });
    }
    const from = this.field("dateFrom").value;
    const to = this.field("dateTo").value;
    if (from || to) {
      chips.push({
        label: tr("chip.dates", "{{field}} {{from}} to {{to}}", { field: selected("dateField"), from: from || "…", to: to || "…" }),
        clear: () => {
          this.field("dateFrom").value = "";
          this.field("dateTo").value = "";
        },
      });
    }
    return chips;
  }

  /** Rebuild the chip line from the form; × removes one filter and searches again. */
  private renderChips(): void {
    const chips = this.activeChips();
    this.chipsEl.replaceChildren(
      ...chips.map((chip) =>
        h(
          "span",
          { className: "ordt-chip" },
          chip.label,
          h(
            "button",
            {
              className: "ordt-chip-remove",
              type: "button",
              "aria-label": tr("chip.removeAria", "Remove {{filter}}", { filter: chip.label }),
              title: tr("chip.removeTitle", "Remove this filter and search again"),
              onclick: () => {
                chip.clear();
                this.refining = true;
                this.formEl.requestSubmit();
              },
            },
            "×",
          ),
        ),
      ),
    );
    this.updateAdvancedCount();
    this.clearAllEl.hidden = chips.length === 0;
    this.renderSkipped();
  }

  /**
   * Theme or Open data only set with Services: the search left them out, as
   * the catalogue gives services neither. Datasets have both and list their
   * WMS and WFS, so the way to "services of this theme" is a dataset search
   * with Available as: offered with one button (#33).
   */
  private renderSkipped(): void {
    const services = checkedValue(this.formEl, "kind") === "services";
    const names = [
      this.field("theme").value ? tr("skipped.theme", "Theme") : "",
      this.field<HTMLInputElement>("openData").checked ? tr("label.openData", "Open data only") : "",
    ].filter(Boolean);
    this.skippedEl.hidden = !services || names.length === 0;
    if (this.skippedEl.hidden) return this.skippedEl.replaceChildren();
    const formats = this.datasetFormats();
    this.skippedEl.replaceChildren(
      trCount(
        "skipped.note",
        "{{names}} not applied: the catalogue gives services no theme and no licence. Datasets have them, with their WMS and WFS.",
        "{{names}} not applied: the catalogue gives services no theme and no licence. Datasets have them, with their WMS and WFS.",
        names.length,
        { names: names.join(tr("skipped.and", " and ")) },
      ),
      " ",
      h(
        "button",
        { className: "ordt-link", type: "button", onclick: () => this.searchDatasets(formats) },
        tr("skipped.search", "Search datasets with a {{formats}}", { formats: formats.join(tr("skipped.or", " or ")) }),
      ),
    );
  }

  /** The dataset formats that stand for the ticked service types: Download is WFS, View or none is WMS. */
  private datasetFormats(): string[] {
    const types = [...this.formEl.querySelectorAll<HTMLInputElement>('input[name="serviceType"]:checked')].map((box) => box.value);
    const formats: string[] = [];
    if (types.includes("view") || !types.includes("download")) formats.push("WMS");
    if (types.includes("download")) formats.push("WFS");
    return formats;
  }

  /** From a services search to datasets with the same filters and the given formats ticked under Available as. */
  private searchDatasets(formats: string[]): void {
    this.formEl.querySelector<HTMLInputElement>('input[name="kind"][value="data"]')!.checked = true;
    for (const box of this.formEl.querySelectorAll<HTMLInputElement>('input[name="serviceType"]')) box.checked = false;
    for (const box of this.formEl.querySelectorAll<HTMLInputElement>('input[name="availableAs"]')) {
      if (formats.includes(box.value)) box.checked = true;
    }
    this.syncKind();
    this.refining = true;
    this.formEl.requestSubmit();
  }

  /** After a search: the chip row with a filter, the Filters link in the results header with none. */
  private syncSummary(): void {
    const filtered = this.chipsEl.childElementCount > 0;
    this.summaryEl.hidden = !filtered;
    this.filtersLinkEl.hidden = filtered;
  }

  /** Turn on GeoEditor when "Drawn shapes" is picked and nothing is drawn yet. */
  private async prepareDrawing(): Promise<void> {
    if (drawnBbox(this.app)) {
      this.setStatus(tr("status.drawnReady", "Search will use the shapes drawn with GeoEditor."));
      return;
    }
    const activated = (await this.app.activatePlugin?.(GEO_EDITOR_PLUGIN_ID).catch(() => false)) ?? false;
    this.setStatus(
      activated
        ? tr("status.drawOn", "GeoEditor is on: draw a rectangle or polygon on the map, then press Search.")
        : tr("status.drawOff", "Turn on GeoEditor (Plugins > GeoEditor), draw a shape, then press Search."),
    );
  }

  /** A preset: From goes back the given days from today, To is left open. */
  private setDateFrom(days: number): void {
    const date = new Date();
    date.setDate(date.getDate() - days);
    this.field<HTMLInputElement>("dateFrom").value = localIsoDate(date);
    this.field<HTMLInputElement>("dateTo").value = "";
    this.updateAdvancedCount();
  }

  private afterReset(): void {
    this.syncKind();
    // Box and Touches/Inside follow the default area (the map view).
    const where = this.field<HTMLSelectElement>("where").value;
    this.formEl.querySelector<HTMLElement>('input[name="box"]')!.hidden = where !== "box";
    this.formEl.querySelector<HTMLElement>(".ordt-spatial-rel")!.hidden = where === "anywhere";
    this.syncClearButtons();
    this.updateAdvancedCount();
  }

  /** The × that empties a text field; hidden while the field is empty. */
  private clearButton(field: string, label: string): HTMLButtonElement {
    return h(
      "button",
      {
        className: "ordt-clear",
        type: "button",
        hidden: true,
        "data-field": field,
        "aria-label": tr("clear.aria", "Clear {{field}}", { field: label }),
        title: tr("clear.title", "Clear {{field}} and search again", { field: label }),
        onclick: () => this.clearField(field),
      },
      "×",
    );
  }

  /** Show each × only when its field has a value. */
  private syncClearButtons(): void {
    for (const button of this.formEl.querySelectorAll<HTMLElement>(".ordt-clear[data-field]")) {
      button.hidden = !this.field<HTMLInputElement>(button.dataset.field!).value.trim();
    }
  }

  /** Empty a filter field and, after a search, search again without it. */
  private clearField(name: string): void {
    const input = this.field<HTMLInputElement>(name);
    input.value = "";
    this.syncClearButtons();
    input.focus();
    if (!this.lastForm) return;
    this.refining = true;
    this.formEl.requestSubmit();
  }

  private field<T extends HTMLInputElement | HTMLSelectElement>(name: string): T {
    // The text box sits outside the <form> (in the search bar), tied to it by `form`.
    return this.root!.querySelector<T>(`[name="${name}"]`)!;
  }

  /** Read the form. Throws with a user-facing message on invalid input. */
  private readForm(): SearchForm {
    const form = emptyForm();
    form.text = this.field<HTMLInputElement>("text").value;
    form.textMode = (checkedValue(this.formEl, "textMode") || "all") as TextMode;
    form.field = this.field<HTMLSelectElement>("field").value;
    form.kind = (checkedValue(this.formEl, "kind") || "all") as ResourceKind;
    form.availableAs = Array.from(
      this.formEl.querySelectorAll<HTMLInputElement>('input[name="availableAs"]:checked'),
      (el) => el.value as LinkKind,
    );
    form.serviceTypes = Array.from(
      this.formEl.querySelectorAll<HTMLInputElement>('input[name="serviceType"]:checked'),
      (el) => el.value,
    );
    const theme = this.field<HTMLSelectElement>("theme").value;
    form.inspireThemes = theme ? [theme] : [];
    form.keywords = this.field<HTMLInputElement>("keywords").value;
    form.ipa = this.field<HTMLInputElement>("ipa").value;
    form.organisation = this.field<HTMLInputElement>("organisation").value;
    form.invertOrganisation = checkedValue(this.formEl, "orgMode") === "hide";
    form.openDataOnly = this.field<HTMLInputElement>("openData").checked;
    form.dateField = this.field<HTMLSelectElement>("dateField").value;
    form.dateFrom = this.field<HTMLInputElement>("dateFrom").value;
    form.dateTo = this.field<HTMLInputElement>("dateTo").value;
    form.sort = this.field<HTMLSelectElement>("sort").value;
    form.bbox = this.readWhere(this.field<HTMLSelectElement>("where").value as Where);
    form.spatialRel = (checkedValue(this.formEl, "spatialRel") || "Intersects") as SpatialRel;
    return form;
  }

  private readWhere(where: Where): Bbox | null {
    if (where === "anywhere") return null;
    if (where === "view") {
      const view = this.app.getViewBounds?.();
      if (!view) throw new Error(tr("where.noView", "The map view is not available."));
      return clampBbox(view);
    }
    if (where === "drawn") {
      const box = drawnBbox(this.app);
      if (!box) throw new Error(tr("where.noDrawn", "Draw a shape first with the GeoEditor plugin (Plugins > GeoEditor), or pick another area."));
      return clampBbox(box);
    }
    const parts = this.field<HTMLInputElement>("box").value.split(/[\s,;]+/).filter(Boolean).map(Number);
    const box = parts as Bbox;
    const error = parts.length === 4 ? bboxError(box) : tr("where.fourNumbers", "The box needs four numbers: west, south, east, north.");
    if (error) throw new Error(error);
    return box;
  }

  // ---------------------------------------------------------------- search

  private setStatus(message: string, kind: "info" | "error" | "busy" = "info"): void {
    this.statusEl.textContent = message;
    this.statusEl.dataset.kind = kind;
  }

  private async search(start: number, form?: SearchForm, openId: string | null = null, origin: SearchOrigin = "new"): Promise<SearchOutcome> {
    // A record id typed or pasted in the search box (as "Copy id" gives it)
    // opens that record, whatever the filters: "Where" starts from the map view.
    const id = form ? null : recordIdIn(this.field<HTMLInputElement>("text").value);
    let current: SearchForm;
    let url: string | null = null;
    try {
      current = withEffectiveSort(form ?? this.readForm());
      url = buildSearchUrl(RNDT_BASE_URL, current, start, PAGE_SIZE);
    } catch (error) {
      if (!id) {
        this.setStatus(errorMessage(error), "error");
        return { error: errorMessage(error) };
      }
      current = emptyForm();
    }
    const seq = ++this.requestSeq;
    this.setStatus(tr("status.searching", "Searching the RNDT catalogue…"), "busy");
    try {
      // A page of 20 results weighs about 1 MB (each carries its whole ISO XML,
      // which the catalogue cannot leave out): past the 8 s native budget of
      // the small-document path on a slow day (2026-09-27), so take the long one.
      const fetchPage = async (pageUrl: string) =>
        parseSearchResponse(await fetchJson(this.app, pageUrl, { download: true }), RNDT_BASE_URL);
      let page: Awaited<ReturnType<typeof fetchPage>> | null = null;
      let byId = false;
      if (id) {
        const record = await this.recordById(id);
        if (record) {
          [page, current, start, byId] = [{ total: 1, start: 1, records: [record] }, idForm(id), 1, true];
        }
      }
      if (!page) {
        // Not an id after all: the form's own error, if it had one.
        if (!url) throw new Error(tr("status.noIdNoForm", "No record with id {{id}}, and the form cannot be searched.", { id: id! }));
        page = await fetchPage(url);
      }
      if (seq !== this.requestSeq) return null; // a newer search is running
      this.lastForm = current;
      this.lastId = byId ? id : null;
      if (byId) {
        // The filters on the form were not applied: no chips for them.
        this.chipsEl.replaceChildren();
        this.syncSummary();
        this.showFilters(false);
        this.showHelp(false);
      } else if (!form) {
        // A search from the form: fold the filters so the results get the room.
        this.renderChips();
        this.syncSummary();
        this.showFilters(false);
        this.showHelp(false);
      }
      this.sortEl.value = current.sort;
      this.closeDetail(false);
      this.records = page.records;
      this.total = page.total;
      this.start = start;
      this.copyQueryEl.disabled = false;
      this.footprintsOverlay()?.setData(footprints(page.records));
      this.renderResults();
      this.updateFootprintControls();
      this.remember(origin, current, byId ? page.records[0] : null);
      if (byId) this.openDetail(page.records[0].id);
      // A record saved as open that the catalogue no longer gives in this page: the list stays.
      else if (openId) this.openDetail(openId);
      this.onStateChange?.();
      return { form: current, total: page.total, start, records: page.records };
    } catch (error) {
      if (seq !== this.requestSeq) return null;
      const failed = tr("status.failed", "Search failed: {{error}}", { error: errorMessage(error) });
      this.setStatus(failed, "error");
      return { error: failed };
    }
  }

  /**
   * Open a record for GeoLibre's AI Assistant (#58), as a click on its title:
   * one of the page shown, else found by its id as when the id is typed in the
   * search box. Waits for its services to load, up to `timeoutMs`. Gives back
   * the detail view to read.
   */
  async openRecord(recordId: string, timeoutMs = TOOL_WAIT_MS, signal?: AbortSignal): Promise<{ detail: HTMLElement; record: RndtRecord } | { error: string }> {
    if (!(await this.mounted(signal))) return { error: signal?.aborted ? STOPPED : NOT_OPEN };
    if (this.detailId !== recordId) {
      if (this.records.some((r) => r.id === recordId)) this.openDetail(recordId);
      else {
        this.writeForm({ ...emptyForm(), text: recordId });
        const outcome = await within(this.search(1), timeoutMs, signal);
        if (outcome === SLOW) return { error: signal?.aborted ? STOPPED : SLOW_CATALOGUE };
        if (outcome && "error" in outcome) return outcome;
        if (this.detailId !== recordId) return { error: `No record ${recordId} in the catalogue.` };
      }
    }
    await waitUntil(() => !detailLoading(this.detailEl), timeoutMs, signal);
    if (signal?.aborted) return { error: STOPPED };
    const record = this.records.find((r) => r.id === recordId);
    if (this.detailId !== recordId || !record) return { error: "The record was closed while it loaded." };
    return { detail: this.detailEl, record };
  }

  /**
   * Add layers for GeoLibre's AI Assistant (#58), as by hand: in the open
   * record, tick the given rows of one service (the others unticked) and press
   * its Add to map or Add features. Gives back the panel's message, or the
   * question it asks the user (above 10,000 features), or that it still runs.
   */
  async addFromRecord(input: AssistantAdd, timeoutMs = 2 * TOOL_WAIT_MS, signal?: AbortSignal): Promise<PressOutcome | { error: string }> {
    const opened = await this.openRecord(input.recordId, timeoutMs, signal);
    if ("error" in opened) return opened;
    const items = opened.detail.querySelectorAll<HTMLElement>("li.ordt-service");
    const item = items[input.service - 1];
    if (!item) return { error: `service: the record shows ${items.length} ${items.length === 1 ? "service" : "services"}.` };
    const area = item.querySelector<HTMLElement>(".ordt-service-area")!;
    const inputs = Array.from(area.querySelectorAll<HTMLInputElement>("label.ordt-layer input"));
    for (const name of input.layers) {
      const box = inputs.find((i) => i.value === name);
      if (!box) return { error: `No layer named ${name} in service ${input.service}: use the names open_record gives.` };
      if (box.disabled) return { error: `${name} cannot be ticked: ${box.closest("label")?.title || "the panel disables it"}.` };
    }
    const action = input.as === "features" ? "features" : "map";
    const button = area.querySelector<HTMLButtonElement>(`button.ordt-button[data-action="${action}"]`);
    if (!button) return { error: `Service ${input.service} has no ${input.as === "features" ? "Add features" : "Add to map"} button.` };
    for (const box of inputs) {
      const wanted = input.layers.includes(box.value);
      if (box.checked !== wanted && (wanted || box.type === "checkbox")) {
        box.checked = wanted;
        box.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    if (button.disabled) return { error: button.title || `${button.textContent} is disabled in the panel.` };
    return this.pressAndRead(area, () => button.click(), timeoutMs, signal);
  }

  /**
   * Answer the question the panel asks the user (above 10,000 features) for
   * GeoLibre's AI Assistant (#58), when the user answers in the chat: press
   * the choice's button, as a click on it. Gives back what follows.
   */
  async choose(choice: string, timeoutMs = 2 * TOOL_WAIT_MS, signal?: AbortSignal): Promise<PressOutcome | { error: string }> {
    const question = this.detailEl?.querySelector<HTMLElement>(".ordt-choices");
    if (!question) return { error: "No question is waiting in the panel." };
    const buttons = Array.from(question.querySelectorAll<HTMLButtonElement>("button"));
    const wanted = choice.trim().toLowerCase();
    const button = buttons.find((b) => (b.textContent ?? "").trim().toLowerCase() === wanted);
    if (!button) return { error: `choice: one of ${buttons.map((b) => `"${b.textContent}"`).join(", ")}.` };
    return this.pressAndRead(question.closest<HTMLElement>(".ordt-service-area")!, () => button.click(), timeoutMs, signal);
  }

  /**
   * Press a control of a service box and read what the panel says next: its
   * message, the question it asks the user, or that it still runs past the wait.
   */
  private async pressAndRead(area: HTMLElement, press: () => void, timeoutMs: number, signal?: AbortSignal): Promise<PressOutcome | { error: string }> {
    const notes = () => Array.from(area.querySelectorAll<HTMLElement>("p.ordt-note:not([hidden])"));
    const before = new Map(notes().map((p) => [p, p.textContent]));
    const earlierQuestion = area.querySelector(".ordt-choices");
    press();
    const answer = () =>
      notes().find((p) => p.dataset.kind !== "busy" && !p.querySelector(".ordt-choices") && (before.get(p) !== p.textContent || !before.has(p)));
    const asking = () => {
      const question = area.querySelector<HTMLElement>(".ordt-choices");
      return question && question !== earlierQuestion ? question : null;
    };
    await waitUntil(() => !!answer() || !!asking(), timeoutMs, signal);
    if (signal?.aborted && !answer() && !asking()) return { error: STOPPED };
    const words = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const question = asking();
    if (question) {
      // The question is the user's to answer: bring it in sight, as a click on Add features leaves it.
      question.scrollIntoView?.({ block: "nearest" });
      // askChoice writes the question as text before its buttons.
      const message = Array.from(question.parentElement!.childNodes, (n) => (n.nodeType === Node.TEXT_NODE ? n.textContent : "")).join("").trim();
      return { status: "waiting", message, choices: Array.from(question.querySelectorAll("button"), words) };
    }
    const done = answer();
    if (!done) return { status: "running", message: notes().map(words).join(" ") };
    return { status: done.dataset.kind === "error" ? "error" : "done", message: words(done) };
  }

  /**
   * A search from GeoLibre's AI Assistant (#58): written in the form and run
   * as one typed by hand (chips, list, footprints, history), the panel brought
   * to the front. Gives back the page it shows.
   */
  async runSearch(search: AssistantSearch, timeoutMs = TOOL_WAIT_MS, signal?: AbortSignal): Promise<SearchOutcome> {
    if (!(await this.mounted(signal))) return { error: signal?.aborted ? STOPPED : NOT_OPEN };
    this.writeForm(search.form);
    if (search.area === "view") {
      const where = this.field<HTMLSelectElement>("where");
      where.value = "view";
      where.dispatchEvent(new Event("change"));
    }
    // Past the wait, or at the user's Stop, the search goes on in the panel and the tool returns.
    const outcome = await within(this.search(search.start, undefined, null, search.start > 1 ? "page" : "new"), timeoutMs, signal);
    return outcome === SLOW ? { error: signal?.aborted ? STOPPED : SLOW_CATALOGUE } : outcome;
  }

  /**
   * Bring the panel to the front and wait, briefly, for GeoLibre to render it:
   * a tool called right after the assistant turned the plugin on
   * (opengeos/GeoLibre#3160) may come before the first render.
   */
  private async mounted(signal?: AbortSignal): Promise<boolean> {
    this.app.openRightPanel?.(PANEL_ID);
    if (!this.root) await waitUntil(() => !!this.root, MOUNT_WAIT_MS, signal);
    return !!this.root;
  }

  clearResults(): void {
    this.requestSeq++;
    if (this.linkNoteEl) this.linkNoteEl.hidden = true;
    this.records = [];
    this.total = 0;
    this.lastForm = null;
    this.onStateChange?.();
    this.tracksTop = false;
    this.footprintsLayer?.clear();
    if (this.copyQueryEl) this.copyQueryEl.disabled = true;
    if (this.footprintsToggleEl) this.updateFootprintControls();
    if (!this.root) return;
    this.closeDetail(false);
    this.listEl.replaceChildren();
    this.pagerEl.replaceChildren();
    this.pagerTopEl.replaceChildren(this.statusEl);
    this.resultActionsEl.hidden = true;
    this.zoomRowEl.hidden = true;
    this.summaryEl.hidden = true;
    this.emptyEl.hidden = true;
    this.showFilters(true);
    this.setStatus(tr("status.cleared", "Results cleared."));
  }

  /** Hide all footprints, or show them all again (also those hidden one by one). */
  toggleFootprints(): void {
    const layer = this.footprintsLayer;
    if (!layer) return;
    layer.setVisible(!layer.isVisible());
    this.updateFootprintControls();
  }

  private toggleFootprint(recordId: string): void {
    const layer = this.footprintsLayer;
    if (!layer) return;
    layer.setHidden(recordId, !layer.isHidden(recordId));
    this.updateFootprintControls();
  }

  /** Sync the global and per-record footprint links with the layer state. */
  private updateFootprintControls(): void {
    const layer = this.footprintsLayer;
    const allVisible = layer?.isVisible() ?? true;
    this.footprintsToggleEl.disabled = !layer || !this.records.some((r) => r.bbox);
    this.footprintsToggleEl.textContent = allVisible ? tr("footprints.hide", "Hide footprints") : tr("footprints.show", "Show footprints");
    // In the list (⋯ of each card) and in the detail view.
    for (const button of Array.from(this.root?.querySelectorAll<HTMLButtonElement>(".ordt-footprint-toggle") ?? [])) {
      const id = button.dataset.id!;
      button.textContent = layer?.isHidden(id) ? tr("footprint.show", "Show footprint") : tr("footprint.hide", "Hide footprint");
      button.disabled = !allVisible;
      button.title = allVisible ? "" : tr("footprint.allHidden", "All footprints are hidden: use Show footprints first");
    }
  }

  /** Copy a curl command that repeats the search page on screen. */
  private copyQuery(): void {
    if (!this.lastForm) return;
    const command = buildCurlCommand(RNDT_BASE_URL, this.lastForm, this.start, PAGE_SIZE);
    const button = this.copyQueryEl;
    void navigator.clipboard?.writeText(command).then(
      () => {
        button.textContent = `✓ ${tr("results.curlCopied", "copied")}`;
        setTimeout(() => (button.textContent = "curl"), 1500);
      },
      () => this.setStatus(tr("status.noClipboard", "Could not copy to the clipboard."), "error"),
    );
  }

  /**
   * The record with exactly this id, or null. `fileid:"r_liguri:D.5"` also
   * finds `r_liguri:D.5.DS` and `…D.5.VS` (2026-10-02). A page of records
   * weighs about 1 MB, so the long native download path.
   */
  private async recordById(id: string): Promise<RndtRecord | null> {
    const url = buildSearchUrl(RNDT_BASE_URL, idForm(id), 1, PAGE_SIZE);
    const found = parseSearchResponse(await fetchJson(this.app, url, { download: true }), RNDT_BASE_URL);
    const exact = found.records.filter((r) => r.id === id);
    return exact.length === 1 ? exact[0] : null;
  }

  /**
   * Add the layers a link asks for (#44), in the link's order, bottom to top,
   * so they stack as they did. Each record and each service is read once; a
   * layer comes from the first service of its kind in the record that lists
   * it. One that cannot be added is named in the note, the others still are.
   * `fit` gets the box of the layers on the map, when they have one.
   */
  private async addLinkLayers(layers: LinkLayer[], fit?: (bbox: Bbox) => void): Promise<void> {
    if (!layers.length) return;
    const note = (text: string, kind: "info" | "error" | "busy") => {
      this.linkNoteEl.hidden = false;
      this.linkNoteEl.dataset.kind = kind;
      this.linkNoteEl.textContent = text;
    };
    note(trCount("link.adding", "Adding the layer of the link…", "Adding {{n}} layers of the link…", layers.length), "busy");
    const once = <T,>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
      if (!cache.has(key)) cache.set(key, read());
      return cache.get(key)!;
    };
    const records = new Map<string, Promise<RndtRecord | null>>();
    const wmsServices = new Map<string, Promise<PreparedWms>>();
    const arcgisServices = new Map<string, Promise<PreparedArcgis>>();
    const wmtsServices = new Map<string, Promise<PreparedWmts>>();
    /** How to add one layer, found before any is added so the order holds; it returns the layer's box. */
    const resolve = async (link: LinkLayer): Promise<() => Bbox | undefined> => {
      const record = await once(records, link.recordId, () => this.recordById(link.recordId));
      if (!record) throw new Error(tr("link.noRecord", "no record {{id}} in the catalogue", { id: link.recordId }));
      const kind = link.kind === "wms" ? "WMS" : link.kind === "wmts" ? "WMTS" : ARCGIS_KIND;
      const kindName = link.kind === "wms" ? "WMS" : link.kind === "wmts" ? "WMTS" : "ArcGIS";
      /** Why a service of the kind could not be read: said when none lists the layer (#68). */
      let unread: unknown = null;
      for (const service of servicesWithDerivedWms(record.services).filter((s) => s.kind === kind)) {
        try {
          if (link.kind === "wms") {
            if (!this.app.addWmsLayer) break;
            const wms = await once(wmsServices, service.url, () => this.prepareWms(record, service));
            const layer = wms.byName.get(link.name);
            if (!layer) continue;
            if (!wms.crsOf(layer)) throw new NotInWebMercator(tr("link.not3857", "not offered in EPSG:3857: {{why}}", { why: wms.whyNot(layer) }));
            return () => {
              const options = this.wmsOptions(record, wms, link.name);
              if (!this.wmsOnMap(wms.caps.getMapUrl, link.name)) {
                const id = this.app.addWmsLayer!(shownTitle(layer) || link.name, options);
                this.addedWms.set(`${wms.caps.getMapUrl}|${link.name}`, id);
              }
              return options.bounds;
            };
          }
          if (link.kind === "wmts") {
            if (!this.app.addWmtsLayer) break;
            const wmts = await once(wmtsServices, service.url, () => this.prepareWmts(service));
            const plan = wmts.plans.get(link.name);
            if (!plan) continue;
            if (!plan.ok) throw new NotInWebMercator(tr("link.notWebMercator", "GeoLibre cannot display it (not offered in a Web Mercator tile grid)"));
            return () => {
              const options = this.wmtsOptions(record, wmts, link.name);
              if (!this.wmsOnMap(service.url, link.name, plan.template)) {
                const id = this.app.addWmtsLayer!(wmts.byName.get(link.name)!.title || link.name, plan.template, options);
                this.addedWms.set(`${service.url}|${link.name}`, id);
              }
              return options.bounds;
            };
          }
          if (!this.app.addTileLayer) break;
          const arcgis = await once(arcgisServices, service.url, () => this.prepareArcgis(record, service));
          const layer = arcgis.layers.find((l) => l.name === link.name);
          if (!layer || !arcgis.info.drawsImage) continue;
          return () => {
            if (!this.wmsOnMap(arcgis.arcgis.serviceUrl, link.name, arcgis.tileUrl(link.name))) {
              const id = this.app.addTileLayer!(shownTitle(layer) || link.name, arcgis.tileUrl(link.name), {
                attribution: arcgis.info.copyright || undefined,
                metadata: { ...provenance(record), ...layerSource("arcgis", link.name) },
              });
              this.addedWms.set(`${arcgis.arcgis.serviceUrl}|${link.name}`, id);
            }
            // The service's extent is not read: the record's box stands for it.
            return record.bbox && !bboxError(record.bbox) ? record.bbox : undefined;
          };
        } catch (error) {
          if (error instanceof NotInWebMercator) throw error;
          // This service did not answer: the next one of the record may list the layer.
          unread ??= error;
        }
      }
      if (unread) throw new Error(tr("link.unreadable", "the {{kind}} service of {{title}} cannot be read: {{error}}", { kind: kindName, title: record.title, error: errorMessage(unread) }));
      throw new Error(tr("link.notFound", "not found in a {{kind}} service of {{title}}", { kind: kindName, title: record.title }));
    };
    const found = await Promise.allSettled(layers.map(resolve));
    const failed: string[] = [];
    const boxes: Bbox[] = [];
    found.forEach((result, i) => {
      try {
        if (result.status === "rejected") throw result.reason;
        const box = result.value();
        if (box) boxes.push(box);
      } catch (error) {
        failed.push(`${layers[i].name}: ${errorMessage(error)}`);
      }
    });
    if (fit && boxes.length) {
      fit([
        Math.min(...boxes.map((b) => b[0])),
        Math.min(...boxes.map((b) => b[1])),
        Math.max(...boxes.map((b) => b[2])),
        Math.max(...boxes.map((b) => b[3])),
      ]);
    }
    const added = layers.length - failed.length;
    note(
      [
        trCount("link.added", "Added {{added}} of {{n}} layer of the link.", "Added {{added}} of {{n}} layers of the link.", layers.length, { added: fmt(added) }),
        ...failed.map((f) => tr("link.failed", "Could not add {{layer}}.", { layer: f })),
      ].join(" "),
      failed.length ? "error" : "info",
    );
  }

  /**
   * The layers turned on that a link can rebuild (#44), bottom to top: added
   * from a record (WMS, or ArcGIS images), on an https server that lets the
   * browser read it, as the web version needs. The names of the others turned
   * on: data kept in the project (GeoJSON), layers not from the catalogue, or
   * servers the web version cannot draw.
   */
  private async layersForLink(timeoutMs: number): Promise<{ layers: LinkLayer[]; left: string[] }> {
    type Snapshot = { id?: unknown; name?: unknown; visible?: unknown; metadata?: Record<string, unknown>; source?: Record<string, unknown> };
    let snapshot: Snapshot[] = [];
    try {
      snapshot = (this.app.getProjectSnapshot?.().layers ?? []) as Snapshot[];
    } catch {
      // No snapshot: no layers in the link.
    }
    const byId = new Map(snapshot.filter((l) => typeof l?.id === "string").map((l) => [l.id as string, l]));
    // Top to bottom in GeoLibre; a link lists them bottom to top.
    const order = (this.app.getLayers?.() ?? [...byId.keys()]).slice().reverse();
    const view = this.app.getViewBounds?.() ?? null;
    const checked = await Promise.all(
      order.map(async (id): Promise<LinkLayer | string | null> => {
        const layer = byId.get(id);
        // A basemap of GeoLibre's basemap control is no layer to share (GeoLibre 3.3.0 tells it by this tag).
        if (!layer || layer.visible === false || layer.metadata?.sourceKind === "maplibre-basemap-control") return null;
        const name = typeof layer.name === "string" ? layer.name : id;
        const { recordId, serviceType, layerName } = layer.metadata ?? {};
        const kind = serviceType === "WMS" ? "wms" : serviceType === "WMTS" ? "wmts" : serviceType === "ArcGIS" ? "arcgis" : null;
        if (!kind || typeof recordId !== "string" || typeof layerName !== "string") return name;
        const source = layer.source ?? {};
        const probe = kind === "wms" ? wmsProbeUrl(source, layerName, view) : kind === "wmts" ? wmtsLayerProbeUrl(source, view) : arcgisProbeUrl(source, view);
        if (!probe || !/^https:/i.test(probe) || !(await browserReaches(probe, timeoutMs))) return name;
        return { recordId, kind, name: layerName };
      }),
    );
    return {
      layers: checked.filter((c): c is LinkLayer => typeof c === "object" && c !== null),
      left: checked.filter((c): c is string => typeof c === "string"),
    };
  }

  /**
   * Share the search on screen, or the record open, the map view and the
   * layers turned on, as a GeoLibre web link (#31, #44): through the system share sheet where the browser offers one, else
   * copied to the clipboard. A share sheet closed without sharing is not an error.
   * `record`: the record of the detail view's own menu.
   */
  private async share(label: HTMLElement, record?: RndtRecord): Promise<void> {
    const state = this.projectState();
    if (!state && !record) return;
    const map = this.app.getMap?.();
    const center = map?.getCenter().wrap();
    const view = map && center ? { lon: center.lng, lat: center.lat, zoom: map.getZoom() } : null;
    // The share sheet and the clipboard need the click to be recent (about
    // 5 s in Firefox): the layer checks get a shorter budget.
    label.textContent = tr("share.checking", "Checking the layers…");
    const { layers, left } = await this.layersForLink(SHARE_PROBE_TIMEOUT_MS);
    label.textContent = tr("menu.share", "Share");
    const url = shareUrl(state?.form ?? emptyForm(), record?.id ?? state?.recordId ?? null, view, layers);
    if (layers.length || left.length) {
      this.linkNoteEl.hidden = false;
      this.linkNoteEl.dataset.kind = "info";
      this.linkNoteEl.textContent = [
        tr("share.inLink", "Layers in the link: {{n}}.", { n: fmt(layers.length) }),
        left.length > 0 &&
          tr(
            "share.leftOut",
            "Left out: {{layers}}. A link brings back only catalogue layers drawn from a service (WMS, WMTS, ArcGIS images) on an https server the web version can read.",
            { layers: left.join("; ") },
          ),
      ]
        .filter(Boolean)
        .join(" ");
    }
    const title = record ? `RNDT: ${record.title}` : state?.form.text ? `RNDT: ${state.form.text}` : tr("share.title", "RNDT search");
    const show = (text: string) => {
      label.textContent = text;
      setTimeout(() => (label.textContent = tr("menu.share", "Share")), 3000);
    };
    if (typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ title, url }))) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        // Refused (no user gesture, a policy): fall back to the clipboard.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      show(tr("share.copied", "Link copied"));
    } catch {
      this.setStatus(
        layers.length || left.length
          ? tr("share.slow", "Could not copy the link to the clipboard: the layer checks took too long. Try Share again.")
          : tr("share.noClipboard", "Could not copy the link to the clipboard."),
        "error",
      );
    }
  }

  /** Copy the search on screen, its page of records and the commands to go on, as Markdown for an AI agent. */
  private copyForAgent(): void {
    if (!this.lastForm) return;
    const text = agentText({ form: this.lastForm, records: this.records, total: this.total, start: this.start, num: PAGE_SIZE });
    const label = this.copyAgentLabelEl;
    void navigator.clipboard?.writeText(text).then(
      () => {
        label.textContent = tr("agent.copied", "Copied: paste it into your agent");
        setTimeout(() => (label.textContent = tr("menu.copyAgent", "Copy for an agent")), 3000);
      },
      () => this.setStatus(tr("status.noClipboard", "Could not copy to the clipboard."), "error"),
    );
  }

  private zoomToResults(): void {
    const boxes = this.records.map((r) => r.bbox).filter((b): b is Bbox => !!b);
    if (!boxes.length || !this.app.fitBounds) return;
    this.app.fitBounds([
      Math.min(...boxes.map((b) => b[0])),
      Math.min(...boxes.map((b) => b[1])),
      Math.max(...boxes.map((b) => b[2])),
      Math.max(...boxes.map((b) => b[3])),
    ]);
  }

  private renderResults(): void {
    const end = this.start + this.records.length - 1;
    this.setStatus(
      this.total === 0
        ? tr("results.none", "No records found.")
        : tr("results.range", "{{start}}-{{end}} of {{total}}", { start: fmt(this.start), end: fmt(end), total: fmt(this.total) }),
    );
    this.listEl.replaceChildren(...this.records.map((r) => this.renderRecord(r)));
    const shown = this.records.length;
    this.copyAgentHintEl.textContent = trCount("agent.hint", "This search, its result and the commands to go on", "This search, its {{n}} results and the commands to go on", shown);
    // With no record curl, sort and the menu have nothing to act on.
    this.resultActionsEl.hidden = this.total === 0;
    const mapped = this.records.some((r) => r.bbox);
    if (this.zoomLinkEl) this.zoomLinkEl.hidden = !mapped;
    this.footprintsToggleEl.hidden = !mapped;
    // Nothing to put in the row: no footprint to zoom to, and the chip row holds the filters.
    this.zoomRowEl.hidden = !mapped && this.filtersLinkEl.hidden;
    this.renderRemedies();

    if (this.total > PAGE_SIZE) {
      const [previous, next] = this.pagerButtons(end, true);
      this.pagerTopEl.replaceChildren(previous, this.statusEl, next);
      this.pagerEl.replaceChildren(...this.pagerButtons(end, false));
    } else {
      this.pagerTopEl.replaceChildren(this.statusEl);
      this.pagerEl.replaceChildren();
    }
  }

  /**
   * With no record found, the changes to the search just made that can find
   * some: each link makes the change and searches again. Nothing when none
   * applies, or when the search was for a record id.
   */
  private renderRemedies(): void {
    const remedies: HTMLElement[] = [];
    const form = this.lastForm;
    if (this.total === 0 && form && this.lastId === null) {
      const where = this.field<HTMLSelectElement>("where");
      if (where.value === "view") {
        remedies.push(
          h(
            "button",
            {
              className: "ordt-link",
              type: "button",
              onclick: () => {
                where.value = "anywhere";
                where.dispatchEvent(new Event("change"));
                this.formEl.requestSubmit();
              },
            },
            tr("remedy.anywhere", "Search Anywhere instead of the map view"),
          ),
        );
      }
      const words = form.text.trim().split(/\s+/).filter(Boolean);
      if (form.textMode === "all" && words.length > 1) {
        remedies.push(
          h(
            "button",
            {
              className: "ordt-link",
              type: "button",
              onclick: () => {
                this.formEl.querySelector<HTMLInputElement>('input[name="textMode"][value="any"]')!.checked = true;
                this.formEl.requestSubmit();
              },
            },
            tr("remedy.anyWord", "Match any word ({{words}})", { words: words.join(tr("skipped.or", " or ")) }),
          ),
        );
      }
    }
    this.emptyEl.replaceChildren(...(remedies.length ? [h("span", { className: "ordt-muted" }, tr("remedy.try", "Try:")), ...remedies] : []));
    this.emptyEl.hidden = remedies.length === 0;
  }

  /** Previous/Next for the current page: compact arrows in the header, words below the list. */
  private pagerButtons(end: number, compact: boolean): HTMLButtonElement[] {
    const go = (start: number) =>
      void this.search(start, this.lastForm ?? undefined, null, "page").then(() =>
        // The new page starts from its first record, wherever the click came from.
        this.listEl.firstElementChild?.scrollIntoView?.({ block: "start" }),
      );
    return [
      h("button", {
        className: "ordt-button",
        type: "button",
        "aria-label": tr("pager.previousAria", "Previous page"),
        disabled: this.start <= 1,
        onclick: () => go(Math.max(1, this.start - PAGE_SIZE)),
      }, compact ? "‹" : `‹ ${tr("pager.previous", "Previous")}`),
      h("button", {
        className: "ordt-button",
        type: "button",
        "aria-label": tr("pager.nextAria", "Next page"),
        disabled: end >= this.total,
        onclick: () => go(this.start + PAGE_SIZE),
      }, compact ? "›" : `${tr("pager.next", "Next")} ›`),
    ];
  }

  /**
   * Show one record in its own view, in place of filters and list (from its
   * title in the list or its footprint on the map). The search bar and the
   * footer stay.
   */
  private openDetail(id: string): void {
    const record = this.records.find((r) => r.id === id);
    if (!record || !this.root) return;
    this.detailId = id;
    this.onStateChange?.();
    this.footprintsLayer?.select(id);
    this.detailRows = [];
    for (const li of this.listEl.querySelectorAll(".ordt-last-viewed")) li.classList.remove("ordt-last-viewed");
    this.detailEl.replaceChildren(...this.renderDetail(record).filter((c): c is Node | string => !!c));
    this.detailEl.hidden = false;
    // The way back stays in sight while the record scrolls.
    this.detailBarEl.replaceChildren(
      h(
        "button",
        { className: "ordt-link ordt-back", type: "button", onclick: () => this.closeDetail(true) },
        `← ${trCount("detail.back", "{{n}} result", "{{n}} results", this.total)}`,
      ),
      h(
        "span",
        { className: "ordt-detail-position ordt-muted" },
        tr("detail.position", "{{i}} of {{n}}", { i: fmt(this.records.indexOf(record) + 1), n: fmt(this.records.length) }),
      ),
    );
    this.detailBarEl.hidden = false;
    this.root.classList.add("ordt-in-detail");
    this.fitAbstract();
    this.searchBarEl.scrollIntoView?.({ block: "start" });
  }

  /**
   * Back to the list. With `back` (the "← N results" link) the card of the
   * record just seen is highlighted and brought to the top of the list, and its
   * footprint stays selected, so list and map show where you were.
   */
  private closeDetail(back: boolean): void {
    if (this.detailId === null) return;
    const id = this.detailId;
    this.detailId = null;
    this.onStateChange?.();
    this.detailRows = [];
    this.detailEl.hidden = true;
    this.detailEl.replaceChildren();
    this.detailBarEl.hidden = true;
    this.detailBarEl.replaceChildren();
    this.root?.classList.remove("ordt-in-detail");
    const card = back ? (Array.from(this.listEl.children) as HTMLElement[]).find((li) => li.dataset.id === id) : undefined;
    if (!card) {
      this.footprintsLayer?.select(null);
      return;
    }
    card.classList.add("ordt-last-viewed");
    // The results header was hidden with the detail view, so its recorded
    // height is 0 until the resize observer runs: measure it now, or the card
    // lands under the header.
    this.updateStickyHeights();
    card.scrollIntoView?.({ block: "start" });
  }

  /** Mark the result whose footprint is hovered on the map. */
  private markHovered(id: string | null): void {
    for (const li of Array.from(this.listEl.children) as HTMLElement[]) {
      li.classList.toggle("ordt-hovered", li.dataset.id === id);
    }
  }

  private renderRecord(record: RndtRecord): HTMLElement {
    const kinds = Array.from(new Set(record.services.map((s) => s.kind)));
    const li = h(
      "li",
      { className: "ordt-result", "data-id": record.id },
      h(
        "button",
        {
          className: "ordt-result-title",
          type: "button",
          title: tr("result.titleHint", "Show details and zoom to the extent"),
          onclick: () => {
            this.openDetail(record.id);
            if (record.bbox) this.app.fitBounds?.(record.bbox);
          },
        },
        record.title,
      ),
      this.recordMenu(record),
      h(
        "div",
        { className: "ordt-meta" },
        record.type && h("span", { className: "ordt-muted" }, recordType(record.type)),
        ...kinds.map((k) => h("span", { className: "ordt-badge ordt-badge-service" }, k)),
      ),
      h(
        "div",
        { className: "ordt-meta ordt-meta-org" },
        h("span", { className: "ordt-org-name", title: record.organisation }, record.organisation),
        record.modified && h("span", { className: "ordt-muted ordt-date" }, tr("result.metadata", "Metadata {{date}}", { date: record.modified })),
      ),
    );
    if (record.bbox) {
      li.addEventListener("mouseenter", () => this.footprintsLayer?.highlight(record.id));
      li.addEventListener("mouseleave", () => this.footprintsLayer?.highlight(null));
    }
    return li;
  }

  /** The ⋯ of a result: keep or hide its organisation, zoom, hide its footprint. */
  private recordMenu(record: RndtRecord): HTMLElement {
    const items: Child[] = [];
    if (record.organisation) {
      items.push(
        h(
          "button",
          { className: "ordt-menu-item ordt-hide-org", type: "button", onclick: () => this.excludeOrganisation(record.organisation) },
          tr("result.hideOrg", "Hide results from"),
          " ",
          h("strong", {}, record.organisation),
        ),
        h(
          "button",
          { className: "ordt-menu-item ordt-org", type: "button", onclick: () => this.filterByOrganisation(record.organisation) },
          tr("result.onlyOrg", "Show only this organisation"),
        ),
      );
    }
    // The owner's IPA code, the prefix of the id (#54): it also covers other
    // spellings of the organisation, and records that name none.
    const ipa = /^([^:]+):/.exec(record.id)?.[1];
    if (ipa) {
      items.push(
        h(
          "button",
          { className: "ordt-menu-item ordt-ipa", type: "button", onclick: () => this.filterByIpa(ipa) },
          tr("result.onlyIpa", "Show only records of this owner"),
          " (IPA ",
          h("strong", {}, ipa),
          ")",
        ),
      );
    }
    if (record.bbox && this.app.fitBounds) {
      items.push(
        h("button", { className: "ordt-menu-item", type: "button", onclick: () => this.app.fitBounds!(record.bbox!) }, tr("result.zoom", "Zoom to extent")),
      );
    }
    if (record.bbox && this.footprintsLayer) {
      items.push(
        h(
          "button",
          {
            className: "ordt-menu-item ordt-footprint-toggle",
            type: "button",
            "data-id": record.id,
            disabled: !this.footprintsLayer.isVisible(),
            onclick: () => this.toggleFootprint(record.id),
          },
          this.footprintsLayer.isHidden(record.id) ? tr("footprint.show", "Show footprint") : tr("footprint.hide", "Hide footprint"),
        ),
      );
    }
    return menuWrap(h("div", { className: "ordt-menu", role: "menu", hidden: true }, ...items), tr("result.actions", "Record actions"));
  }

  private renderDetail(record: RndtRecord): Child[] {
    const kinds = Array.from(new Set(record.services.map((s) => s.kind)));
    const more: Child[] = [
      h("a", { className: "ordt-menu-item", href: record.xmlUrl, target: "_blank", rel: "noopener" }, "ISO XML"),
      h(
        "button",
        {
          className: "ordt-menu-item",
          type: "button",
          title: record.id,
          onclick: () => void navigator.clipboard?.writeText(record.id).catch(() => undefined),
        },
        tr("detail.copyId", "Copy id"),
      ),
    ];
    const shareLabel = h("span", {}, tr("menu.share", "Share"));
    more.unshift(
      h(
        "button",
        { className: "ordt-menu-item ordt-share", type: "button", "data-keep-open": "", onclick: () => void this.share(shareLabel, record) },
        shareLabel,
      ),
    );
    if (record.bbox && this.footprintsLayer) {
      more.push(
        h(
          "button",
          {
            className: "ordt-menu-item ordt-footprint-toggle",
            type: "button",
            "data-id": record.id,
            disabled: !this.footprintsLayer.isVisible(),
            onclick: () => this.toggleFootprint(record.id),
          },
          this.footprintsLayer.isHidden(record.id) ? tr("footprint.show", "Show footprint") : tr("footprint.hide", "Hide footprint"),
        ),
      );
    }
    return [
      h("h2", { className: "ordt-detail-title" }, record.title),
      h(
        "div",
        { className: "ordt-meta" },
        record.type && h("span", { className: "ordt-muted" }, recordType(record.type)),
        ...kinds.map((k) => h("span", { className: "ordt-badge ordt-badge-service" }, k)),
      ),
      record.modified && h("div", { className: "ordt-small ordt-muted" }, tr("detail.updated", "Metadata updated {{date}}", { date: record.modified })),
      ...this.renderContact(record),
      record.abstract && this.renderAbstract(record.abstract),
      record.services.length
        ? h("ul", { className: "ordt-services" }, ...servicesWithDerivedWms(record.services).map((g) => this.renderService(record, g)))
        : !record.otherLinks.length && h("p", { className: "ordt-muted" }, tr("detail.noServices", "No services or downloads declared in this record.")),
      record.otherLinks.length > 0 &&
        h(
          "div",
          { className: "ordt-other-links" },
          h("p", { className: "ordt-muted" }, tr("detail.otherLinks", "Other links (web pages, folders: the plugin cannot add them to the map)")),
          h(
            "ul",
            {},
            ...record.otherLinks.map((url) => {
              const parsed = new URL(url);
              return h(
                "li",
                {},
                h("a", { className: "ordt-link", href: url, target: "_blank", rel: "noopener" }, `${parsed.host}${parsed.pathname}`),
                " ",
                this.copyButton(url),
              );
            }),
          ),
        ),
      h(
        "div",
        { className: "ordt-row ordt-small ordt-detail-actions" },
        record.bbox &&
          this.app.fitBounds &&
          h("button", { className: "ordt-link", type: "button", onclick: () => this.app.fitBounds!(record.bbox!) }, tr("result.zoom", "Zoom to extent")),
        h("a", { className: "ordt-link", href: record.htmlUrl, target: "_blank", rel: "noopener" }, tr("detail.metadata", "Metadata")),
        menuWrap(h("div", { className: "ordt-menu", role: "menu", hidden: true }, ...more), tr("detail.moreActions", "More record actions")),
      ),
    ];
  }

  /**
   * The organisation's row with its Contact link, and the box the link opens
   * right under it: what the record says (about, organisation, contact) and an
   * email ready to copy, for any request to who publishes the data. The link is
   * there with no address too: the email then asks RNDT whom to write to.
   */
  private renderContact(record: RndtRecord): HTMLElement[] {
    const email = contactEmail(record);
    const toContact = record.contactEmails.length > 0;
    const preview = h("pre", { className: "ordt-contact-text", hidden: true }, emailText(email));
    const show = h("button", { className: "ordt-link ordt-contact-show", type: "button" }, tr("contact.showText", "Show text"));
    show.addEventListener("click", () => {
      preview.hidden = !preview.hidden;
      show.textContent = preview.hidden ? tr("contact.showText", "Show text") : tr("contact.hideText", "Hide text");
    });
    const box = h(
      "div",
      { className: "ordt-contact ordt-small", hidden: true },
      h(
        "dl",
        { className: "ordt-contact-rows" },
        h("dt", {}, tr("contact.about", "About")),
        h("dd", {}, h("span", {}, record.title), h("code", {}, record.id)),
        h("dt", {}, tr("label.organisation", "Organisation")),
        h("dd", { className: record.organisation ? "" : "ordt-muted" }, record.organisation || tr("contact.noOrg", "Not named in the record")),
        h("dt", {}, tr("contact.contact", "Contact")),
        toContact
          ? h(
              "dd",
              {},
              ...record.contactEmails.map((address) => h("span", { className: "ordt-contact-address" }, address)),
              h("span", { className: "ordt-muted" }, tr("contact.named", "point of contact named in the record")),
            )
          : h("dd", { className: "ordt-muted" }, tr("contact.noEmail", "This record gives no email address.")),
      ),
      h(
        "p",
        { className: "ordt-muted" },
        toContact
          ? tr("contact.toOrg", "A question on the data, its licence, an update, another format: the email names this record, you write the request.")
          : tr("contact.toRndt", "RNDT runs the catalogue and can tell you whom to write to. The email asks them for the organisation's contact for this record."),
      ),
      h(
        "div",
        { className: "ordt-row ordt-contact-actions" },
        copyEmailControl(
          toContact ? tr("contact.copy", "Copy email") : tr("contact.copyRndt", "Copy email to RNDT"),
          email,
          toContact ? email.to.join(", ") : "RNDT",
          "ordt-copy-email",
          tr("contact.copyTitle", "Copy recipients, subject and text of an email about this record"),
        ),
        show,
      ),
      preview,
    );
    const link = h("button", { className: "ordt-link ordt-contact-link", type: "button", "aria-expanded": "false" }, tr("contact.contact", "Contact"));
    link.addEventListener("click", () => {
      box.hidden = !box.hidden;
      link.textContent = box.hidden ? tr("contact.contact", "Contact") : tr("contact.close", "Close");
      link.setAttribute("aria-expanded", String(!box.hidden));
    });
    return [h("div", { className: "ordt-org-row ordt-small" }, h("span", {}, record.organisation), link), box];
  }

  /** The abstract cut at a few lines, with More / Less: a long one pushed the first service below the fold. */
  private renderAbstract(abstract: string): HTMLElement {
    const text = h("p", { className: "ordt-abstract ordt-clamped" }, abstract);
    const toggle = h("button", { className: "ordt-link ordt-abstract-toggle", type: "button" }, tr("abstract.more", "More"));
    toggle.addEventListener("click", () => {
      toggle.textContent = text.classList.toggle("ordt-clamped") ? tr("abstract.more", "More") : tr("abstract.less", "Less");
    });
    return h("div", { className: "ordt-abstract-wrap" }, text, toggle);
  }

  /** No More link under an abstract that fits. Without layout (a hidden panel) the link stays. */
  private fitAbstract(): void {
    const text = this.detailEl.querySelector<HTMLElement>(".ordt-abstract");
    const toggle = this.detailEl.querySelector<HTMLElement>(".ordt-abstract-toggle");
    if (text && toggle && text.clientHeight > 0) toggle.hidden = text.scrollHeight <= text.clientHeight;
  }

  private copyButton(value: string, label = tr("detail.copyUrl", "Copy URL")): HTMLButtonElement {
    const button = h("button", { className: "ordt-link", type: "button", title: value }, label);
    button.addEventListener("click", () => {
      void navigator.clipboard?.writeText(value).then(
        () => {
          button.textContent = tr("detail.copied", "Copied");
          setTimeout(() => (button.textContent = label), 1500);
        },
        () => undefined,
      );
    });
    return button;
  }

  // ---------------------------------------------------------------- services

  /**
   * One service of the record. A WMS or WFS reads its capabilities as soon as
   * the detail view opens and lists its layers; a GeoJSON download gets an
   * "Add to map" button; every service gets Open and Copy URL.
   */
  private renderService(record: RndtRecord, service: ServiceGroup): HTMLElement {
    const area = h("div", { className: "ordt-service-area" });
    const countEl = h("strong", { className: "ordt-layer-count" });
    const actions: Child[] = [];
    if (service.kind === "download" && isGeoJsonUrl(service.url) && this.app.addGeoJsonLayer) {
      const add = h("button", { className: "ordt-button", type: "button", "data-action": "map" }, tr("service.addToMap", "Add to map"));
      // Disabled while it runs, so a slow server is not hit twice.
      add.addEventListener("click", () => {
        add.disabled = true;
        void this.addGeoJson(record, service, area).finally(() => (add.disabled = false));
      });
      actions.push(add);
    }
    actions.push(h("a", { className: "ordt-link", href: service.url, target: "_blank", rel: "noopener" }, tr("service.open", "Open")));
    actions.push(this.copyButton(service.url));
    if (service.kind === "WMS" && this.app.addWmsLayer) void this.openWms(record, service, area, countEl);
    else if (service.kind === "WMTS" && this.app.addWmtsLayer) void this.openWmts(record, service, area, countEl);
    else if (service.kind === "WFS" && this.app.addGeoJsonLayer) void this.openWfs(record, service, area, countEl);
    else if (service.kind === ARCGIS_KIND && (this.app.addTileLayer || this.app.addGeoJsonLayer)) void this.openArcgis(record, service, area, countEl);
    return h(
      "li",
      { className: "ordt-service" },
      h(
        "div",
        { className: "ordt-row ordt-service-head" },
        h("span", { className: "ordt-badge ordt-badge-service" }, service.kind),
        countEl,
        h("span", { className: "ordt-host", title: service.url }, host(service.url)),
        h("span", { className: "ordt-row ordt-small ordt-service-actions" }, ...actions),
      ),
      service.derivedFrom &&
        h(
          "p",
          { className: "ordt-note" },
          service.kind === "WMS"
            ? tr("service.derivedWms", "Not declared in the record: the WMS of the same ArcGIS service as its WMTS.")
            : tr("service.derivedRest", "Not declared in the record: the REST endpoint of the same ArcGIS service as its WMTS."),
        ),
      area,
    );
  }

  private note(
    area: HTMLElement,
    message: string,
    kind: "info" | "error" | "busy" = "info",
    report?: { record: RndtRecord; service: RndtService },
    cause?: unknown,
  ): void {
    // A server without CORS headers is not at fault: nothing to report to its owner.
    if (message.includes(browserBlockNote())) report = undefined;
    if (report) this.logError(report.record, report.service, message);
    area.replaceChildren(
      // The AI Assistant tells a server that does not answer by this, not by the words (#3).
      h("p", { className: "ordt-note", "data-kind": kind, ...(cause instanceof Unreachable && { "data-reason": "unreachable" }) }, message),
      // On a row of its own: the same shape as the email to the organisation.
      ...(report ? [reportControl(report.record, report.service, message)] : []),
    );
  }

  /** Flag the rows of one kind of service whose readable names are the same in the open record. */
  private markSameNames(): void {
    const groups = new Map<string, HTMLElement[]>();
    for (const entry of this.detailRows) {
      const key = `${entry.kind}\n${entry.title().trim().toLowerCase()}`;
      groups.set(key, [...(groups.get(key) ?? []), entry.row]);
    }
    for (const rows of groups.values()) for (const row of rows) row.classList.toggle("ordt-layer-same-name", rows.length > 1);
  }

  /**
   * True when a WMS layer is in the project: added from this panel, or found
   * there, as in a project saved with the layer and reopened. An ArcGIS layer
   * is in the project as a tile layer: `tileUrl` is the template it was added with.
   */
  private wmsOnMap(getMapUrl: string, name: string, tileUrl?: string): boolean {
    const key = `${getMapUrl}|${name}`;
    const id = this.addedWms.get(key) ?? this.projectWms().get(key) ?? (tileUrl ? this.projectWms().get(tileUrl) : undefined);
    return !!id && (this.app.getLayers?.() ?? []).includes(id);
  }

  /**
   * The project's WMS layers ("GetMap URL|layer" → layer id) and tile layers
   * (tile template → layer id), read once per turn of the event loop.
   */
  private projectWms(): Map<string, string> {
    if (!this.projectWmsCache) {
      const found = new Map<string, string>();
      let layers: unknown[] = [];
      try {
        layers = this.app.getProjectSnapshot?.().layers ?? [];
      } catch {
        // No snapshot: only the layers added in this session are known.
      }
      for (const layer of layers as { id?: unknown; type?: unknown; source?: { url?: unknown; layers?: unknown; tiles?: unknown } }[]) {
        if (typeof layer?.id !== "string") continue;
        const { url, layers: names, tiles } = layer.source ?? {};
        if (layer.type === "wms" && typeof url === "string" && typeof names === "string") {
          for (const name of names.split(",")) found.set(`${url}|${name}`, layer.id);
        } else if ((layer.type === "xyz" || layer.type === "wmts") && Array.isArray(tiles) && typeof tiles[0] === "string") {
          found.set(tiles[0], layer.id);
        }
      }
      this.projectWmsCache = found;
      setTimeout(() => (this.projectWmsCache = null), 0);
    }
    return this.projectWmsCache;
  }

  /**
   * Layer list for a WMS/WFS (#7): one row per layer, its readable name on
   * top (the capabilities title if it reads as a name, else a title from RNDT)
   * and the code below. Several rows can be checked for a WMS, one for a WFS
   * (each WFS add is a download of its own). RNDT titles are looked up in the
   * background and replace the labels in place; the per-layer lookups wait
   * for the first pointer or focus on the list, as they waited for the old
   * menu to open. Above FILTER_THRESHOLD layers a filter field narrows the
   * rows; hidden rows keep their tick.
   */
  private layerList(
    layers: { name: string; title: string }[],
    wanted: string | null,
    serviceUrl: string,
    mode: "multi" | "single",
    ariaLabel: string,
    kind: string,
    disabledReason: (name: string) => string | null = () => null,
    noteOf: (name: string) => string | null = () => null,
    /** True when the reason is no fault to show in red (a group layer to skip). */
    plainReason: (name: string) => boolean = () => false,
  ): {
    list: HTMLElement;
    controls: HTMLElement[];
    selected: () => string[];
    nameOf: (name: string) => string;
    setOnMap: (name: string, on: boolean) => void;
  } {
    const readable = new Map(layers.map((l) => [l.name, shownTitle(l)]));
    const enabled = layers.filter((l) => !disabledReason(l.name));
    // Nothing ticked without a reason: the wanted layer, or the only one.
    const first = enabled.some((l) => l.name === wanted) ? wanted : enabled.length === 1 ? enabled[0].name : null;
    const group = `ordt-layers-${++this.layerListSeq}`;
    const rows = new Map<string, { row: HTMLElement; input: HTMLInputElement; title: HTMLElement; code: HTMLElement }>();
    for (const layer of layers) {
      const reason = disabledReason(layer.name);
      const name = readable.get(layer.name);
      const input = h("input", {
        type: mode === "multi" ? "checkbox" : "radio",
        name: group,
        value: layer.name,
        disabled: !!reason,
        checked: layer.name === first,
      });
      const title = h("span", { className: "ordt-layer-title" }, name || layer.name);
      const code = h("span", { className: "ordt-layer-code", hidden: !name }, layer.name);
      const row = h(
        "label",
        { className: "ordt-layer", title: reason ?? "" },
        input,
        h(
          "span",
          { className: "ordt-layer-text" },
          title,
          code,
          reason && h("span", { className: plainReason(layer.name) ? "ordt-layer-note" : "ordt-layer-reason" }, reason),
          !reason && noteOf(layer.name) && h("span", { className: "ordt-layer-note" }, noteOf(layer.name)),
        ),
      );
      rows.set(layer.name, { row, input, title, code });
      this.detailRows.push({ kind, code: layer.name, title: () => readable.get(layer.name) || layer.name, row });
    }
    this.markSameNames();
    const list = h(
      "div",
      { className: "ordt-layers", role: mode === "single" ? "radiogroup" : "group", "aria-label": ariaLabel },
      ...Array.from(rows.values(), (r) => r.row),
    );
    const controls: HTMLElement[] = [];
    let folded = layers.length > FOLD_THRESHOLD;
    let filter: HTMLInputElement | null = null;
    if (folded) {
      for (const r of rows.values()) r.row.hidden = !r.input.checked;
      // Nothing ticked: no empty box, the button alone. It then says what it
      // is for: with a disabled "Select a layer" below, the folded list read
      // as still loading.
      list.hidden = !Array.from(rows.values()).some((r) => r.input.checked);
      const show = h(
        "button",
        { className: "ordt-link ordt-show-layers", type: "button" },
        list.hidden
          ? tr("layers.showAllChoose", "Show all {{n}} layers to choose from", { n: fmt(layers.length) })
          : tr("layers.showAll", "Show all {{n}} layers", { n: fmt(layers.length) }),
      );
      show.addEventListener("click", () => {
        folded = false;
        show.remove();
        list.hidden = false;
        for (const r of rows.values()) r.row.hidden = false;
        if (filter) {
          filter.hidden = false;
          filter.dispatchEvent(new Event("input"));
        }
        list.dispatchEvent(new Event("pointerenter"));
        // The open list pushed its "Add" button below the panel's edge: bring
        // the whole service box, button included, back in sight.
        const box = list.parentElement;
        box?.classList.add("ordt-layers-open");
        box?.scrollIntoView?.({ block: "nearest" });
      });
      controls.push(show);
    }

    if (layers.length > FILTER_THRESHOLD) {
      const field = h("input", {
        className: "ordt-input",
        type: "search",
        placeholder: tr("layers.filter", "Filter {{n}} layers…", { n: fmt(layers.length) }),
        "aria-label": tr("layers.filterAria", "Filter layers"),
        hidden: folded,
      });
      filter = field;
      field.addEventListener("input", () => {
        if (folded) return;
        const needle = field.value.trim().toLowerCase();
        let firstMatch: HTMLInputElement | null = null;
        for (const [name, r] of rows) {
          const match = !needle || r.title.textContent!.toLowerCase().includes(needle) || name.toLowerCase().includes(needle);
          r.row.hidden = !match;
          if (match && !firstMatch && !r.input.disabled) firstMatch = r.input;
        }
        // One choice only: keep it on a row the user can see.
        if (mode === "single" && firstMatch && !Array.from(rows.values()).some((r) => r.input.checked && !r.row.hidden)) {
          firstMatch.checked = true;
          list.dispatchEvent(new Event("change"));
        }
      });
      controls.push(field);
    }

    // A damaged title is shown, but RNDT is still asked for a whole one.
    const wantsTitle = (name: string) => {
      const title = readable.get(name);
      return !title || isDamagedTitle(title);
    };
    const setTitle = (name: string, title: string) => {
      if (!improvesTitle(name, readable.get(name), title)) return false;
      readable.set(name, title);
      const r = rows.get(name)!;
      r.title.textContent = title;
      r.code.hidden = false;
      this.markSameNames();
      return true;
    };
    if (layers.some((l) => wantsTitle(l.name))) {
      const status = h("p", { className: "ordt-note", "data-kind": "busy" }, tr("names.looking", "Looking up readable names in RNDT…"));
      controls.push(status);
      void lookupLayerTitles(this.app, RNDT_BASE_URL, serviceUrl).then((lookup) => {
        if (lookup.mode === "all") {
          let found = 0;
          for (const name of rows.keys()) {
            if (!wantsTitle(name)) continue;
            const title = findTitle(lookup.found, name);
            if (title && setTitle(name, title)) found++;
          }
          const report = () => {
            status.hidden = found === 0;
            status.dataset.kind = "info";
            status.textContent = tr("names.found", "Readable names from RNDT for {{found}} of {{n}} layers.", { found: fmt(found), n: fmt(layers.length) });
          };
          report();
          const missing = Array.from(rows.keys()).filter(wantsTitle);
          if (!missing.length) return;
          // Some records name the layer only inside their ISO XML: when the
          // user reaches the list, search RNDT for each layer still without a
          // name, four at a time.
          const onReach = () => {
            if (folded) return;
            list.removeEventListener("pointerenter", onReach);
            list.removeEventListener("focusin", onReach);
            status.hidden = false;
            status.dataset.kind = "busy";
            status.textContent = tr("names.lookingFor", "Looking up readable names in RNDT for {{n}} layers…", { n: fmt(missing.length) });
            const worker = async () => {
              for (let name = missing.shift(); name; name = missing.shift()) {
                const title = await lookupLayerTitleByCode(this.app, RNDT_BASE_URL, serviceUrl, name);
                if (title && setTitle(name, title)) found++;
              }
            };
            void Promise.all(Array.from({ length: 4 }, worker)).then(report);
          };
          list.addEventListener("pointerenter", onReach);
          list.addEventListener("focusin", onReach);
          return;
        }
        // Too many RNDT records to download: look up the ticked layers only,
        // now and on every change; each layer is asked once.
        const asked = new Set<string>();
        let running = 0;
        const lookupTicked = async () => {
          const todo = Array.from(rows).filter(([name, r]) => r.input.checked && wantsTitle(name) && !asked.has(name));
          if (todo.length) {
            running++;
            status.dataset.kind = "busy";
            status.textContent = tr("names.lookingOne", "Looking up the readable name of the selected layer in RNDT…");
            for (const [name] of todo) {
              asked.add(name);
              const title =
                (await lookupOneLayerTitle(this.app, RNDT_BASE_URL, serviceUrl, name)) ??
                (await lookupLayerTitleByCode(this.app, RNDT_BASE_URL, serviceUrl, name));
              if (title) setTitle(name, title);
            }
            running--;
          }
          // Also with nothing ticked: the first "Looking up…" must not stay as if still at work.
          if (running) return;
          status.dataset.kind = "info";
          status.textContent = tr("names.selectedOnly", "Readable names are looked up in RNDT for the selected layer only.");
        };
        list.addEventListener("change", () => void lookupTicked());
        void lookupTicked();
      });
    }

    return {
      list,
      controls,
      selected: () => Array.from(rows).filter(([, r]) => r.input.checked && !r.input.disabled).map(([name]) => name),
      // Two layers of the record with the same title (a plan in force and one
      // adopted, Fiesole) keep their code in the name, or GeoLibre's layer
      // list would show them alike.
      nameOf: (name) => {
        const title = readable.get(name) || name;
        return title !== name && rows.get(name)!.row.classList.contains("ordt-layer-same-name") ? `${title} (${name})` : title;
      },
      setOnMap: (name, on) => {
        const r = rows.get(name)!;
        r.row.classList.toggle("ordt-layer-on-map", on);
        r.row.querySelector(".ordt-layer-tag")?.remove();
        if (on) r.title.after(h("span", { className: "ordt-layer-tag" }, tr("layers.onMap", "on the map")));
      },
    };
  }

  /**
   * What adding layers of a WMS needs, read without the panel (#44): the
   * capabilities, the GetMap address the browser can use, and the system
   * each layer is asked in (null: GeoLibre cannot display it).
   */
  private async prepareWms(record: RndtRecord, service: ServiceGroup, progress: (text: string) => void = () => {}): Promise<PreparedWms> {
    const fetched = await fetchTextFrom(this.app, capabilitiesUrl(service.url, "WMS"));
    const caps = parseWmsCapabilities(fetched.text, fetched.url);
    const endpoint = await reachableEndpoint(this.app, caps.getMapUrl, fetched.url, serviceBaseUrl);
    const declared = endpoint.url;
    caps.getMapUrl = upgradeToHttps(declared, fetched.url);
    // https was our own guess (the record says http): keep the declared http
    // URL when only that one is reachable from the browser, or GeoLibre's
    // identify on the layer fails.
    if (caps.getMapUrl !== declared && /^http:/i.test(service.url) && (await browserNeedsHttp(fetched.url))) {
      caps.getMapUrl = declared;
    }
    // The capabilities list the systems a layer is offered in, but not
    // always all of them: ArcGIS servers often draw EPSG:3857 without
    // declaring it (Lombardy's ortofoto 2003, 2026-09-30). One small tile in
    // EPSG:3857 tells: if the server draws it, the layers stay usable.
    const undeclared = caps.layers.filter((l) => !supportsWebMercator(l));
    let serverDraws3857 = false;
    if (undeclared.length) {
      progress(tr("wms.checking3857", "Checking whether the server draws EPSG:3857…"));
      const sample =
        undeclared.find((l) => !l.group && l.bbox) ?? undeclared.find((l) => l.bbox) ?? undeclared[0];
      serverDraws3857 =
        (await testTile(
          this.app,
          probeGetMapUrl(caps.getMapUrl, caps.version, sample.name, sample.bbox ?? record.bbox),
          PROBE_TILE_SIZE,
        )) === "tile";
    }
    // Without EPSG:3857, GeoLibre 3.2.0 asks the tiles in a system the
    // layer lists and redraws them: Desktop only, the web build leaves them
    // blank (#69). On a map drawn in another system (GeoLibre 3.5.1) both
    // builds ask every WMS in it, so a layer that lists it lines up.
    const hostTakesCrs = this.app.importLayerStyle !== undefined;
    const redraws = hostTakesCrs && isDesktop();
    const map = this.app.getMapCrs?.() ?? null;
    const mapCrs = map ? (map.wmsSrs ?? map.code) : null;
    const listsMapCrs = (layer: WmsLayer) => !!mapCrs && layer.crs.some((c) => c.toUpperCase() === mapCrs.toUpperCase());
    const crsOf = (layer: WmsLayer) =>
      supportsWebMercator(layer) || serverDraws3857
        ? "EPSG:3857"
        : listsMapCrs(layer)
          ? mapCrs
          : redraws
            ? pickWmsCrs(layer, caps.version)
            : null;
    const whyNot = (layer: WmsLayer) => {
      if (!hostTakesCrs) return tr("wms.needs320", "it needs GeoLibre 3.2.0 or later.");
      const crs = pickWmsCrs(layer, caps.version);
      return crs && !isDesktop()
        ? tr("wms.desktopOnly", "GeoLibre Desktop shows it, redrawn from {{crs}}; the web version cannot.", { crs })
        : tr("wms.cannotDisplay", "GeoLibre cannot display it.");
    };
    return { caps, byName: new Map(caps.layers.map((l) => [l.name, l])), endpointNote: endpoint.note, serverDraws3857, hostTakesCrs, crsOf, whyNot, mapCrs };
  }

  /** The options of `addWmsLayer` for one layer of a prepared WMS, as Add to map and a link add it. */
  private wmsOptions(record: RndtRecord, wms: PreparedWms, name: string): WmsLayerOptions {
    const { caps, crsOf } = wms;
    const layer = wms.byName.get(name)!;
    return {
      url: caps.getMapUrl,
      layers: name,
      version: caps.version.startsWith("1.3") ? "1.3.0" : "1.1.1",
      format: "image/png",
      transparent: true,
      bounds: wmsLayerBounds(layer.bbox, record.bbox, record.type),
      ...(crsOf(layer) !== "EPSG:3857" && { crs: crsOf(layer)! }),
      // Identify sends no GetFeatureInfo to a layer marked not queryable (GeoLibre 3.3.0).
      ...(layer.queryable === false && { queryable: false }),
      metadata: { ...provenance(record), ...layerSource("wms", name) },
    };
  }

  private async openWms(record: RndtRecord, service: ServiceGroup, area: HTMLElement, countEl: HTMLElement): Promise<void> {
    this.note(area, tr("wms.reading", "Reading the WMS capabilities…"), "busy");
    try {
      const wms = await this.prepareWms(record, service, (text) => this.note(area, text, "busy"));
      const { caps, byName, serverDraws3857, hostTakesCrs, crsOf, whyNot, mapCrs } = wms;
      if (!caps.layers.length) {
        if (service.derivedFrom) this.note(area, tr("wms.derivedNoLayers", "This ArcGIS service has no WMS layers."), "info");
        else this.note(area, tr("wms.noLayers", "The WMS lists no named layers."), "error", { record, service });
        return;
      }
      countEl.textContent = layerCount(caps.layers.length);
      // A group layer may answer every request with one fixed picture, which
      // would fill each tile of the map: one test tile per group tells.
      const fixedPicture = new Set<string>();
      await Promise.all(
        caps.layers
          .filter((l) => l.group)
          .slice(0, MAX_GROUP_TESTS)
          .map(async (l) => {
            const crs = crsOf(l);
            if (!crs || (crs !== "EPSG:3857" && !GEOGRAPHIC_CRS.includes(crs))) return;
            const url = probeGetMapUrl(caps.getMapUrl, caps.version, l.name, l.bbox ?? record.bbox, crs);
            if ((await testTile(this.app, url, PROBE_TILE_SIZE)) === "other-size") fixedPicture.add(l.name);
          }),
      );
      const outside3857 = (name: string) => {
        const layer = byName.get(name)!;
        if (fixedPicture.has(name)) return tr("wms.fixedGroup", "A group of the layers below: the server gives one fixed picture for it, whatever the area asked. Tick its layers instead.");
        return crsOf(layer)
          ? null
          : tr("wms.not3857", "Not offered in EPSG:3857 (only {{systems}}), and the server did not draw a test tile in it: {{why}}", {
              systems: `${layer.crs.slice(0, 6).join(", ")}${layer.crs.length > 6 ? ", …" : ""}`,
              why: whyNot(layer),
            });
      };
      const drawnAnyway = (name: string) => {
        const layer = byName.get(name)!;
        if (supportsWebMercator(layer)) return null;
        if (serverDraws3857) return tr("wms.drew3857", "EPSG:3857 not declared, but the server drew a test tile in it.");
        const crs = crsOf(layer) ?? "";
        return crs === mapCrs
          ? tr("wms.mapCrs", "Not offered in EPSG:3857: asked in {{crs}}, the system the map is drawn in.", { crs })
          : tr("wms.redrawn", "Not offered in EPSG:3857: asked in {{crs}} and redrawn by GeoLibre.", { crs });
      };
      let wanted = wantedLayer(record, service, caps.layers);
      if (!service.layerHint && !service.derivedFrom && record.type !== "service" && caps.layers.length > 1) {
        // The search result can omit the online resource's name (#73).
        try {
          const iso = new DOMParser().parseFromString(await fetchText(this.app, record.xmlUrl), "application/xml");
          for (const resource of Array.from(iso.getElementsByTagNameNS("*", "CI_OnlineResource"))) {
            if (resource.parentElement?.localName !== "onLine") continue;
            const url = resource.getElementsByTagNameNS("*", "URL")[0]?.textContent?.trim();
            if (!url || !/^https?:\/\//i.test(url) || serviceBaseUrl(url) !== serviceBaseUrl(service.url)) continue;
            const name = Array.from(resource.children).find((c) => c.localName === "name")?.textContent?.trim();
            if (name && byName.has(name)) {
              wanted = name;
              break;
            }
          }
        } catch { /* Optional metadata: keep the title match if unavailable. */ }
      }
      const { list, controls, selected, nameOf, setOnMap } = this.layerList(
        caps.layers,
        wanted,
        service.url,
        "multi",
        tr("wms.layersAria", "WMS layers"),
        "WMS",
        outside3857,
        drawnAnyway,
        (name) => fixedPicture.has(name),
      );
      const add = h("button", { className: "ordt-button ordt-primary", type: "button", "data-action": "map" });
      const result = h("p", { className: "ordt-note", hidden: true });
      const sync = () => {
        const count = selected().length;
        add.disabled = count === 0;
        add.textContent = count ? tr("service.addCount", "Add to map ({{n}})", { n: fmt(count) }) : tr("service.select", "Select a layer");
      };
      if (controls.some((c) => c.tagName === "INPUT")) add.title = tr("service.hiddenTicked", "Ticked layers hidden by the filter are added too");
      list.addEventListener("change", sync);
      add.addEventListener("click", () => {
        // A layer added from here and still in the project is not added again.
        const already = selected().filter((name) => this.wmsOnMap(caps.getMapUrl, name));
        const names = selected().filter((name) => !already.includes(name));
        const failed: string[] = [];
        for (const name of names) {
          try {
            const id = this.app.addWmsLayer!(nameOf(name), this.wmsOptions(record, wms, name));
            this.addedWms.set(`${caps.getMapUrl}|${name}`, id);
            setOnMap(name, true);
          } catch (error) {
            failed.push(`${nameOf(name)}: ${errorMessage(error)}`);
          }
        }
        const added = names.length - failed.length;
        result.hidden = false;
        result.dataset.kind = failed.length ? "error" : "info";
        result.textContent = [
          names.length > 0 && addedText(added, names.length),
          already.length > 0 && alreadyText(already.map(nameOf)),
          ...failed.map((f) => tr("service.failed", "Could not add {{layer}}", { layer: f })),
        ]
          .filter(Boolean)
          .join(" ");
      });
      for (const name of caps.layers.map((l) => l.name)) if (this.wmsOnMap(caps.getMapUrl, name)) setOnMap(name, true);
      const note = enabledCount(caps.layers, outside3857) === 0
        ? h(
            "p",
            { className: "ordt-note", "data-kind": "error" },
            !hostTakesCrs
              ? tr("wms.noneNeeds", "No layer of this WMS is offered in EPSG:3857: they need GeoLibre 3.2.0 or later.")
              : !isDesktop() && caps.layers.some((l) => pickWmsCrs(l, caps.version))
                ? tr("wms.noneDesktop", "No layer of this WMS is drawn in EPSG:3857: GeoLibre Desktop shows them, the web version cannot.")
                : tr("wms.noneCannot", "No layer of this WMS is offered in EPSG:3857: GeoLibre cannot display them."),
          )
        : null;
      area.replaceChildren(
        ...controls.filter((c) => c.tagName === "INPUT"),
        list,
        ...controls.filter((c) => c.tagName !== "INPUT"),
        ...(note ? [note] : []),
        ...(wms.endpointNote ? [h("p", { className: "ordt-note" }, wms.endpointNote)] : []),
        h("div", { className: "ordt-row ordt-small ordt-add-row" }, add, h("span", { className: "ordt-muted" }, tr("wms.addedHint", "added with their titles as layer names"))),
        result,
      );
      showTicked(list);
      sync();
    } catch (error) {
      // A WMS the record does not declare is a guess: its absence is not a fault to report.
      if (service.derivedFrom) this.note(area, tr("wms.derivedNone", "This ArcGIS service offers no WMS."), "info");
      else this.note(area, tr("wms.error", "WMS error: {{error}}", { error: errorMessage(error) }), "error", { record, service }, error);
    }
  }

  /**
   * A WMTS: the layers offered in a Web Mercator tile grid are added with
   * `addWmtsLayer` from a `{z}/{x}/{y}` template; the others show why not.
   * The webview fetches the tiles, so one test tile from the browser tells a
   * server without CORS headers, as for ArcGIS.
   */
  private async prepareWmts(service: ServiceGroup): Promise<PreparedWmts> {
    const fetched = await fetchTextFrom(this.app, wmtsCapabilitiesUrl(service.url));
    const caps = parseWmtsCapabilities(fetched.text);
    // Servers keep old http:// operation URLs (Veneto's GeoWebCache): https when the capabilities came so.
    if (caps.getTileUrl) caps.getTileUrl = upgradeToHttps(caps.getTileUrl, fetched.url);
    for (const layer of caps.layers) for (const t of layer.templates) t.template = upgradeToHttps(t.template, fetched.url);
    return { caps, plans: new Map(caps.layers.map((l) => [l.name, planWmtsLayer(caps, l)])), byName: new Map(caps.layers.map((l) => [l.name, l])) };
  }

  /** The options of `addWmtsLayer` for one addable layer, as Add to map and a link add it. */
  private wmtsOptions(record: RndtRecord, wmts: PreparedWmts, name: string) {
    const plan = wmts.plans.get(name) as Extract<WmtsPlan, { ok: true }>;
    return {
      bounds: wmsLayerBounds(wmts.byName.get(name)!.bbox, record.bbox, record.type),
      minzoom: plan.minzoom,
      maxzoom: plan.maxzoom,
      metadata: { ...provenance(record), ...layerSource("wmts", name) },
    };
  }

  private async openWmts(record: RndtRecord, service: ServiceGroup, area: HTMLElement, countEl: HTMLElement): Promise<void> {
    this.note(area, tr("wmts.reading", "Reading the WMTS capabilities…"), "busy");
    try {
      const wmts = await this.prepareWmts(service);
      const { caps, plans } = wmts;
      if (!caps.layers.length) {
        this.note(area, tr("wmts.noLayers", "The WMTS lists no layers."), "error", { record, service });
        return;
      }
      countEl.textContent = layerCount(caps.layers.length);
      const why = (name: string) => {
        const plan = plans.get(name)!;
        if (plan.ok) return null;
        if (plan.reason === "matrix-ids") return tr("wmts.matrixIds", "Offered in a Web Mercator tile grid whose levels GeoLibre cannot address (ids not numbered by zoom).");
        if (plan.reason === "template") return tr("wmts.template", "Its tile address needs values GeoLibre cannot fill in (a time or another dimension).");
        return tr("wmts.not3857", "Not offered in a Web Mercator tile grid (only {{systems}}): GeoLibre cannot display it.", {
          systems: plan.systems.slice(0, 6).join(", ") || "?",
        });
      };
      const addable = caps.layers.filter((l) => plans.get(l.name)!.ok);

      // One test tile of the first addable layer, from the browser as the map will ask it.
      let drawProblem: string | null = null;
      if (addable.length) {
        this.note(area, tr("wmts.checking", "Checking that the service draws in GeoLibre…"), "busy");
        const sample = addable.find((l) => wantedLayer(record, service, caps.layers) === l.name) ?? addable[0];
        const plan = plans.get(sample.name)! as Extract<WmtsPlan, { ok: true }>;
        const probe = wmtsProbeUrl(plan.template, sample.bbox ?? record.bbox, plan.minzoom, plan.maxzoom);
        if (!(await browserGetsImage(probe))) {
          drawProblem = (await answersWithImage(this.app, probe))
            ? tr("arcgis.noCors", "The server draws the map, but does not let GeoLibre show it (no CORS header in its answer).")
            : tr("wmts.noImage", "The server did not give a test tile.");
        }
      }
      const mapCrs = this.app.getMapCrs?.() ?? null;

      const wanted = wantedLayer(record, service, caps.layers);
      const { list, controls, selected, nameOf, setOnMap } = this.layerList(
        caps.layers,
        wanted,
        service.url,
        "multi",
        tr("wmts.layersAria", "WMTS layers"),
        "WMTS",
        why,
      );
      const template = (name: string) => (plans.get(name) as Extract<WmtsPlan, { ok: true }>).template;
      const add = h("button", { className: "ordt-button ordt-primary", type: "button", "data-action": "map" });
      const result = h("p", { className: "ordt-note", hidden: true });
      const sync = () => {
        const count = selected().length;
        add.disabled = !!drawProblem || count === 0;
        add.textContent = count ? tr("service.addCount", "Add to map ({{n}})", { n: fmt(count) }) : tr("service.select", "Select a layer");
      };
      if (controls.some((c) => c.tagName === "INPUT")) add.title = tr("service.hiddenTicked", "Ticked layers hidden by the filter are added too");
      list.addEventListener("change", sync);
      add.addEventListener("click", () => {
        const already = selected().filter((name) => this.wmsOnMap(service.url, name, template(name)));
        const names = selected().filter((name) => !already.includes(name));
        const failed: string[] = [];
        for (const name of names) {
          try {
            const id = this.app.addWmtsLayer!(nameOf(name), template(name), this.wmtsOptions(record, wmts, name));
            this.addedWms.set(`${service.url}|${name}`, id);
            setOnMap(name, true);
          } catch (error) {
            failed.push(`${nameOf(name)}: ${errorMessage(error)}`);
          }
        }
        const added = names.length - failed.length;
        result.hidden = false;
        result.dataset.kind = failed.length ? "error" : "info";
        result.textContent = [
          names.length > 0 && addedText(added, names.length),
          already.length > 0 && alreadyText(already.map(nameOf)),
          ...failed.map((f) => tr("service.failed", "Could not add {{layer}}", { layer: f })),
        ]
          .filter(Boolean)
          .join(" ");
      });
      for (const l of addable) if (this.wmsOnMap(service.url, l.name, template(l.name))) setOnMap(l.name, true);
      const notes: HTMLElement[] = [];
      if (!addable.length) notes.push(h("p", { className: "ordt-note", "data-kind": "error" }, tr("wmts.none", "No layer of this WMTS is offered in a Web Mercator tile grid: GeoLibre cannot display them.")));
      else {
        if (drawProblem) notes.push(h("p", { className: "ordt-note", "data-kind": "error" }, drawProblem));
        if (mapCrs) notes.push(h("p", { className: "ordt-note" }, tr("wmts.mapCrs", "The map is drawn in {{crs}}: GeoLibre shows WMTS tiles only on the Web Mercator map.", { crs: mapCrs.code })));
      }
      area.replaceChildren(
        ...controls.filter((c) => c.tagName === "INPUT"),
        list,
        ...controls.filter((c) => c.tagName !== "INPUT"),
        ...notes,
        h("div", { className: "ordt-row ordt-small ordt-add-row" }, add, h("span", { className: "ordt-muted" }, tr("wmts.addedHint", "added as tiles, with their titles as layer names"))),
        result,
      );
      showTicked(list);
      sync();
    } catch (error) {
      this.note(area, tr("wmts.error", "WMTS error: {{error}}", { error: errorMessage(error) }), "error", { record, service }, error);
    }
  }

  private async openWfs(record: RndtRecord, service: ServiceGroup, area: HTMLElement, countEl: HTMLElement): Promise<void> {
    this.note(area, tr("wfs.reading", "Reading the WFS capabilities…"), "busy");
    try {
      const fetched = await fetchTextFrom(this.app, capabilitiesUrl(service.url, "WFS"));
      const caps = parseWfsCapabilities(fetched.text, fetched.url);
      const endpoint = await reachableEndpoint(this.app, caps.getFeatureUrl, fetched.url, serviceBaseUrl);
      caps.getFeatureUrl = upgradeToHttps(endpoint.url, fetched.url);
      if (!caps.featureTypes.length) {
        this.note(area, tr("wfs.noTypes", "The WFS lists no feature types."), "error", { record, service });
        return;
      }
      const format = pickJsonFormat(caps.outputFormats);
      if (!format) {
        // GeoLibre's own WFS layer falls back to GML; the plugin API gives no way to ask it for one.
        // "Try": the cadastral WFS fails there too (it refuses application/json and any SRSNAME, 2026-10-03).
        this.note(
          area,
          tr(
            "wfs.noGeoJson",
            "This WFS offers no GeoJSON output, so the plugin cannot add it. GeoLibre's Add Data > WFS Layer can read GML services: Copy URL above and try it there.",
          ),
          "error",
        );
        return;
      }
      countEl.textContent = layerCount(caps.featureTypes.length);
      const wanted = wantedLayer(record, service, caps.featureTypes);
      const { list, controls, selected, nameOf } = this.layerList(caps.featureTypes, wanted, service.url, "single", tr("wfs.typesAria", "WFS feature types"), "WFS");
      const inView = h("input", { type: "checkbox", checked: true });
      const add = h("button", { className: "ordt-button ordt-primary", type: "button", "data-action": "features" }, tr("service.addFeatures", "Add features"));
      const syncAdd = () => {
        add.disabled = selected().length === 0;
        add.title = add.disabled ? tr("wfs.pickType", "Pick a feature type first") : "";
      };
      list.addEventListener("change", syncAdd);
      const result = h("p", { className: "ordt-note", hidden: true });
      add.addEventListener("click", () => {
        void (async () => {
          const name = selected()[0];
          if (!name) return;
          const view = inView.checked ? this.app.getViewBounds?.() ?? null : null;
          const bbox = view ? clampBbox(view) : null;
          add.disabled = true;
          result.hidden = false;
          result.dataset.kind = "busy";
          result.textContent = tr("features.counting", "Counting features…");
          try {
            const total = await this.countFeatures(caps, name, bbox);
            let limit = WFS_MAX_FEATURES;
            if (total !== null && total > WFS_MAX_FEATURES) {
              const choice = await askChoice(result, manyFeatures(total), downloadChoices());
              if (choice === "cancel") {
                result.dataset.kind = "info";
                result.textContent = tr("features.cancelled", "Download cancelled.");
                return;
              }
              if (choice === "all") limit = total;
            }
            result.dataset.kind = "busy";
            result.textContent = tr("features.downloading", "Downloading features…");
            const url = buildGetFeatureUrl(caps, name, { format, maxFeatures: limit, bbox });
            const data = await fetchJson(this.app, url, { download: true });
            if (!isFeatureCollection(data)) throw new Error(tr("features.notGeoJson", "the response is not a GeoJSON FeatureCollection"));
            if (!data.features.length) {
              result.dataset.kind = "info";
              result.textContent = inView.checked
                ? tr("features.noneInView", "No features in the current map view.")
                : tr("features.none", "The service returned no features.");
              return;
            }
            const wgs84 = await toWgs84(data, this.app.getProj4 && (() => this.app.getProj4!()));
            const layerId = this.app.addGeoJsonLayer!(nameOf(name) || record.title, fixAxisOrder(wgs84.fc));
            const styled = await this.applyServerStyle(layerId, getStylesUrl(caps.getFeatureUrl, name));
            result.dataset.kind = "info";
            const added = data.features.length;
            result.textContent =
              (total !== null && added < total
                ? tr("features.addedPart", "Added {{added}} of {{total}} features: the map is incomplete, zoom in for the rest.", { added: fmt(added), total: fmt(total) })
                : total === null && added >= limit
                  ? tr("features.addedLimit", "Added {{added}} features: limit reached, the map may be incomplete; zoom in for the rest.", { added: fmt(added) })
                  : trCount("features.added", "Added {{n}} feature.", "Added {{n}} features.", added)) + styled;
          } catch (error) {
            result.dataset.kind = "error";
            // A server that does not answer in time is usually sending a big
            // layer: say what to try, not only what failed.
            const message = errorMessage(error);
            const failure = tr("wfs.error", "WFS error: {{error}}", { error: message });
            result.textContent = error instanceof Unreachable
              ? tr("wfs.errorSlow", 'WFS error: {{error}}. Large layers can be slow: zoom in and keep "Only features in the current map view" checked.', { error: message })
              : failure;
            if (!message.includes(browserBlockNote())) {
              result.append(" ", reportControl(record, service, failure));
              this.logError(record, service, failure);
            }
          } finally {
            syncAdd();
          }
        })();
      });
      area.replaceChildren(
        ...controls.filter((c) => c.tagName === "INPUT"),
        list,
        ...controls.filter((c) => c.tagName !== "INPUT"),
        h("label", { className: "ordt-check ordt-small" }, inView, tr("features.inView", "Only features in the current map view")),
        ...(endpoint.note ? [h("p", { className: "ordt-note" }, endpoint.note)] : []),
        h("div", { className: "ordt-row ordt-small ordt-add-row" }, add),
        result,
      );
      showTicked(list);
      syncAdd();
    } catch (error) {
      this.note(area, tr("wfs.error", "WFS error: {{error}}", { error: errorMessage(error) }), "error", { record, service }, error);
    }
  }

  /**
   * Dresses a layer of downloaded features with the SLD its server draws them
   * with (GeoLibre 3.2.0). Returns the words to add to the result, empty when
   * the host cannot, the server gives no SLD or the style does not fit: the
   * layer then keeps GeoLibre's default style, which is no fault to report.
   */
  private async applyServerStyle(layerId: string, url: string): Promise<string> {
    if (!this.app.importLayerStyle) return "";
    try {
      const text = await fetchText(this.app, url);
      if (!text.includes("StyledLayerDescriptor")) return "";
      const outcome = this.app.importLayerStyle(layerId, text);
      if (!outcome.ok) return "";
      const skipped = outcome.warnings.length;
      return ` ${
        skipped
          ? trCount("style.partly", "Drawn with the server's style, except {{n}} part GeoLibre cannot show.", "Drawn with the server's style, except {{n}} parts GeoLibre cannot show.", skipped)
          : tr("style.server", "Drawn with the server's style.")
      }`;
    } catch {
      return "";
    }
  }

  /**
   * An ArcGIS REST service: its layers as images, through a tile layer on its
   * `export` request (GeoLibre's own ArcGIS layers do the same), and one
   * layer's features as GeoJSON from its `query`, page by page.
   */
  /** An ArcGIS REST service read for adding its layers: by Add to map, or by a link (#44). An ImageServer is one layer, "0". */
  private async prepareArcgis(record: RndtRecord, service: ServiceGroup): Promise<PreparedArcgis> {
    const parsed = parseArcgisUrl(service.url)!;
    const fetched = await fetchTextFrom(this.app, `${parsed.serviceUrl}?f=json`);
    let json: unknown;
    try {
      json = JSON.parse(fetched.text);
    } catch {
      throw new Error(tr("arcgis.notJson", "the service description is not JSON"));
    }
    // The URL that answered: an http link upgraded to https stays so for the tiles.
    const arcgis: ArcgisUrl = { ...parsed, serviceUrl: fetched.url.replace(/\?.*$/, "") };
    const info = parseArcgisService(json, arcgis.type);
    const image = arcgis.type === "ImageServer";
    const layers = image
      ? [{ name: "0", title: String((json as { name?: unknown }).name ?? "").split("/").pop() || record.title, minScale: 0, maxScale: 0, hasFeatures: false }]
      : info.layers;
    /** The tile template a layer is added with, also what a saved project keeps of it. */
    const tileUrl = (name: string) => arcgisExportUrl(arcgis, image ? null : name, "{bbox-epsg-3857}", 256);
    return { arcgis, info, image, layers, tileUrl };
  }

  private async openArcgis(record: RndtRecord, service: ServiceGroup, area: HTMLElement, countEl: HTMLElement): Promise<void> {
    this.note(area, tr("arcgis.reading", "Reading the ArcGIS service…"), "busy");
    try {
      const { arcgis, info, image, layers, tileUrl } = await this.prepareArcgis(record, service);
      if (!layers.length) {
        if (service.derivedFrom) this.note(area, tr("arcgis.derivedNoLayers", "This ArcGIS service has no layers to add."), "info");
        else this.note(area, tr("arcgis.noLayers", "The ArcGIS service lists no layers."), "error", { record, service });
        return;
      }
      const canDraw = info.drawsImage && !!this.app.addTileLayer;
      const canQuery = info.hasGeoJson && !!this.app.addGeoJsonLayer && layers.some((l) => l.hasFeatures);
      if (!canDraw && !canQuery) {
        this.note(
          area,
          info.hasQuery
            ? tr("arcgis.nothingOld", "This ArcGIS service gives neither images nor GeoJSON features (ArcGIS before 10.4): it cannot be added.")
            : tr("arcgis.nothing", "This ArcGIS service gives neither images nor features: it cannot be added."),
          "info",
        );
        return;
      }
      countEl.textContent = layerCount(layers.length);

      // The webview fetches the tiles of a plugin tile layer itself, so a
      // server without CORS headers would leave the layer blank: one small
      // image from the browser tells, and the native client tells a server
      // error from a missing header.
      let drawProblem: string | null = null;
      if (canDraw) {
        this.note(area, tr("arcgis.checking", "Checking that the service draws in GeoLibre…"), "busy");
        const probe = arcgisExportUrl(arcgis, null, probeBbox3857(record.bbox), 64);
        if (!(await browserGetsImage(probe))) {
          drawProblem = (await answersWithImage(this.app, probe))
            ? tr("arcgis.noCors", "The server draws the map, but does not let GeoLibre show it (no CORS header in its answer).")
            : tr("arcgis.noImage", "The server did not draw a test image in EPSG:3857.");
        }
      }

      const byName = new Map(layers.map((l) => [l.name, l]));
      const wanted = image ? "0" : wantedLayer(record, service, layers);
      const { list, controls, selected, nameOf, setOnMap } = this.layerList(
        layers,
        wanted,
        service.url,
        "multi",
        tr("arcgis.layersAria", "ArcGIS layers"),
        ARCGIS_KIND,
        () => null,
        (name) => scaleNote(byName.get(name)!),
      );
      const add = h("button", { className: "ordt-button ordt-primary", type: "button", "data-action": "map" });
      const addFeatures = h("button", { className: "ordt-button", type: "button", "data-action": "features" }, tr("service.addFeatures", "Add features"));
      const inView = h("input", { type: "checkbox", checked: true });
      const result = h("p", { className: "ordt-note", hidden: true });
      const sync = () => {
        const count = selected().length;
        add.disabled = !!drawProblem || count === 0;
        add.textContent = count ? tr("service.addCount", "Add to map ({{n}})", { n: fmt(count) }) : tr("service.select", "Select a layer");
        const one = count === 1 ? byName.get(selected()[0])! : null;
        addFeatures.disabled = !one?.hasFeatures;
        addFeatures.title = !one
          ? tr("arcgis.tickOne", "Tick one layer: its features are downloaded")
          : one.hasFeatures
            ? ""
            : tr("arcgis.raster", "A raster layer: it has no features to download");
      };
      list.addEventListener("change", sync);

      add.addEventListener("click", () => {
        const already = selected().filter((name) => this.wmsOnMap(arcgis.serviceUrl, name, tileUrl(name)));
        const names = selected().filter((name) => !already.includes(name));
        const failed: string[] = [];
        for (const name of names) {
          try {
            const id = this.app.addTileLayer!(nameOf(name), tileUrl(name), {
              attribution: info.copyright || undefined,
              metadata: { ...provenance(record), ...layerSource("arcgis", name) },
            });
            this.addedWms.set(`${arcgis.serviceUrl}|${name}`, id);
            setOnMap(name, true);
          } catch (error) {
            failed.push(`${nameOf(name)}: ${errorMessage(error)}`);
          }
        }
        const added = names.length - failed.length;
        result.hidden = false;
        result.dataset.kind = failed.length ? "error" : "info";
        result.textContent = [
          names.length > 0 && addedText(added, names.length),
          already.length > 0 && alreadyText(already.map(nameOf)),
          ...failed.map((f) => tr("service.failed", "Could not add {{layer}}", { layer: f })),
        ]
          .filter(Boolean)
          .join(" ");
      });

      addFeatures.addEventListener("click", () => {
        void (async () => {
          const name = selected()[0];
          if (selected().length !== 1) return;
          const view = inView.checked ? this.app.getViewBounds?.() ?? null : null;
          const bbox = view ? clampBbox(view) : null;
          addFeatures.disabled = true;
          result.hidden = false;
          result.dataset.kind = "busy";
          result.textContent = tr("features.counting", "Counting features…");
          try {
            await this.addArcgisFeatures(arcgis, name, nameOf(name), bbox, result);
          } catch (error) {
            const message = tr("arcgis.error", "ArcGIS error: {{error}}", { error: errorMessage(error) });
            result.dataset.kind = "error";
            result.textContent = message;
            if (!message.includes(browserBlockNote())) {
              result.append(" ", reportControl(record, service, message));
              this.logError(record, service, message);
            }
          } finally {
            sync();
          }
        })();
      });

      for (const name of layers.map((l) => l.name)) if (this.wmsOnMap(arcgis.serviceUrl, name, tileUrl(name))) setOnMap(name, true);
      const drawRow = canDraw
        ? [
            ...(drawProblem ? [h("p", { className: "ordt-note", "data-kind": "error" }, drawProblem)] : []),
            h("div", { className: "ordt-row ordt-small ordt-add-row" }, add, h("span", { className: "ordt-muted" }, tr("arcgis.addedHint", "added as images, with their titles as layer names"))),
          ]
        : [h("p", { className: "ordt-note" }, tr("arcgis.featuresOnly", "This service gives no images, only features."))];
      const featureRow = canQuery
        ? [
            h("label", { className: "ordt-check ordt-small" }, inView, tr("features.inView", "Only features in the current map view")),
            h("div", { className: "ordt-row ordt-small" }, addFeatures, h("span", { className: "ordt-muted" }, tr("arcgis.ofTicked", "of the one ticked layer"))),
          ]
        : !image && info.hasQuery
          ? [h("p", { className: "ordt-note" }, tr("arcgis.noGeoJson", "Features cannot be downloaded: the service gives no GeoJSON (ArcGIS before 10.4)."))]
          : [];
      area.replaceChildren(
        ...controls.filter((c) => c.tagName === "INPUT"),
        list,
        ...controls.filter((c) => c.tagName !== "INPUT"),
        ...drawRow,
        ...featureRow,
        result,
      );
      showTicked(list);
      sync();
    } catch (error) {
      // A REST endpoint the record does not declare is a guess: its absence is not a fault to report.
      if (service.derivedFrom) this.note(area, tr("arcgis.derivedUnread", "The ArcGIS REST endpoint of this WMTS cannot be read: {{error}}.", { error: errorMessage(error) }), "info");
      else this.note(area, tr("arcgis.error", "ArcGIS error: {{error}}", { error: errorMessage(error) }), "error", { record, service }, error);
    }
  }

  /**
   * Download one ArcGIS layer's features as GeoJSON, page by page (servers
   * return at most `maxRecordCount` features a request, often 1,000), asking
   * first above WFS_MAX_FEATURES as for a WFS.
   */
  private async addArcgisFeatures(arcgis: ArcgisUrl, layerId: string, layerName: string, bbox: Bbox | null, result: HTMLElement): Promise<void> {
    const layerUrl = `${arcgis.serviceUrl}/${layerId}`;
    const layer = parseArcgisLayer(await fetchJson(this.app, `${layerUrl}?f=json`));
    let total: number | null = null;
    try {
      total = parseArcgisCount(await fetchJson(this.app, arcgisQueryUrl(layerUrl, { bbox, count: true })));
    } catch {
      // A failed count must not block the download.
    }
    if (total === 0) {
      result.dataset.kind = "info";
      result.textContent = bbox ? tr("features.noneInView", "No features in the current map view.") : tr("features.none", "The service returned no features.");
      return;
    }
    let limit = WFS_MAX_FEATURES;
    if (total !== null && total > WFS_MAX_FEATURES) {
      const choice = await askChoice(result, manyFeatures(total), downloadChoices());
      if (choice === "cancel") {
        result.dataset.kind = "info";
        result.textContent = tr("features.cancelled", "Download cancelled.");
        return;
      }
      if (choice === "all") limit = total;
    }
    const target = Math.min(limit, total ?? limit);
    const features: FeatureCollection["features"] = [];
    let partial = false;
    for (let page = 0; features.length < target; page++) {
      result.dataset.kind = "busy";
      result.textContent =
        total !== null
          ? tr("features.downloadingOf", "Downloading features… {{done}} of {{target}}", { done: fmt(features.length), target: fmt(target) })
          : tr("features.downloadingN", "Downloading features… {{done}}", { done: fmt(features.length) });
      const want = Math.min(layer.pageSize, target - features.length);
      const url = arcgisQueryUrl(layerUrl, layer.paginates ? { bbox, offset: features.length, limit: want } : { bbox });
      const data = await fetchJson(this.app, url, { download: true });
      if (!isFeatureCollection(data)) {
        throwArcgisError(data);
        throw new Error(tr("features.notGeoJson", "the response is not a GeoJSON FeatureCollection"));
      }
      features.push(...data.features.slice(0, target - features.length));
      // Without paging the server gives its first page only.
      if (!layer.paginates) {
        partial = total !== null ? features.length < total : data.features.length >= layer.pageSize;
        break;
      }
      if (data.features.length < want || page > 1000) break;
    }
    if (!features.length) {
      result.dataset.kind = "info";
      result.textContent = bbox ? tr("features.noneInView", "No features in the current map view.") : tr("features.none", "The service returned no features.");
      return;
    }
    this.app.addGeoJsonLayer!(layerName, { type: "FeatureCollection", features });
    const added = features.length;
    result.dataset.kind = "info";
    result.textContent =
      total !== null && added < total
        ? partial
          ? tr("features.addedPartPage", "Added {{added}} of {{total}} features: the map is incomplete, the server gives one page only; zoom in for the rest.", { added: fmt(added), total: fmt(total) })
          : tr("features.addedPart", "Added {{added}} of {{total}} features: the map is incomplete, zoom in for the rest.", { added: fmt(added), total: fmt(total) })
        : partial
          ? tr("features.addedPage", "Added {{added}} features: the server gives one page only, the map may be incomplete; zoom in for the rest.", { added: fmt(added) })
          : trCount("features.added", "Added {{n}} feature.", "Added {{n}} features.", added);
  }

  /** How many features a download would match, or null when the server cannot tell. */
  private async countFeatures(caps: WfsCapabilities, typeName: string, bbox: Bbox | null): Promise<number | null> {
    const url = buildHitsUrl(caps, typeName, bbox);
    if (!url) return null;
    try {
      return parseHitsCount(await fetchText(this.app, url));
    } catch {
      return null; // A failed count must not block the download.
    }
  }

  private async addGeoJson(record: RndtRecord, service: RndtService, area: HTMLElement): Promise<void> {
    this.note(area, tr("geojson.downloading", "Downloading GeoJSON…"), "busy");
    try {
      const data = await fetchJson(this.app, service.url, { download: true });
      if (!isFeatureCollection(data)) throw new Error(tr("geojson.notFc", "the file is not a GeoJSON FeatureCollection"));
      const wgs84 = await toWgs84(data, this.app.getProj4 && (() => this.app.getProj4!()));
      this.app.addGeoJsonLayer!(record.title, fixAxisOrder(wgs84.fc));
      this.note(
        area,
        wgs84.from
          ? trCount("geojson.addedFrom", "Added {{n}} feature, converted from EPSG:{{crs}}.", "Added {{n}} features, converted from EPSG:{{crs}}.", data.features.length, { crs: wgs84.from })
          : trCount("features.added", "Added {{n}} feature.", "Added {{n}} features.", data.features.length),
      );
    } catch (error) {
      this.note(area, tr("geojson.failed", "Could not add the file: {{error}}", { error: errorMessage(error) }), "error", { record, service });
    }
  }
}
