import { describe, expect, it, vi } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import { FootprintsLayer } from "../src/rndt/footprints-layer";
import type { ActiveMapTool } from "../src/rndt/host";

/** Tiny stand-in for a MapLibre map: layer order, sources, events. */
function fakeMap() {
  const order: string[] = ["background"];
  const layout = new Map<string, string>();
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  const handlers: Record<string, ((arg?: unknown) => void)[]> = {};
  const container = document.createElement("div");
  const canvasContainer = document.createElement("div");
  const canvas = { style: { cursor: "" } };
  const map = {
    order,
    on: (event: string, ...rest: unknown[]) => {
      const fn = rest.at(-1) as (arg?: unknown) => void;
      (handlers[event] ??= []).push(fn);
    },
    off: vi.fn(),
    fire: (event: string, arg?: unknown) => handlers[event]?.forEach((fn) => fn(arg)),
    getSource: (id: string) => sources.get(id),
    addSource: (id: string) => sources.set(id, { setData: vi.fn() }),
    removeSource: (id: string) => sources.delete(id),
    getLayer: (id: string) => (order.includes(id) ? { id } : undefined),
    addLayer: (layer: { id: string }) => order.push(layer.id),
    removeLayer: (id: string) => order.splice(order.indexOf(id), 1),
    moveLayer: vi.fn((id: string) => {
      order.splice(order.indexOf(id), 1);
      order.push(id);
    }),
    getLayersOrder: () => [...order],
    setFilter: vi.fn(),
    setLayoutProperty: vi.fn((id: string, _name: string, value: string) => void layout.set(id, value)),
    getLayoutProperty: (id: string) => layout.get(id),
    layout,
    getCanvas: () => canvas,
    getCanvasContainer: () => canvasContainer,
    getContainer: () => container,
    container,
    canvas,
    canvasContainer,
  };
  return map;
}

