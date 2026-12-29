---
type: Playbook
title: Installing in GeoLibre Desktop
description: How to put a local build of the plugin in GeoLibre Desktop to try it there.
tags: [development, tests, desktop]
status: stable
sources:
  - id: readme
    resource: https://github.com/ondata/openrndt-geolibre/blob/f9c631c/README.md
    title: README before 2026-10-05, "Try it" and "Development"
---

# In place of the released plugin

To try a change before a release, with one plugin at a time (#78):

```bash
npm run desktop:local      # build, and use the local copy
npm run desktop:official   # remove it, back to the released plugin
```

Restart GeoLibre Desktop after each. The copy does not follow the source: after another change, run `desktop:local` and restart again. The local copy has the official id and is listed as **RNDT catalogue (local)**. The plugin installed from Manage Plugins stays installed: GeoLibre registers the plugins folder first and keeps the first of two plugins with the same id, so while the local copy is there Diagnostics has a warning, "Skipped external plugin archive … already loaded from …". That is expected. Links with `rndt…` parameters, settings and the search saved in a project go to the local copy.

Turn it on from the Plugins menu: GeoLibre Desktop 3.17.0 does not read the `assistant` field of a plugin in the folder, so an agent cannot turn it on ("Plugin unavailable for assistant activation"). Once it is on, its tools work as usual.

From WSL the commands use the plugins folder of the GeoLibre installed on Windows, when there is one. `GEOLIBRE_PLUGINS_DIR` sets another folder.

# By hand

1. `npm run build`.
2. Copy `geolibre-plugin/plugin.json` and `geolibre-plugin/dist/` into a folder named `openrndt-geolibre` inside GeoLibre's plugins folder.
3. Restart GeoLibre Desktop: plugins in that folder are read at startup.
4. **Plugins > RNDT catalogue**.

| System | Plugins folder |
|---|---|
| Windows | `%APPDATA%\org.geolibre.desktop\plugins\` |
| macOS | `~/Library/Application Support/org.geolibre.desktop/plugins/` |
| Linux | `~/.local/share/org.geolibre.desktop/plugins/` |

`npm run install:geolibre` does the build and the copy, in the same folder as the commands above.

# With the plugin from the registry installed

The local build takes the place of the plugin installed from Manage Plugins: the two have the same id. To see both side by side, install the development copy: [The two copies of the plugin](two-copies.md).

# Where to look when something fails

**Diagnostics**, bottom right in GeoLibre: errors of the map, of the network and of plugins, which can be copied as JSON.

# What a hand install changes

A plugin copied by hand has no address, so a project saved with it carries none: see [Share a search](../guides/share-a-search.md).
