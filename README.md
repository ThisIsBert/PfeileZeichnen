# Leaflet Arrow Drawing Tool

This repository is a **no-build static web app**.

## Runtime path (exactly one)

Serve the repository root on any static host (for example GitHub Pages).
The runtime entrypoint is:

- `index.html` (which loads `index.js` as an ES module)

No bundling or build step is required.

## Deployment

Push static files directly to the default branch / Pages root. There is no compile phase.

## Runtime dependencies

Runtime CDN imports are pinned and documented in `DEPENDENCIES.md`.
The desktop interface is styled locally in `styles.css`; no runtime CSS generator is required.

## Desktop workspace

The map and the inspector have separate areas. Only the inspector's properties scroll; finish/cancel stay visible below the properties. Document tools are separate from arrow editing, in priority order: **GeoJSON exportieren**, **Projekt speichern & laden**, **Vorlagen**. All three use the same disclosure pattern; opening one closes the other. Their own scroll area keeps expanded tools from displacing the editing actions on short desktop windows. The idle inspector offers drawing and an accessible list of finished arrows. Selecting an arrow reveals its name and form. All five form sliders are shown together, followed by full-width shape-copy, duplicate and delete actions.

**dezente Karte** reduces the basemap's saturation without changing arrows or exports. Stützpunkte and Kurvengriffe each have a 28 px hit area. Focus a point with Tab and move it with the arrow keys (1 screen pixel, or 10 with Shift). Finished arrows can also be selected from the list or with Enter/Space on their map outline.

## Drawing and editing

- Click **Neuen Pfeil zeichnen**, then click the map for each anchor. There is no fixed anchor limit.
- Click **Pfeil fertigstellen** or press Enter to accept the arrow into the project. Save a project file separately to keep it for later. **Abbrechen** or Escape discards the current session.
- Click, hold and drag an unselected saved arrow to move it as a whole. A short click selects it.
- Select a saved arrow to edit its anchors and Bézier handles. Click the dashed curve or Shift-click the arrow to insert an anchor on the curve. You can also select an anchor and use **Punkt danach einfügen** to insert at the middle of the following segment.
- Select an anchor and press Delete or Backspace while the point or one of its handles has focus, or use **Stützpunkt löschen**. A saved arrow keeps at least two anchors.
- Drag either handle to adjust a symmetric pair. Use **Griffe für Ecke lösen** or Alt-click the anchor to move its handles independently. **Griffe symmetrisch koppeln** or another Alt-click restores symmetry. Corner anchors appear square.
- To copy a shape, select the target arrow (or draw a new one), click **Form von anderem Pfeil kopieren**, then click the source arrow. This copies all form parameters and their reference zoom while preserving the target anchors and name. Escape or **Kopieren der Form abbrechen** leaves the current editing session open.
- The outline uses tapered strips with round joins and a curved head. Overlaps are merged; loops retain holes.
- Preview, saved arrows, and GeoJSON share the same outline. Exports use Polygon (or MultiPolygon when necessary), with closed rings and preserved holes.

## Undo/redo and form values

**Rückgängig** / **Wiederholen** and Ctrl/Cmd+Z, Ctrl+Y or Ctrl/Cmd+Shift+Z restore up to 100 arrow actions in the current session. Drawing anchors, dragging an anchor/handle/arrow, name and form changes, eyedropper, copy, delete, finish and cancel are included. Each drag or slider gesture is one step. Map navigation and reference layers are independent of this arrow history.

Form controls use sliders without numeric fields or unit annotations. Dragging a slider or holding an adjustment key is one undo step. The original form settings and reference zoom remain stored internally, so reselecting, copying or sampling an arrow preserves its geometry and settings. Older width-only records remain supported.

If arrow geometry cannot be saved, the draft, name, form values and cancel baseline remain available. Fix the geometry, undo the last edit, or cancel explicitly. Copying or selecting another arrow cannot bypass a failed save.

## Project files

Use **Projekt speichern** to download `projekt.pfeile.json`, and **Projekt laden** to continue editing it later. A project includes saved arrows with all anchors, Bezier handles, names, original form values and reference zooms; the open drawing/editing session and its cancel baseline; template geometries, file names and visibility; and the map center and zoom. Even unfinished or geometrically invalid drafts can be saved without finishing them.

The header indicates unsaved arrow or template changes. Merely selecting an unchanged arrow or navigating the map does not mark the content dirty; returning to the saved content with Undo clears the indicator. Template visibility is included. A new draft is protected even before it has points. With unsaved changes, loading offers **Abbrechen**, **Ohne Speichern laden**, or **Speichern und laden**. Leaving the page also invokes the browser's unsaved-changes prompt.

Loading replaces the current project and starts a fresh undo/redo history. The entire file and saved arrow geometry are checked before changing the current state. Unsupported versions, malformed files, invalid geometry and files above 20 MB leave the current project intact. The file format is versioned independently of GeoJSON. Under **GeoJSON exportieren**, export all finished outlines as a FeatureCollection, download the current arrow as `pfeil.geojson`, or copy that same Feature to the clipboard. The current-arrow export includes edits and unfinished drafts with at least two anchors. Status messages appear in the inspector without blocking browser dialogs. No autosave or browser storage is used.

## GeoJSON templates

Use **Vorlage laden** in the collapsible **Vorlagen** section to load one or more local `.geojson` or `.json` files in WGS84. Geometry objects, Features, FeatureCollections and GeometryCollections are supported, including points, lines, polygons and multipart geometries.

Templates appear below the arrows, cannot be selected or moved, and let drawing clicks pass through. Toggle **Vorlage** in the layer control at the top left to hide or show them; **Entfernen** removes the loaded templates. Further imports add to the same layer. Invalid files leave the existing template unchanged. Templates are excluded from arrow exports. Loading a template fits the view to it unless an arrow is currently being edited.

## Tests

Run `npm ci` once, then `npm test` for geometry and GeoJSON regression tests.
These development dependencies are only for tests; serving the app still requires no build step.

## Static checks

Run static checks locally:

- `npm run lint`
- `npm run format:check`
- `npm run validate:imports`

## Editing path (exactly one)

Edit the root-level source files directly:

- `index.html`
- `styles.css`
- `index.js`
- `App.js`
- `components/ControlPanel.js`
- `constants.js`
- `types.js`
- `utils/geometry.js`

After editing, commit those files and deploy by serving the repository root.
