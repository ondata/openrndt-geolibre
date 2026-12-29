/**
 * The development copy, built with `--mode dev`: its own id and name, so it
 * installs next to the copy from the registry. Every other name the plugin
 * registers under is derived from the id. The local copy (`--mode local-copy`) keeps
 * the id, to take the place of the one from the registry: only its names tell.
 */
const DEV_COPY = import.meta.env.MODE === "dev";
const MARK = DEV_COPY ? " (dev)" : import.meta.env.MODE === "local-copy" ? " (local)" : "";

/** Plugin id; must match the bundle's `plugin.json`. */
export const PLUGIN_ID = DEV_COPY ? "openrndt-geolibre-dev" : "openrndt-geolibre";
export const PLUGIN_NAME = `RNDT catalogue${MARK}`;
/** Title of the panel and label of the toolbar menu. */
export const PLUGIN_LABEL = `RNDT${MARK}`;
export const PLUGIN_VERSION = "0.5.6";

/** Right-panel id, unique across plugins. */
export const PANEL_ID = `${PLUGIN_ID}-search`;

/** RNDT REST base URL (same default as the openrndt CLI). */
export const RNDT_BASE_URL = "https://geodati.gov.it/RNDT";

/** Extent of Italy (west, south, east, north), islands included. */
export const ITALY_BBOX: [number, number, number, number] = [6.6, 35.4, 18.6, 47.1];

/** Results per page. */
export const PAGE_SIZE = 20;

/**
 * Features a WFS download takes without asking. Above it the panel asks the
 * user whether to download them all (slow, memory) or only this many.
 */
export const WFS_MAX_FEATURES = 10000;

export interface Option {
  value: string;
  label: string;
}

/**
 * INSPIRE themes. `value` is the Italian label, the most common way a record
 * writes the theme in `INSPIRETheme_s` (case- and accent-sensitive; see
 * INSPIRE_THEME_SPELLINGS for the others), `label` the English name shown in
 * the panel. All 34 values verified against the live catalogue on 2026-09-26.
 */
export const INSPIRE_THEMES: Option[] = [
  { value: "Indirizzi", label: "Addresses" },
  { value: "Unità amministrative", label: "Administrative units" },
  { value: "Impianti agricoli e di acquacoltura", label: "Agricultural and aquaculture facilities" },
  {
    value: "Zone sottoposte a gestione/limitazioni/regolamentazione e unità con obbligo di comunicare dati",
    label: "Area management/restriction/regulation zones and reporting units",
  },
  { value: "Condizioni atmosferiche", label: "Atmospheric conditions" },
  { value: "Regioni biogeografiche", label: "Bio-geographical regions" },
  { value: "Edifici", label: "Buildings" },
  { value: "Parcelle catastali", label: "Cadastral parcels" },
  { value: "Sistemi di coordinate", label: "Coordinate reference systems" },
  { value: "Elevazione", label: "Elevation" },
  { value: "Risorse energetiche", label: "Energy resources" },
  { value: "Impianti di monitoraggio ambientale", label: "Environmental monitoring facilities" },
  { value: "Sistemi di griglie geografiche", label: "Geographical grid systems" },
  { value: "Nomi geografici", label: "Geographical names" },
  { value: "Geologia", label: "Geology" },
  { value: "Habitat e biotopi", label: "Habitats and biotopes" },
  { value: "Salute umana e sicurezza", label: "Human health and safety" },
  { value: "Idrografia", label: "Hydrography" },
  { value: "Copertura del suolo", label: "Land cover" },
  { value: "Utilizzo del territorio", label: "Land use" },
  { value: "Elementi geografici meteorologici", label: "Meteorological geographical features" },
  { value: "Risorse minerarie", label: "Mineral resources" },
  { value: "Zone a rischio naturale", label: "Natural risk zones" },
  { value: "Elementi geografici oceanografici", label: "Oceanographic geographical features" },
  { value: "Orto immagini", label: "Orthoimagery" },
  { value: "Distribuzione della popolazione — demografia", label: "Population distribution - demography" },
  { value: "Produzione e impianti industriali", label: "Production and industrial facilities" },
  { value: "Siti protetti", label: "Protected sites" },
  { value: "Regioni marine", label: "Sea regions" },
  { value: "Suolo", label: "Soil" },
  { value: "Distribuzione delle specie", label: "Species distribution" },
  { value: "Unità statistiche", label: "Statistical units" },
  { value: "Reti di trasporto", label: "Transport networks" },
  { value: "Servizi di pubblica utilità e servizi amministrativi", label: "Utility and governmental services" },
];

/**
 * The INSPIRE short code of each theme (`hy` for Idrografia), as a link
 * writes it: shorter than the label and the same in every language. Read from
 * the INSPIRE registry (https://inspire.ec.europa.eu/theme/theme.it.json) on
 * 2026-10-04; every label matches a value of INSPIRE_THEMES.
 */
