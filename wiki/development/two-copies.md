---
type: Playbook
title: The two copies of the plugin
description: How the plugin from the registry and the development copy live together in one GeoLibre, which one to use for which test, and the cycle from a change to a release.
tags: [development, tests, release, desktop, web]
status: stable
sources:
  - id: constants
    resource: ../../src/rndt/constants.ts
    title: Id, name and label of the two copies
  - id: vite
    resource: ../../vite.geolibre.config.ts
    title: Build of the development copy
  - id: log
    resource: ../../LOG.md
    title: LOG, 2026-10-03
---

To try a change in GeoLibre Desktop one copy is enough: [Installing in GeoLibre Desktop](installing-in-desktop.md), `npm run desktop:local`. The development copy below is for a comparison side by side; remove it afterwards, since both copies declare the same URL parameters and GeoLibre gives them to one only.

# Which is which

| | Plugin from the registry | Development copy |
|---|---|---|
| What it is | the released version everybody installs | the working tree, with what is not released yet |
| Where it comes from | **Settings > Manage Plugins**, from the registry | built here with `npm run build:geolibre:dev` |
| Id | `openrndt-geolibre` | `openrndt-geolibre-dev` |
| Name in the Plugins menu | RNDT catalogue | RNDT catalogue (dev) |
| Panel title and toolbar menu | RNDT | RNDT (dev) |
| Bundle folder | `geolibre-plugin/` | `geolibre-plugin-dev/`, not in git |
| CSS prefix | `ordt-` | `ordtdev-` |
| Updated by | Manage Plugins, after a release reaches the registry | a new build and install, at every change |

The code is the same. Only the id and the two names change, and with the id every name the plugin registers under: panel, toolbar menu, footprints layers, settings and error log in the browser's storage. So the two copies have separate settings.[^constants]

The CSS prefix changes too, classes and variables, in the script and in the stylesheet of the development build. GeoLibre injects a plugin's stylesheet in the whole page: with the same prefix the rules of the installed plugin from the registry applied to the development panel as well, and a style changed in the working tree could be undone by the released one. Seen on 2026-10-03: the border given to the ⋯ of a result card did not show in GeoLibre Desktop, where both copies were installed, and showed in the web version with the development copy alone.[^vite]

Two bundles with the same id cannot be installed together, one replaces the other: that is why the development copy has its own.

# Rules

- The plugin from the registry is installed and updated from Manage Plugins only, so it is what users get.
- Hand installs are the local copy, named "(local)", and the development copy, named "(dev)". Neither stays after the test.
- One copy turned on at a time. Both can stay installed.
- `geolibre-plugin/` holds the build with the real id, for releases; a development build never touches it.[^vite]

# The cycle

1. Change the code, run the tests: [Build and test](build-and-test.md).
2. `npm run desktop:local`, restart GeoLibre Desktop, turn on **RNDT catalogue (local)** and try the change; `npm run desktop:official` when done.
3. Release: [Release in the repository](release.md), then [Release in the registry](registry-release.md).
4. When the registry has the new version, update **RNDT catalogue** from Manage Plugins and try it once more there, as a user would.

# Install the development copy

`npm run install:geolibre:dev` builds and installs it, also from WSL for a GeoLibre on Windows. Then restart GeoLibre Desktop: plugins in that folder are read at startup. The other systems' folders: [Installing in GeoLibre Desktop](installing-in-desktop.md).

In the web version: serve `geolibre-plugin-dev/` from localhost and add the address of its `plugin.json`, as in [Testing in GeoLibre web](testing-in-geolibre-web.md).

# Which copy for which test

| To try | Copy |
|---|---|
| a change not released yet | local, or development for a comparison |
| the [search saved in a project](../reference/project-state.md), as users get it | registry |
| a link with [URL parameters](../reference/url-parameters.md) | either, with the other one not installed or the result read with care |
| a released version, before telling anybody | registry |

Two facts of GeoLibre 3.2.0's plugin manager are behind the table:[^log]

- The state a project saves is kept per plugin id. A project saved with the development copy does not bring its search back in the plugin from the registry, and the other way round.
- A URL parameter is handed to every installed plugin that declares it, and that plugin is turned on. The two copies declare the same `rndt` and `rndtBbox`, so with both installed a link turns on both.

# Tried

On 2026-10-03, in the web version, one project loading both copies: two entries in the Plugins menu, both on together, no error in Diagnostics. In GeoLibre Desktop 3.2.0 on Windows: the development copy in the plugins folder and the plugin installed from Manage Plugins both listed in the Plugins menu.[^log]

[^constants]: Id, name and label of the two copies
[^vite]: Build of the development copy
[^log]: LOG, 2026-10-03