describe("FootprintsLayer", () => {
  it("moves the footprints back on top when a layer is added above them", () => {
    const map = fakeMap();
    const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
    layer.setData({ type: "FeatureCollection", features: [] });
    expect(map.order.slice(-4)).toEqual([
      "openrndt-geolibre-footprints-fill",
      "openrndt-geolibre-footprints-line",
      "openrndt-geolibre-footprints-hover",
      "openrndt-geolibre-footprints-selected",
    ]);
    // A new basemap arrives as a layer on top.
    map.order.push("google-satellite");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    map.fire("styledata");
    expect(map.order.at(-1)).toBe("openrndt-geolibre-footprints-selected");
    expect(map.order.at(-5)).toBe("google-satellite");
    vi.restoreAllMocks();
  });

  it("goes back on top of a layer added within a second of the last move, with no later event", () => {
    vi.useFakeTimers();
    try {
      const map = fakeMap();
      const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
      layer.setData({ type: "FeatureCollection", features: [] });
      // A new background: GeoLibre adds the project's layers back one by one.
      map.order.push("wms");
      map.fire("styledata");
      expect(map.order.at(-1)).toBe("openrndt-geolibre-footprints-selected");
      map.order.push("world-imagery");
      map.fire("styledata");
      expect(map.order.at(-1)).toBe("world-imagery");
      vi.advanceTimersByTime(1000);
      expect(map.order.at(-1)).toBe("openrndt-geolibre-footprints-selected");
      // Removed while a check is waiting: nothing moves afterwards.
      map.order.push("another");
      map.fire("styledata");
      const moves = map.moveLayer.mock.calls.length;
      layer.remove();
      vi.advanceTimersByTime(5000);
      expect(map.moveLayer.mock.calls.length).toBe(moves);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps hidden footprints hidden when the host turns the layers back on", () => {
    const map = fakeMap();
    const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
    layer.setData({ type: "FeatureCollection", features: [] });
    layer.setVisible(false);
    // GeoLibre does it when a project layer is hidden and shown again.
    for (const id of map.layout.keys()) map.layout.set(id, "visible");
    map.fire("styledata");
    expect([...map.layout.values()]).toEqual(["none", "none", "none", "none"]);
    // Nothing to set when nothing differs: no loop of `styledata` events.
    const calls = map.setLayoutProperty.mock.calls.length;
    map.fire("styledata");
    expect(map.setLayoutProperty.mock.calls).toHaveLength(calls);
  });

  it("re-adds source and layers after a style reset", () => {
    const map = fakeMap();
    const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
    layer.setData({ type: "FeatureCollection", features: [] });
    map.order.splice(0, map.order.length, "new-style-background");
    map.removeSource("openrndt-geolibre-footprints");
    map.fire("styledata");
    expect(map.getSource("openrndt-geolibre-footprints")).toBeDefined();
    expect(map.order).toContain("openrndt-geolibre-footprints-fill");
  });

  it("hides all footprints and shows them again, also those hidden one by one", () => {
    const map = fakeMap();
    const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
    layer.setData({ type: "FeatureCollection", features: [] });

    layer.setHidden("a", true);
    expect(layer.isHidden("a")).toBe(true);
    expect(map.setFilter).toHaveBeenLastCalledWith("openrndt-geolibre-footprints-selected", [
      "all",
      ["==", ["get", "id"], ""],
      ["!", ["in", ["get", "id"], ["literal", ["a"]]]],
    ]);

    layer.setVisible(false);
    expect(layer.isVisible()).toBe(false);
    expect(map.setLayoutProperty).toHaveBeenCalledWith("openrndt-geolibre-footprints-fill", "visibility", "none");

    layer.setVisible(true);
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(
      "openrndt-geolibre-footprints-selected",
      "visibility",
      "visible",
    );
    expect(layer.isHidden("a")).toBe(false);
  });

  it("keeps the global choice and resets single records on new data", () => {
    const map = fakeMap();
    const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
    layer.setData({ type: "FeatureCollection", features: [] });
    layer.setHidden("a", true);
    layer.setVisible(false);
    layer.setData({ type: "FeatureCollection", features: [] });
    expect(layer.isVisible()).toBe(false);
    expect(layer.isHidden("a")).toBe(false);
  });

  it("re-adds hidden layers hidden after a style reset", () => {
    const map = fakeMap();
    const added: { id: string; layout?: { visibility?: string } }[] = [];
    map.addLayer = (l: { id: string; layout?: { visibility?: string } }) => {
      added.push(l);
      return map.order.push(l.id);
    };
    const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined);
    layer.setData({ type: "FeatureCollection", features: [] });
    layer.setVisible(false);
    map.order.splice(0, map.order.length, "new-style-background");
    added.length = 0;
    map.fire("styledata");
    expect(added.map((l) => l.layout?.visibility)).toEqual(["none", "none", "none", "none"]);
  });

  describe("click on overlapping footprints", () => {
    const box = (id: string, title: string, [w, s, e, n]: number[]) => ({
      type: "Feature" as const,
      properties: { id, title },
      geometry: { type: "Polygon" as const, coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
    });
    const data = {
      type: "FeatureCollection" as const,
      features: [
        box("italy", "Italy", [6, 36, 19, 47]),
        box("sicily", "Sicily", [12, 36, 16, 39]),
        box("palermo", "Palermo", [13, 38, 13.5, 38.3]),
      ],
    };
    // Rendered features as MapLibre returns them: drawing order, a duplicate from another tile.
    const hit = (...ids: string[]) => ({
      point: { x: 10, y: 10 },
      features: ids.map((id) => ({ properties: { id, title: data.features.find((f) => f.properties.id === id)!.properties.title } })),
    });

    it("selects the only footprint under the cursor", () => {
      const map = fakeMap();
      const onSelect = vi.fn();
      new FootprintsLayer(map as unknown as MapLibreMap, onSelect).setData(data);
      map.fire("click", hit("italy", "italy"));
      expect(onSelect).toHaveBeenCalledWith("italy");
      expect(map.container.querySelector(".ordt-footprint-menu")).toBeNull();
    });

    it("lists several footprints smallest first and selects the chosen one", () => {
      const map = fakeMap();
      const onSelect = vi.fn();
      const onHover = vi.fn();
      new FootprintsLayer(map as unknown as MapLibreMap, onSelect, onHover).setData(data);
      map.fire("click", hit("italy", "sicily", "palermo", "italy"));
      expect(onSelect).not.toHaveBeenCalled();
      const items = Array.from(map.container.querySelectorAll<HTMLButtonElement>(".ordt-footprint-menu-item"));
      expect(items.map((i) => i.textContent)).toEqual(["Palermo", "Sicily", "Italy"]);
      expect(onHover).toHaveBeenLastCalledWith("palermo");
      items[1].dispatchEvent(new MouseEvent("mouseenter"));
      expect(onHover).toHaveBeenLastCalledWith("sicily");
      expect(map.setFilter).toHaveBeenLastCalledWith("openrndt-geolibre-footprints-hover", [
        "all",
        ["==", ["get", "id"], "sicily"],
        ["!", ["in", ["get", "id"], ["literal", []]]],
      ]);
      items[1].click();
      expect(onSelect).toHaveBeenCalledWith("sicily");
      expect(map.container.querySelector(".ordt-footprint-menu")).toBeNull();
    });

    it("closes the menu with Escape", () => {
      const map = fakeMap();
      new FootprintsLayer(map as unknown as MapLibreMap, () => undefined).setData(data);
      map.fire("click", hit("italy", "sicily"));
      expect(map.container.querySelector(".ordt-footprint-menu")).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(map.container.querySelector(".ordt-footprint-menu")).toBeNull();
    });

    it("keeps the tooltip inside the map, flipped to the left of a pointer near the right edge", () => {
      const map = fakeMap();
      Object.defineProperty(map.container, "clientWidth", { value: 800, configurable: true });
      Object.defineProperty(map.container, "clientHeight", { value: 600, configurable: true });
      const widths = [
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth"),
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight"),
      ];
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", { get: () => 100, configurable: true });
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { get: () => 20, configurable: true });
      try {
        new FootprintsLayer(map as unknown as MapLibreMap, () => undefined).setData(data);
        const tip = () => map.container.querySelector<HTMLElement>(".ordt-footprint-tooltip")!.style;
        map.fire("mousemove", { ...hit("palermo"), point: { x: 10, y: 10 } });
        expect([tip().left, tip().top]).toEqual(["22px", "22px"]);
        map.fire("mousemove", { ...hit("palermo"), point: { x: 750, y: 590 } });
        expect([tip().left, tip().top]).toEqual(["638px", "558px"]);
      } finally {
        Object.defineProperty(HTMLElement.prototype, "offsetWidth", widths[0]!);
        Object.defineProperty(HTMLElement.prototype, "offsetHeight", widths[1]!);
      }
    });

    it.each(["identify", "feature-selection", "geo-editor"] as const)(
      "answers neither click nor hover while GeoLibre's %s owns the map, and leaves its cursor alone",
      (active) => {
        const map = fakeMap();
        const onSelect = vi.fn();
        const onHover = vi.fn();
        let tool: ActiveMapTool = active;
        new FootprintsLayer(map as unknown as MapLibreMap, onSelect, onHover, { getActiveMapTool: () => tool }).setData(data);
        map.canvas.style.cursor = "crosshair";
        map.fire("mousemove", hit("italy", "palermo"));
        expect(onHover).not.toHaveBeenCalled();
        expect(map.container.querySelector(".ordt-footprint-tooltip")).toBeNull();
        map.fire("click", hit("italy"));
        map.fire("click", hit("italy", "sicily"));
        expect(onSelect).not.toHaveBeenCalled();
        expect(map.container.querySelector(".ordt-footprint-menu")).toBeNull();
        map.fire("mouseleave");
        expect(map.canvas.style.cursor).toBe("crosshair");

        // Tool off: footprints answer again.
        tool = null;
        map.fire("mousemove", hit("palermo"));
        expect(map.canvas.style.cursor).toBe("pointer");
        map.fire("click", hit("italy"));
        expect(onSelect).toHaveBeenCalledWith("italy");
      },
    );

    it("closes its menu and tooltip as soon as a map tool turns on, and unsubscribes on remove", () => {
      const map = fakeMap();
      let notify: (tool: ActiveMapTool) => void = () => undefined;
      const unsubscribe = vi.fn();
      const layer = new FootprintsLayer(map as unknown as MapLibreMap, () => undefined, () => undefined, {
        getActiveMapTool: () => null,
        onActiveMapToolChange: (callback) => {
          notify = callback;
          return unsubscribe;
        },
      });
      layer.setData(data);
      map.fire("click", hit("italy", "sicily"));
      expect(map.container.querySelector(".ordt-footprint-menu")).not.toBeNull();
      notify(null);
      expect(map.container.querySelector(".ordt-footprint-menu")).not.toBeNull();
      notify("identify");
      expect(map.container.querySelector(".ordt-footprint-menu")).toBeNull();
      map.fire("mousemove", hit("palermo"));
      expect(map.container.querySelector(".ordt-footprint-tooltip")).not.toBeNull();
      notify("geo-editor");
      expect(map.container.querySelector(".ordt-footprint-tooltip")).toBeNull();
      layer.remove();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("answers clicks on a host that says nothing about map tools", () => {
      const map = fakeMap();
      const onSelect = vi.fn();
      new FootprintsLayer(map as unknown as MapLibreMap, onSelect).setData(data);
      map.fire("click", hit("italy"));
      expect(onSelect).toHaveBeenCalledWith("italy");
    });

    it("shows the smallest title on hover and marks it", () => {
      const map = fakeMap();
      const onHover = vi.fn();
      new FootprintsLayer(map as unknown as MapLibreMap, () => undefined, onHover).setData(data);
      map.fire("mousemove", hit("italy", "palermo"));
      expect(onHover).toHaveBeenLastCalledWith("palermo");
      expect(map.container.querySelector(".ordt-footprint-tooltip")?.textContent).toBe("Palermo (+1, click to choose)");
      map.fire("mouseleave");
      expect(onHover).toHaveBeenLastCalledWith(null);
      expect(map.container.querySelector(".ordt-footprint-tooltip")).toBeNull();
    });
  });
});