export const INSPIRE_THEME_CODES: Record<string, string> = {
  ac: "Condizioni atmosferiche",
  ad: "Indirizzi",
  af: "Impianti agricoli e di acquacoltura",
  am: "Zone sottoposte a gestione/limitazioni/regolamentazione e unità con obbligo di comunicare dati",
  au: "Unità amministrative",
  br: "Regioni biogeografiche",
  bu: "Edifici",
  cp: "Parcelle catastali",
  ef: "Impianti di monitoraggio ambientale",
  el: "Elevazione",
  er: "Risorse energetiche",
  ge: "Geologia",
  gg: "Sistemi di griglie geografiche",
  gn: "Nomi geografici",
  hb: "Habitat e biotopi",
  hh: "Salute umana e sicurezza",
  hy: "Idrografia",
  lc: "Copertura del suolo",
  lu: "Utilizzo del territorio",
  mf: "Elementi geografici meteorologici",
  mr: "Risorse minerarie",
  nz: "Zone a rischio naturale",
  of: "Elementi geografici oceanografici",
  oi: "Orto immagini",
  pd: "Distribuzione della popolazione — demografia",
  pf: "Produzione e impianti industriali",
  ps: "Siti protetti",
  rs: "Sistemi di coordinate",
  sd: "Distribuzione delle specie",
  so: "Suolo",
  sr: "Regioni marine",
  su: "Unità statistiche",
  tn: "Reti di trasporto",
  us: "Servizi di pubblica utilità e servizi amministrativi",
};

/**
 * How else a record may write each theme in `INSPIRETheme_s`, beside the
 * Italian label and the code: the field is not a controlled list. The English
 * name, then other spellings seen for that theme, from a scan of all 23,801
 * records on 2026-11-08 (#71). Written out on purpose: the panel's English
 * `label` is not always the catalogue's (hyphen against em dash for `pd`).
 */
export const INSPIRE_THEME_SPELLINGS: Record<string, string[]> = {
  ac: ["Atmospheric conditions"],
  ad: ["Addresses"],
  af: ["Agricultural and aquaculture facilities"],
  am: [
    "Area management/restriction/regulation zones and reporting units",
    "Zone sottoposte a gestione/limitazioni/regolamentazione\u00a0 e unità con obbligo di comunicare dati",
  ],
  au: ["Administrative units"],
  br: ["Bio-geographical regions"],
  bu: ["Buildings"],
  cp: ["Cadastral parcels"],
  ef: ["Environmental monitoring facilities"],
  el: ["Elevation"],
  er: ["Energy resources"],
  ge: ["Geology"],
  gg: ["Geographical grid systems"],
  gn: ["Geographical names"],
  hb: ["Habitats and biotopes"],
  hh: ["Human health and safety"],
  hy: ["Hydrography", "idrografia"],
  lc: ["Land cover"],
  lu: ["Land use"],
  mf: ["Meteorological geographical features"],
  mr: ["Mineral resources"],
  nz: ["Natural risk zones"],
  of: ["Oceanographic geographical features"],
  oi: ["Orthoimagery", "Ortoimmagini"],
  pd: ["Population distribution — demography", "Distribuzione della popolazione - demografia"],
  pf: ["Production and industrial facilities"],
  ps: ["Protected sites"],
  rs: ["Coordinate reference systems"],
  sd: ["Species distribution"],
  so: ["Soil"],
  sr: ["Sea regions"],
  su: ["Statistical units"],
  tn: ["Transport networks"],
  us: ["Utility and governmental services"],
};

/** INSPIRE spatial data service types (`apiso_ServiceType_s`). */
export const SERVICE_TYPES: Option[] = [
  { value: "view", label: "View (WMS, WMTS)" },
  { value: "download", label: "Download (WFS, ATOM)" },
  { value: "discovery", label: "Discovery (CSW)" },
  { value: "transformation", label: "Transformation" },
  { value: "invoke", label: "Invoke" },
  { value: "other", label: "Other" },
];

/** Fields the free text can be restricted to ("Ricerca tra" on the portal). */
export const SEARCH_FIELDS: Option[] = [
  { value: "", label: "Anywhere" },
  { value: "title", label: "Title" },
  { value: "description", label: "Abstract" },
  { value: "apiso_Lineage_txt", label: "Lineage" },
  { value: "apiso_AccessConstraints_s", label: "Use limitation" },
];

export const DATE_FIELDS: Option[] = [
  { value: "apiso_RevisionDate_dt", label: "Revision" },
  { value: "apiso_PublicationDate_dt", label: "Publication" },
  { value: "apiso_CreationDate_dt", label: "Creation" },
  { value: "sys_created_dt", label: "Added to catalogue" },
  { value: "apiso_Modified_dt", label: "Record modified" },
];

export const SORT_OPTIONS: Option[] = [
  { value: "", label: "Relevance" },
  { value: "title:asc", label: "Title A-Z" },
  { value: "title:desc", label: "Title Z-A" },
  { value: "apiso_Modified_dt:desc", label: "Metadata date, newest first" },
  { value: "apiso_Modified_dt:asc", label: "Metadata date, oldest first" },
];
