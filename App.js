import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import React, { useState, useEffect, useRef, useCallback } from 'react';
import L from 'leaflet';
import { EditingState } from './types.js';
import ControlPanel from './components/ControlPanel.js';
import { DEFAULT_REAR_WIDTH_PX, DEFAULT_NECK_WIDTH_PX, DEFAULT_HEAD_WIDTH_PX, DEFAULT_HEAD_LENGTH_PX, anchorIcon, handleIcon } from './constants.js';
import { pointSubtract, pointAdd, pointMultiply, pointLength, normalize, perpendicular, getValidPointsAndLength, sampleCenterlineAtDistance, calculateArrowOutlinePolygons } from './app/geometry/index.js';
import { setupLeafletMap, teardownLeafletMap } from './app/map/lifecycle.js';
import { findClosestCurveLocation } from './app/map/interactions/click.js';
import { appendAnchor, getHandleMode, insertAnchorOnCurve, toggleAnchorHandleMode, updateAnchorHandle } from './app/map/interactions/handleUpdates.js';
import { getContainerPoint, getInitialProjectedPoints, translateAnchorsByDelta, bindSavedArrowInteractions } from './app/map/interactions/drag.js';
import { parseTemplateGeoJson } from './app/io/importGeoJson.js';
import { MAX_PROJECT_BYTES, parseProject, serializeProject } from './app/io/projectFile.js';
import { createProjectProjection } from './app/map/projectView.js';
import { createTemplateGeometryLayer } from './app/map/templateLayer.js';
import { generateGeoJsonForArrow } from './app/io/exportGeoJson.js';
import { canDeleteArrow as getCanDeleteArrow, canEditParameters as getCanEditParameters, canSaveAllGeoJson as getCanSaveAllGeoJson, isEditing } from './app/state/editingState.js';
import { fromArrowAnchorData, toArrowAnchorData } from './app/adapters/leafletArrowAdapter.js';
import { createArrowAnchorData, resolveArrowParameters, createArrowAnchorEntity, createArrowParameters, createPersistedArrow, createLatLngLiteral } from './app/types/arrowModel.js';
import { useEditorHistory } from './app/hooks/useEditorHistory.js';
import { createSavedArrowGroup, getSavedArrowData } from './app/map/savedArrows.js';
import { clampFormValue } from './app/types/shapeParameters.js';
import { getProjectContentSignature } from './app/state/projectChanges.js';
const App = () => {
    const mapContainerRef = useRef(null);
    const mapRef = useRef(null);
    const drawingLayerRef = useRef(null);
    const templateLayerRef = useRef(null);
    const templateDataRef = useRef([]);
    const [templateFileNames, setTemplateFileNames] = useState([]);
    const arrowLayerRef = useRef(null);
    const editingArrowLayerRef = useRef(null);
    const history = useEditorHistory();
    const [editorError, setEditorError] = useState('');
    const [notice, setNotice] = useState(null);
    const noticeSequenceRef = useRef(0);
    const notify = useCallback((message, tone = 'success') => {
        setNotice({ message, tone, id: ++noticeSequenceRef.current });
    }, []);
    const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
    const [projectFileName, setProjectFileName] = useState('');
    const savedProjectSignatureRef = useRef(null);
    const [mutedMap, setMutedMap] = useState(true);
    const [, setTemplateVisibilityVersion] = useState(0);
    const [mapZoom, setMapZoom] = useState(null);
    const isSceneDraggingRef = useRef(false);
    const ignoreDragClickRef = useRef(false);
    const suppressDragClick = useCallback(() => {
        // A browser click can follow mouseup when a dragged marker ends over
        // another element. It must not finish the editing session.
        ignoreDragClickRef.current = true;
        setTimeout(() => { ignoreDragClickRef.current = false; }, 0);
    }, []);
    const [editingState, setEditingState] = useState(EditingState.Idle);
    const [isPickingShape, setIsPickingShape] = useState(false);
    const shapePickerRef = useRef(isPickingShape);
    shapePickerRef.current = isPickingShape;
    const editingStateRef = useRef(editingState);
    editingStateRef.current = editingState;
    const [currentAnchors, setCurrentAnchors] = useState([]);
    const [selectedAnchorId, setSelectedAnchorId] = useState(null);
    const [selectedArrowGroup, setSelectedArrowGroup] = useState(null);
    const [currentShaftThicknessPx, setCurrentShaftThicknessPx] = useState(null);
    const [currentRearTaper, setCurrentRearTaper] = useState(null);
    const [currentFrontTaper, setCurrentFrontTaper] = useState(null);
    const [currentHeadWidthPx, setCurrentHeadWidthPx] = useState(null);
    const [currentHeadLengthPx, setCurrentHeadLengthPx] = useState(null);
    const [currentParamsBaseZoom, setCurrentParamsBaseZoom] = useState(null);
    const [currentArrowName, setCurrentArrowName] = useState('');
    const [arrowNameCounter, setArrowNameCounter] = useState(1);
    const [savedArrowsBackup, setSavedArrowsBackup] = useState([]);
    const [backupArrowNameCounter, setBackupArrowNameCounter] = useState(1);
    const isArrowDraggingRef = useRef(false);
    const arrowDragStartPointRef = useRef(null);
    const initialAnchorPointsRef = useRef([]);
    const initialHandle1PointsRef = useRef([]);
    const initialHandle2PointsRef = useRef([]);
    const handleSelectArrowRef = useRef(null);
    const bindSavedArrow = useCallback((shape, arrowGroup) => {
        bindSavedArrowInteractions(mapRef.current, shape, arrowGroup, {
            canDrag: () => editingStateRef.current === EditingState.Idle && !shapePickerRef.current,
            onClick: event => handleSelectArrowRef.current?.(arrowGroup, event.latlng),
            onDragStart: () => { isSceneDraggingRef.current = true; history.begin(); },
            onDragEnd: () => { isSceneDraggingRef.current = false; history.end(); },
        });
        shape.bindTooltip(() => {
            const label = document.createElement('span');
            label.textContent = arrowGroup.arrowName;
            return label;
        });
        shape.on('add', () => {
            const element = shape.getElement();
            element.setAttribute('tabindex', '0');
            element.setAttribute('role', 'button');
            element.setAttribute('aria-label', `${arrowGroup.arrowName} bearbeiten`);
            element.onkeydown = event => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                history.run(() => handleSelectArrowRef.current?.(arrowGroup));
            };
        });
    }, [history.begin, history.end, history.run]);
    const buildSavedArrow = useCallback(data => createSavedArrowGroup(mapRef.current, data, bindSavedArrow), [bindSavedArrow]);
    // Refs for Leaflet objects
    const anchorMarkersRef = useRef(new Map());
    const handle1MarkersRef = useRef(new Map());
    const handle2MarkersRef = useRef(new Map());
    const connector1LinesRef = useRef(new Map());
    const connector2LinesRef = useRef(new Map());
    const currentGeometryRef = useRef(null);
    const previousStationFramesRef = useRef({ rearN: null, neckN: null, tipN: null });
    const stationTangentContextsRef = useRef({
        rear: { lastMode: null, lastValidTangent: null, lastValidNormal: null },
        neck: { lastMode: null, lastValidTangent: null, lastValidNormal: null },
        tip: { lastMode: null, lastValidTangent: null, lastValidNormal: null },
    });
    const getAnchorsData = useCallback(() => toArrowAnchorData(currentAnchors), [currentAnchors]);
    const resetPreviousStationFrames = useCallback(() => {
        previousStationFramesRef.current = { rearN: null, neckN: null, tipN: null };
        stationTangentContextsRef.current = {
            rear: { lastMode: null, lastValidTangent: null, lastValidNormal: null },
            neck: { lastMode: null, lastValidTangent: null, lastValidNormal: null },
            tip: { lastMode: null, lastValidTangent: null, lastValidNormal: null },
        };
    }, []);
    const alignStationNormalWithPrevious = useCallback((nextNormal, previousNormal) => {
        if (!nextNormal || pointLength(nextNormal) < 1e-9) {
            return previousNormal ?? { x: 0, y: 1 };
        }
        if (!previousNormal) {
            return nextNormal;
        }
        return ((nextNormal.x * previousNormal.x) + (nextNormal.y * previousNormal.y)) < 0
            ? pointMultiply(nextNormal, -1)
            : nextNormal;
    }, []);
    const createGeometrySnapshot = useCallback((centerline, totalLength, headLengthPx) => {
        if (!centerline || totalLength <= 1e-6)
            return null;
        const clampedHeadLengthPx = Math.min(Math.max(0, headLengthPx), totalLength);
        const neckS = Math.max(0, totalLength - clampedHeadLengthPx);
        const tangentContexts = stationTangentContextsRef.current;
        const rearStation = sampleCenterlineAtDistance(centerline, 0, tangentContexts.rear);
        const neckStation = sampleCenterlineAtDistance(centerline, neckS, tangentContexts.neck);
        const tipStation = sampleCenterlineAtDistance(centerline, totalLength, tangentContexts.tip);
        if (!rearStation || !neckStation || !tipStation)
            return null;
        const previousNormals = previousStationFramesRef.current;
        const rearN = alignStationNormalWithPrevious(rearStation.normal, previousNormals.rearN);
        const neckN = alignStationNormalWithPrevious(neckStation.normal, previousNormals.neckN);
        const tipN = alignStationNormalWithPrevious(tipStation.normal, previousNormals.tipN);
        previousStationFramesRef.current = { rearN, neckN, tipN };
        return {
            centerline,
            totalLength,
            stations: {
                rear: { ...rearStation, normal: rearN },
                neck: { ...neckStation, normal: neckN },
                tip: { ...tipStation, normal: tipN },
                headLengthPx: clampedHeadLengthPx,
            },
        };
    }, [alignStationNormalWithPrevious]);
    const defaultRearTaper = DEFAULT_REAR_WIDTH_PX / DEFAULT_NECK_WIDTH_PX;
    const defaultFrontTaper = 1;
    const shaftThicknessPx = currentShaftThicknessPx ?? DEFAULT_NECK_WIDTH_PX;
    const rearTaper = currentRearTaper ?? defaultRearTaper;
    const frontTaper = currentFrontTaper ?? defaultFrontTaper;
    const rearWidthPx = Math.max(2, shaftThicknessPx * rearTaper);
    const neckWidthPx = Math.max(2, shaftThicknessPx * frontTaper);
    const ensureShapeDefaults = useCallback(() => {
        if (currentShaftThicknessPx !== null && currentRearTaper !== null && currentFrontTaper !== null && currentHeadWidthPx !== null && currentHeadLengthPx !== null) {
            return;
        }
        setCurrentShaftThicknessPx(currentShaftThicknessPx ?? DEFAULT_NECK_WIDTH_PX);
        setCurrentRearTaper(currentRearTaper ?? defaultRearTaper);
        setCurrentFrontTaper(currentFrontTaper ?? defaultFrontTaper);
        setCurrentHeadWidthPx(currentHeadWidthPx ?? DEFAULT_HEAD_WIDTH_PX);
        setCurrentHeadLengthPx(currentHeadLengthPx ?? DEFAULT_HEAD_LENGTH_PX);
        if (currentParamsBaseZoom === null && mapRef.current) {
            setCurrentParamsBaseZoom(mapRef.current.getZoom());
        }
    }, [currentShaftThicknessPx, currentRearTaper, currentFrontTaper, currentHeadWidthPx, currentHeadLengthPx, currentParamsBaseZoom, defaultRearTaper, defaultFrontTaper]);
    const resetCurrentPixelValues = useCallback(() => {
        setIsPickingShape(false);
        setCurrentShaftThicknessPx(null);
        setCurrentRearTaper(null);
        setCurrentFrontTaper(null);
        setCurrentHeadWidthPx(null);
        setCurrentHeadLengthPx(null);
        setCurrentParamsBaseZoom(null);
    }, []);
    const addAnchor = useCallback((latlng, location) => {
        const map = mapRef.current;
        if (!map || shapePickerRef.current) return;
        const id = Date.now().toString() + Math.random().toString();
        const anchors = location
            ? insertAnchorOnCurve(map, currentAnchors, location.index, location.t, id)
            : appendAnchor(map, currentAnchors, latlng, id);
        if (anchors === currentAnchors) return;
        history.run(() => {
            setCurrentAnchors(anchors);
            setSelectedAnchorId(id);
        });
    }, [currentAnchors, history.run]);
    const removeAnchor = useCallback(id => {
        if (shapePickerRef.current || isSceneDraggingRef.current || editingState === EditingState.Idle) return;
        if (editingState === EditingState.EditingSelected && currentAnchors.length <= 2) return;
        const index = currentAnchors.findIndex(anchor => anchor.id === id);
        if (index < 0) return;
        const remaining = currentAnchors.filter(anchor => anchor.id !== id);
        history.run(() => {
            setCurrentAnchors(remaining);
            setSelectedAnchorId(remaining[Math.min(index, remaining.length - 1)]?.id ?? null);
        });
    }, [currentAnchors, editingState, history.run]);
    const toggleAnchorMode = useCallback(id => {
        const map = mapRef.current;
        if (!map || shapePickerRef.current || isSceneDraggingRef.current) return;
        history.run(() => setCurrentAnchors(anchors => anchors.map(anchor =>
            anchor.id === id ? toggleAnchorHandleMode(map, anchor) : anchor)));
    }, [history.run]);
    const onArrowDrag = useCallback((e) => {
        const map = mapRef.current;
        if (!isArrowDraggingRef.current || !map || !arrowDragStartPointRef.current)
            return;
        const currentGeomPoint = getContainerPoint(map, e.originalEvent);
        const delta = pointSubtract(currentGeomPoint, arrowDragStartPointRef.current);
        if (!isSceneDraggingRef.current) {
            if (pointLength(delta) < 3) return;
            history.begin();
            isSceneDraggingRef.current = true;
            map.getContainer().style.cursor = 'grabbing';
        }
        setCurrentAnchors(prevAnchors => translateAnchorsByDelta(map, prevAnchors, delta, initialAnchorPointsRef.current, initialHandle1PointsRef.current, initialHandle2PointsRef.current));
    }, [history.begin]);
    const stopArrowDrag = useCallback(() => {
        const map = mapRef.current;
        if (!isArrowDraggingRef.current || !map)
            return;
        isArrowDraggingRef.current = false;
        if (isSceneDraggingRef.current) {
            suppressDragClick();
            isSceneDraggingRef.current = false;
            history.end();
        }
        document.removeEventListener('mouseup', stopArrowDrag);
        window.removeEventListener('blur', stopArrowDrag);
        map.off('mousemove', onArrowDrag);
        map.off('mouseup', stopArrowDrag);
        map.dragging.enable();
        map.getContainer().style.cursor = (editingState === EditingState.DrawingNew) ? "crosshair" : "default";
    }, [editingState, onArrowDrag, history.end, suppressDragClick]);
    const startArrowDrag = useCallback((e) => {
        const map = mapRef.current;
        if (!map || currentAnchors.length < 1 || editingState === EditingState.Idle)
            return;
        if (shapePickerRef.current || e.originalEvent?.shiftKey || e.originalEvent?.button !== 0)
            return;
        L.DomEvent.stopPropagation(e.originalEvent);
        L.DomEvent.preventDefault(e.originalEvent);
        isArrowDraggingRef.current = true;
        arrowDragStartPointRef.current = getContainerPoint(map, e.originalEvent);
        const initialPoints = getInitialProjectedPoints(map, currentAnchors);
        initialAnchorPointsRef.current = initialPoints.anchor;
        initialHandle1PointsRef.current = initialPoints.handle1;
        initialHandle2PointsRef.current = initialPoints.handle2;
        map.dragging.disable();
        map.on('mousemove', onArrowDrag);
        map.on('mouseup', stopArrowDrag);
        document.addEventListener('mouseup', stopArrowDrag);
        window.addEventListener('blur', stopArrowDrag);
    }, [currentAnchors, editingState, onArrowDrag, stopArrowDrag]);
    const updateCurveAndArrowPreview = useCallback(() => {
        const map = mapRef.current;
        const drawingLayer = drawingLayerRef.current;
        const editingArrowLyr = editingArrowLayerRef.current;
        if (!map || !drawingLayer || !editingArrowLyr)
            return;
        drawingLayer.eachLayer(layer => {
            if (layer.options?.isPreviewLine) {
                drawingLayer.removeLayer(layer);
            }
        });
        editingArrowLyr.clearLayers();
        const anchorsData = getAnchorsData();
        if (anchorsData.length < 2) {
            currentGeometryRef.current = null;
            resetPreviousStationFrames();
            return;
        }
        const { pts, totalLength, validCurveData, centerline } = getValidPointsAndLength(map, anchorsData);
        if (pts.length < 2) {
            currentGeometryRef.current = null;
            resetPreviousStationFrames();
            return;
        }
        const insertAtClick = event => {
            if (shapePickerRef.current || ignoreDragClickRef.current) return;
            const location = findClosestCurveLocation(map, event.latlng, centerline);
            if (location) addAnchor(null, location);
        };
        let insertionTarget;
        try {
            const latlngs = validCurveData.map(d => map.layerPointToLatLng(L.point(d.pt.x, d.pt.y)));
            if (latlngs.length >= 2) {
                const previewLine = L.polyline(latlngs, {
                    color: '#086672', dashArray: '5,5', weight: 1, interactive: false, isPreviewLine: true
                });
                insertionTarget = L.polyline(latlngs, {
                    opacity: 0, weight: 14, bubblingMouseEvents: false, isPreviewLine: true, className: 'anchor-insertion-target',
                }).on('click', insertAtClick);
                if (editingState === EditingState.EditingSelected) insertionTarget.on('mousedown', startArrowDrag);
                drawingLayer.addLayer(previewLine);
            }
        }
        catch (error) {
            console.error("Error drawing preview line:", error);
        }
        ensureShapeDefaults();
        const scale = currentParamsBaseZoom !== null ? map.getZoomScale(map.getZoom(), currentParamsBaseZoom) : 1;
        currentGeometryRef.current = createGeometrySnapshot(centerline, totalLength, (currentHeadLengthPx ?? DEFAULT_HEAD_LENGTH_PX) * scale);
        const scaledRearWidthPx = Math.max(0, rearWidthPx * scale);
        const scaledNeckWidthPx = Math.max(0, neckWidthPx * scale);
        const geometrySnapshot = currentGeometryRef.current;
        if (!geometrySnapshot)
            return;
        const headLengthPx = geometrySnapshot.stations.headLengthPx;
        const headWidthPx = Math.max(0, (currentHeadWidthPx ?? DEFAULT_HEAD_WIDTH_PX) * scale);
        const outlinePoints = calculateArrowOutlinePolygons(geometrySnapshot.centerline, scaledRearWidthPx, scaledNeckWidthPx, headWidthPx, headLengthPx);
        if (outlinePoints) {
            try {
                const outlineLatLngs = outlinePoints.map(polygon => polygon.map(ring => ring.map(p => map.layerPointToLatLng(L.point(p.x, p.y)))));
                if (outlineLatLngs.length > 0) {
                    const arrowPreviewShape = L.polygon(outlineLatLngs, {
                        color: '#086672', fillColor: '#087f8c', fillOpacity: 0.22, weight: 2, interactive: editingState === EditingState.EditingSelected, bubblingMouseEvents: false
                    });
                    arrowPreviewShape.on('mousedown', (ev) => {
                        L.DomEvent.stopPropagation(ev);
                        startArrowDrag(ev);
                    });
                    arrowPreviewShape.on('click', (ev) => {
                        L.DomEvent.stopPropagation(ev);
                        if (ev.originalEvent?.shiftKey) insertAtClick(ev);
                    });
                    editingArrowLyr.addLayer(arrowPreviewShape);
                }
            }
            catch (error) {
                console.error("Error creating arrow preview shape:", error);
            }
        }
        if (insertionTarget && !shapePickerRef.current) drawingLayer.addLayer(insertionTarget);
    }, [getAnchorsData, editingState, rearWidthPx, neckWidthPx, currentHeadLengthPx, currentHeadWidthPx, currentParamsBaseZoom, resetCurrentPixelValues, ensureShapeDefaults, startArrowDrag, createGeometrySnapshot, resetPreviousStationFrames, addAnchor, isPickingShape]);
    const handleGenericDragStart = useCallback((e) => {
        isSceneDraggingRef.current = true;
        history.begin();
        mapRef.current?.dragging.disable();
        if (e.originalEvent)
            L.DomEvent.stopPropagation(e.originalEvent);
    }, [history.begin]);
    const handleGenericDragEnd = useCallback((e) => {
        suppressDragClick();
        isSceneDraggingRef.current = false;
        history.end();
        mapRef.current?.dragging.enable();
        if (e.originalEvent)
            L.DomEvent.stopPropagation(e.originalEvent);
    }, [history.end, suppressDragClick]);
    const handleAnchorDrag = useCallback((e, anchorId) => {
        const map = mapRef.current;
        if (!map) return;
        const latlng = createLatLngLiteral(e.target.getLatLng());
        setCurrentAnchors(anchors => anchors.map(anchor => {
            if (anchor.id !== anchorId) return anchor;
            const delta = pointSubtract(map.project(latlng), map.project(anchor.latlng));
            const move = handle => {
                if (!handle) return null;
                const point = pointAdd(map.project(handle), delta);
                return createLatLngLiteral(map.unproject([point.x, point.y]));
            };
            return { ...anchor, latlng, handle1: move(anchor.handle1), handle2: move(anchor.handle2) };
        }));
    }, []);
    const handleHandleDrag = useCallback((e, anchorId, handleNum) => {
        const map = mapRef.current;
        if (!map) return;
        const latlng = e.target.getLatLng();
        setCurrentAnchors(anchors => anchors.map(anchor =>
            anchor.id === anchorId ? updateAnchorHandle(map, anchor, handleNum, latlng) : anchor));
    }, []);
    const clearBackupState = useCallback(() => {
        setSavedArrowsBackup([]);
        setBackupArrowNameCounter(1);
    }, []);
    const saveStateForCancel = useCallback(() => {
        const currentFinalizedArrows = [];
        arrowLayerRef.current?.eachLayer(layer => {
            const arrowGroup = layer;
            if (arrowGroup.savedAnchors && arrowGroup.arrowParameters) {
                currentFinalizedArrows.push(createPersistedArrow({
                    id: arrowGroup.arrowId,
                    savedAnchors: JSON.parse(JSON.stringify(arrowGroup.savedAnchors)),
                    arrowParameters: JSON.parse(JSON.stringify(arrowGroup.arrowParameters)),
                    arrowName: arrowGroup.arrowName,
                }));
            }
        });
        setSavedArrowsBackup(currentFinalizedArrows);
        setBackupArrowNameCounter(arrowNameCounter);
    }, [arrowNameCounter]);

    const finalizeCurrentArrow = useCallback(() => {
        const map = mapRef.current;
        const arrowLayer = arrowLayerRef.current;
        const group = buildSavedArrow({
            id: selectedArrowGroup?.arrowId,
            savedAnchors: getAnchorsData(),
            arrowParameters: createArrowParameters({
                shaftThicknessPx, rearTaper, frontTaper,
                headLengthPx: currentHeadLengthPx ?? DEFAULT_HEAD_LENGTH_PX,
                headWidthPx: currentHeadWidthPx ?? DEFAULT_HEAD_WIDTH_PX,
                baseZoom: currentParamsBaseZoom ?? map?.getZoom() ?? null,
            }),
            arrowName: currentArrowName.trim() || `Unbenannter Pfeil ${arrowNameCounter}`,
        });
        if (!group || !arrowLayer) {
            setEditorError('Der Pfeil konnte nicht fertiggestellt werden. Prüfe die Stützpunkte oder wähle Rückgängig. Deine Bearbeitung bleibt erhalten.');
            return null;
        }
        if (selectedArrowGroup) arrowLayer.removeLayer(selectedArrowGroup);
        arrowLayer.addLayer(group);
        setEditorError('');
        return group;
    }, [buildSavedArrow, selectedArrowGroup, getAnchorsData, shaftThicknessPx, rearTaper, frontTaper,
        currentHeadLengthPx, currentHeadWidthPx, currentParamsBaseZoom, currentArrowName, arrowNameCounter]);
    const applyArrowParameters = useCallback(parameters => {
        const params = resolveArrowParameters(parameters);
        setCurrentShaftThicknessPx(params.shaftThicknessPx);
        setCurrentRearTaper(params.rearTaper);
        setCurrentFrontTaper(params.frontTaper);
        setCurrentHeadLengthPx(params.headLengthPx);
        setCurrentHeadWidthPx(params.headWidthPx);
        setCurrentParamsBaseZoom(params.baseZoom ?? mapRef.current?.getZoom() ?? null);
    }, []);
    const handleSelectArrow = useCallback((arrowGroupToSelect, clickedLatLng = null) => {
        const map = mapRef.current;
        if (!map)
            return;
        if (shapePickerRef.current) {
            history.run(() => applyArrowParameters(arrowGroupToSelect.arrowParameters));
            setIsPickingShape(false);
            return;
        }
        if (editingState === EditingState.DrawingNew && clickedLatLng) {
            addAnchor(clickedLatLng, currentAnchors.length);
            return;
        }
        if (editingState !== EditingState.Idle) {
            if (editingState === EditingState.DrawingNew || editingState === EditingState.EditingSelected) {
                if (!finalizeCurrentArrow()) return;
            }
        }
        saveStateForCancel();
        setEditingState(EditingState.EditingSelected);
        arrowLayerRef.current?.removeLayer(arrowGroupToSelect);
        setSelectedArrowGroup(arrowGroupToSelect);
        const loadedAnchors = fromArrowAnchorData(arrowGroupToSelect.savedAnchors, '_load');
        setSelectedAnchorId(null);
        setCurrentAnchors(loadedAnchors);
        setCurrentArrowName(arrowGroupToSelect.arrowName);
        applyArrowParameters(arrowGroupToSelect.arrowParameters);
    }, [
        editingState, saveStateForCancel, finalizeCurrentArrow, addAnchor, currentAnchors.length, applyArrowParameters, history.run
    ]);
    useEffect(() => {
        handleSelectArrowRef.current = handleSelectArrow;
    }, [handleSelectArrow]);
    const restoreStateFromCancel = useCallback(() => {
        const groups = savedArrowsBackup.map(buildSavedArrow);
        if (groups.some(group => !group)) {
            setEditorError('Der vorherige Stand konnte nicht wiederhergestellt werden. Die Bearbeitung bleibt offen.');
            return false;
        }
        arrowLayerRef.current?.clearLayers();
        groups.forEach(group => arrowLayerRef.current?.addLayer(group));
        setArrowNameCounter(backupArrowNameCounter);
        clearBackupState();
        return true;
    }, [savedArrowsBackup, buildSavedArrow, backupArrowNameCounter, clearBackupState]);
    const handleConfirm = useCallback((incrementCounterAndUpdateBackup = true) => {
        const finalizedGroup = finalizeCurrentArrow();
        if (!finalizedGroup) return null;
        if (finalizedGroup && editingState === EditingState.DrawingNew && incrementCounterAndUpdateBackup) {
            setArrowNameCounter(prev => prev + 1);
        }
        setEditingState(EditingState.Idle);
        setCurrentAnchors([]);
        setSelectedArrowGroup(null);
        resetCurrentPixelValues();
        resetPreviousStationFrames();
        if (incrementCounterAndUpdateBackup) {
            clearBackupState();
        }
        return finalizedGroup;
    }, [finalizeCurrentArrow, editingState, resetCurrentPixelValues, clearBackupState, resetPreviousStationFrames]);
    const handleCancel = useCallback(() => {
        if (!restoreStateFromCancel()) return;
        setEditorError('');
        setEditingState(EditingState.Idle);
        setCurrentAnchors([]);
        setSelectedArrowGroup(null);
        resetCurrentPixelValues();
        resetPreviousStationFrames();
    }, [resetCurrentPixelValues, restoreStateFromCancel, resetPreviousStationFrames]);
    const endEditingSession = useCallback(() => {
        if (editingState === EditingState.Idle) {
            return;
        }
        if (currentAnchors.length >= 2) {
            if (handleConfirm(true)) notify('Pfeil fertiggestellt.');
            return;
        }
        setEditorError('Setze mindestens zwei unterschiedliche Stützpunkte, bevor du den Pfeil fertigstellst.');
    }, [editingState, currentAnchors.length, handleConfirm, notify]);
    const handleDrawArrow = useCallback(() => {
        if (editingState !== EditingState.Idle) {
            handleCancel();
        }
        saveStateForCancel();
        setEditingState(EditingState.DrawingNew);
        setCurrentAnchors([]);
        setSelectedArrowGroup(null);
        resetCurrentPixelValues();
        resetPreviousStationFrames();
        setCurrentArrowName(`Unbenannter Pfeil ${arrowNameCounter}`);
        setCurrentShaftThicknessPx(DEFAULT_NECK_WIDTH_PX);
        setCurrentRearTaper(defaultRearTaper);
        setCurrentFrontTaper(defaultFrontTaper);
        setCurrentHeadLengthPx(DEFAULT_HEAD_LENGTH_PX);
        setCurrentHeadWidthPx(DEFAULT_HEAD_WIDTH_PX);
        setCurrentParamsBaseZoom(mapRef.current?.getZoom() ?? null);
        setEditorError('');
    }, [editingState, arrowNameCounter, resetCurrentPixelValues, handleCancel, saveStateForCancel, resetPreviousStationFrames]);
    const handleCopyArrow = useCallback(() => {
        const map = mapRef.current;
        if (!map || editingState === EditingState.Idle || currentAnchors.length < 2)
            return;
        const currentAnchorsDataToCopy = getAnchorsData();
        const currentPixelParams = createArrowParameters({
            shaftThicknessPx, rearTaper, frontTaper,
            rearWidthPx: rearWidthPx,
            neckWidthPx: neckWidthPx,
            headLengthPx: currentHeadLengthPx,
            headWidthPx: currentHeadWidthPx,
            baseZoom: currentParamsBaseZoom,
        });
        const currentNameVal = currentArrowName;
        if (!handleConfirm(false)) return;
        setEditingState(EditingState.DrawingNew);
        setSelectedArrowGroup(null);
        const firstAnchorLatlngLiteral = currentAnchorsDataToCopy[0].latlng;
        const lastAnchorLatlngLiteral = currentAnchorsDataToCopy[currentAnchorsDataToCopy.length - 1].latlng;
        const firstPt = map.latLngToLayerPoint(L.latLng(firstAnchorLatlngLiteral.lat, firstAnchorLatlngLiteral.lng));
        const lastPt = map.latLngToLayerPoint(L.latLng(lastAnchorLatlngLiteral.lat, lastAnchorLatlngLiteral.lng));
        const vec = pointSubtract(lastPt, firstPt);
        const len = pointLength(vec);
        const offsetMagnitude = 20;
        let perpDir = { x: 0, y: 1 };
        if (len > 1e-6)
            perpDir = normalize(perpendicular(vec));
        const offset = pointMultiply(perpDir, offsetMagnitude);
        const initialPoints = getInitialProjectedPoints(map, currentAnchorsDataToCopy);
        const copiedAnchors = translateAnchorsByDelta(map, currentAnchorsDataToCopy, offset,
            initialPoints.anchor, initialPoints.handle1, initialPoints.handle2)
            .map((anchor, i) => createArrowAnchorEntity({
                ...anchor, id: Date.now().toString() + Math.random().toString() + `_copy_${i}`,
            }));
        setSelectedAnchorId(null);
        setCurrentAnchors(copiedAnchors);
        applyArrowParameters(currentPixelParams);
        setCurrentArrowName(`${currentNameVal} (Kopie)`);
    }, [editingState, currentAnchors.length, rearWidthPx, neckWidthPx, currentHeadLengthPx, currentHeadWidthPx, currentArrowName, currentParamsBaseZoom, getAnchorsData, handleConfirm, shaftThicknessPx, rearTaper, frontTaper, applyArrowParameters]);
    const handleDeleteSelectedArrow = useCallback(() => {
        if (editingState === EditingState.EditingSelected && selectedArrowGroup) {
            const updatedBackup = savedArrowsBackup.filter(arrow => arrow.id !== selectedArrowGroup.arrowId);
            setSavedArrowsBackup(updatedBackup);
            // Transition to idle state
            setEditingState(EditingState.Idle);
            setCurrentAnchors([]);
            setSelectedArrowGroup(null); // Crucial: this "deletes" the active editing arrow
            resetCurrentPixelValues();
            resetPreviousStationFrames();
            setCurrentArrowName('');
        }
    }, [editingState, selectedArrowGroup, resetCurrentPixelValues, savedArrowsBackup, resetPreviousStationFrames]);
    const handleShapeParamChange = useCallback((key, value) => {
        const numericValue = clampFormValue(key, value);
        if (numericValue === null) {
            return;
        }
        const clampedValue = Math.max(0, numericValue);
        if (key === 'shaftThickness') {
            setCurrentShaftThicknessPx(Math.max(2, clampedValue));
        }
        else if (key === 'headLength') {
            setCurrentHeadLengthPx(Math.max(2, clampedValue));
        }
        else if (key === 'headWidth') {
            setCurrentHeadWidthPx(Math.max(2, clampedValue));
        }
        else if (key === 'rearTaper') {
            setCurrentRearTaper(Math.max(0.2, Math.min(2.5, clampedValue)));
        }
        else if (key === 'frontTaper') {
            setCurrentFrontTaper(Math.max(0.2, Math.min(2.5, clampedValue)));
        }
    }, []);
    const generateGeoJsonForArrowForMap = useCallback((anchorsData, params, name) => {
        const map = mapRef.current;
        if (!map)
            return null;
        return generateGeoJsonForArrow(map, anchorsData, params, name);
    }, []);
    const generateCurrentGeoJson = useCallback(() => {
        if (editingState === EditingState.Idle || currentAnchors.length < 2)
            return;
        const rearWidthPx = Math.max(2, shaftThicknessPx * rearTaper);
        const neckWidthPx = Math.max(2, shaftThicknessPx * frontTaper);
        const headLengthPx = currentHeadLengthPx ?? DEFAULT_HEAD_LENGTH_PX;
        const headWidthPx = currentHeadWidthPx ?? DEFAULT_HEAD_WIDTH_PX;
        return generateGeoJsonForArrowForMap(getAnchorsData(), createArrowParameters({
            rearWidthPx,
            neckWidthPx,
            headLengthPx,
            headWidthPx,
            baseZoom: currentParamsBaseZoom ?? (mapRef.current ? mapRef.current.getZoom() : 0)
        }), currentArrowName);
    }, [editingState, currentAnchors.length, getAnchorsData, shaftThicknessPx, rearTaper, frontTaper, currentHeadLengthPx, currentHeadWidthPx, currentArrowName, currentParamsBaseZoom, generateGeoJsonForArrowForMap]);
    const handleSaveGeoJson = useCallback(() => {
        const feature = generateCurrentGeoJson();
        if (!feature) {
            notify('GeoJSON konnte nicht erstellt werden. Prüfe die Stützpunkte des Pfeils.', 'error');
            return;
        }
        const blob = new Blob([JSON.stringify(feature, null, 2)], { type: 'application/geo+json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'pfeil.geojson';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        notify('Ausgewählter Pfeil als GeoJSON exportiert.');
    }, [generateCurrentGeoJson, notify]);
    const handleCopyGeoJson = useCallback(async () => {
        const feature = generateCurrentGeoJson();
        if (feature) {
            const jsonString = JSON.stringify(feature, null, 2);
            try {
                if (!navigator.clipboard) throw new Error('Clipboard unavailable');
                await navigator.clipboard.writeText(jsonString);
                notify('GeoJSON in die Zwischenablage kopiert.');
            } catch {
                notify('Kopieren war nicht möglich. Prüfe die Zwischenablage-Berechtigung deines Browsers.', 'error');
            }
        }
        else {
            notify('GeoJSON konnte nicht erstellt werden. Prüfe die Stützpunkte des Pfeils.', 'error');
        }
    }, [generateCurrentGeoJson, notify]);
    const handleSaveAllGeoJson = useCallback(() => {
        if (editingState !== EditingState.Idle && currentAnchors.length > 0) {
            notify('Stelle die Bearbeitung des ausgewählten Pfeils fertig oder brich sie ab, bevor du alle Pfeile exportierst.', 'error');
            return;
        }
        const features = [];
        arrowLayerRef.current?.eachLayer(layer => {
            const arrowGroup = layer;
            if (arrowGroup.savedAnchors && arrowGroup.arrowParameters) {
                const anchorsForGeoJson = arrowGroup.savedAnchors.map((sa) => createArrowAnchorData(sa));
                const feature = generateGeoJsonForArrowForMap(anchorsForGeoJson, arrowGroup.arrowParameters, arrowGroup.arrowName);
                if (feature)
                    features.push(feature);
            }
        });
        if (features.length === 0) {
            notify('Es sind noch keine fertigen Pfeile zum Exportieren vorhanden.', 'error');
            return;
        }
        const featureCollection = { type: "FeatureCollection", features };
        const jsonString = JSON.stringify(featureCollection, null, 2);
        const blob = new Blob([jsonString], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = "pfeile.geojson";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        notify(`${features.length} ${features.length === 1 ? 'Pfeil' : 'Pfeile'} als GeoJSON exportiert.`);
    }, [editingState, currentAnchors.length, generateGeoJsonForArrowForMap, notify]);
    const handleLoadTemplate = useCallback(async files => {
        // Prepare the whole batch off the map; an invalid file changes nothing.
        const layers = await Promise.all(files.map(async file => {
            try {
                const data = parseTemplateGeoJson(await file.text());
                return { data, layer: createTemplateGeometryLayer(data), name: file.name };
            } catch (error) {
                throw new Error(`${file.name}: ${error.message}`);
            }
        }));
        const map = mapRef.current;
        const templateLayer = templateLayerRef.current;
        if (!map || !templateLayer) throw new Error('Die Karte ist noch nicht bereit.');
        layers.forEach(item => templateLayer.addLayer(item.layer));
        templateDataRef.current.push(...layers.map(item => item.data));
        setTemplateFileNames(previous => [...previous, ...layers.map(item => item.name)]);
        map.addLayer(templateLayer);
        const bounds = templateLayer.getBounds();
        if (bounds.isValid() && editingStateRef.current === EditingState.Idle) {
            map.fitBounds(bounds, {
                paddingTopLeft: [24, 24],
                paddingBottomRight: [24, 24],
                maxZoom: 16,
            });
        }
    }, []);
    const handleClearTemplate = useCallback(() => {
        templateLayerRef.current?.clearLayers();
        templateDataRef.current = [];
        setTemplateFileNames([]);
    }, []);
    const captureProjectSignature = useCallback(() => getProjectContentSignature(history.captureRef.current(), {
        data: { type: 'FeatureCollection', features: templateDataRef.current.flatMap(data => data.features) },
        visible: mapRef.current?.hasLayer(templateLayerRef.current) ?? true,
        fileNames: templateFileNames,
    }), [history.captureRef, templateFileNames]);
    const handleSaveProject = useCallback(() => {
        const map = mapRef.current;
        if (!map || isSceneDraggingRef.current) throw new Error('Die Karte ist noch nicht bereit.');
        const json = serializeProject(history.captureRef.current(), {
            center: createLatLngLiteral(map.getCenter()), zoom: map.getZoom(),
        }, {
            data: { type: 'FeatureCollection', features: templateDataRef.current.flatMap(data => data.features) },
            visible: map.hasLayer(templateLayerRef.current), fileNames: templateFileNames,
        });
        const blob = new Blob([json], { type: 'application/json' });
        if (blob.size > MAX_PROJECT_BYTES) throw new Error('Die Projektdatei überschreitet die Grenze von 20 MB.');
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = projectFileName || 'projekt.pfeile.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        savedProjectSignatureRef.current = captureProjectSignature();
        setHasUnsavedChanges(false);
        setProjectFileName(projectFileName || 'projekt.pfeile.json');
    }, [history.captureRef, templateFileNames, projectFileName, captureProjectSignature]);
    const handleLoadProject = useCallback(async file => {
        if (file.size > MAX_PROJECT_BYTES) throw new Error('Die Projektdatei darf höchstens 20 MB groß sein.');
        const project = parseProject(await file.text());
        const map = mapRef.current;
        const templateLayer = templateLayerRef.current;
        if (!map || !templateLayer || isSceneDraggingRef.current) throw new Error('Die Karte ist noch nicht bereit.');
        // Rebuild at each arrow's reference zoom, even if the saved view is zoomed
        // far out. Pixel rounding at low zoom must not collapse small arrows.
        const buildProjectArrow = data => createSavedArrowGroup(createProjectProjection(map, {
            center: project.view.center, zoom: data.arrowParameters.baseZoom,
        }), data, bindSavedArrow);
        const template = project.template.data.features.length ? createTemplateGeometryLayer(project.template.data) : null;
        if (project.editor.backup.some(data => !buildProjectArrow(data))) {
            throw new Error('Die Projektdatei enthält einen ungültigen Pfeil im Abbruchstand. Der aktuelle Stand bleibt erhalten.');
        }
        if (!history.restoreRef.current(project.editor, buildProjectArrow)) {
            throw new Error('Die Pfeilgeometrie konnte nicht geladen werden. Der aktuelle Stand bleibt erhalten.');
        }
        templateLayer.clearLayers();
        if (template) templateLayer.addLayer(template);
        if (project.template.visible) map.addLayer(templateLayer);
        else map.removeLayer(templateLayer);
        templateDataRef.current = template ? [project.template.data] : [];
        setTemplateFileNames(project.template.fileNames);
        map.stop();
        map.setView(project.view.center, project.view.zoom, { animate: false });
        history.reset();
        savedProjectSignatureRef.current = getProjectContentSignature(project.editor, project.template);
        setHasUnsavedChanges(false);
        setProjectFileName(file.name);
    }, [history.restoreRef, history.reset, bindSavedArrow]);
    // Effects
    useEffect(() => {
        if (!mapContainerRef.current || mapRef.current)
            return;
        const { map, drawingLayer, arrowLayer, editingArrowLayer, templateLayer } = setupLeafletMap(mapContainerRef.current);
        mapRef.current = map;
        setMapZoom(map.getZoom());
        map.on('zoomend', () => setMapZoom(map.getZoom()));
        map.on('overlayadd overlayremove', () => setTemplateVisibilityVersion(version => version + 1));
        templateLayerRef.current = templateLayer;
        drawingLayerRef.current = drawingLayer;
        arrowLayerRef.current = arrowLayer;
        editingArrowLayerRef.current = editingArrowLayer;
        return () => {
            teardownLeafletMap(map);
            mapRef.current = null;
            templateLayerRef.current = null;
        };
    }, []);
    useEffect(() => {
        const map = mapRef.current;
        if (!map)
            return;
        const onMapClickHandler = (e) => {
            if (shapePickerRef.current || ignoreDragClickRef.current) return;
            if ((editingState === EditingState.DrawingNew || editingState === EditingState.EditingSelected) && !isArrowDraggingRef.current) {
                if (editingState === EditingState.DrawingNew) {
                    addAnchor(e.latlng);
                    return;
                }
                history.run(endEditingSession);
            }
        };
        if (editingState === EditingState.DrawingNew || editingState === EditingState.EditingSelected) {
            map.on('click', onMapClickHandler);
            map.getContainer().style.cursor = (isPickingShape || editingState === EditingState.DrawingNew) ? 'crosshair' : 'default';
        }
        else {
            map.off('click', onMapClickHandler);
            map.getContainer().style.cursor = (editingState === EditingState.EditingSelected) ? 'default' : '';
        }
        return () => { map.off('click', onMapClickHandler); };
    }, [editingState, currentAnchors.length, addAnchor, endEditingSession, isPickingShape, history.run]);
    useEffect(() => {
        const onWindowKeyDown = (event) => {
            if (event.target.closest?.('dialog[open]')) return;
            const editingField = event.target.closest?.('input:not([type=range]):not([type=checkbox]):not([type=file]), textarea, [contenteditable="true"]');
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !editingField) {
                const key = event.key.toLowerCase();
                if (key === 'z' || key === 'y') {
                    event.preventDefault();
                    if (!isSceneDraggingRef.current) {
                        if (key === 'y' || event.shiftKey) history.redo();
                        else history.undo();
                    }
                    return;
                }
            }
            if (isPickingShape) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    setIsPickingShape(false);
                }
                return;
            }
            if (editingState === EditingState.Idle)
                return;
            if (event.key === 'Escape') {
                event.preventDefault();
                history.run(handleCancel);
            }
            else if (event.key === 'Enter' && !event.target.closest?.('input, textarea, select, button, summary, [contenteditable="true"]')) {
                event.preventDefault();
                history.run(endEditingSession);
            }
        };
        window.addEventListener('keydown', onWindowKeyDown);
        return () => {
            window.removeEventListener('keydown', onWindowKeyDown);
        };
    }, [editingState, endEditingSession, handleCancel, isPickingShape, history.run, history.undo, history.redo]);
   useEffect(() => {
       if (editingState === EditingState.DrawingNew || editingState === EditingState.EditingSelected) {
           updateCurveAndArrowPreview();
       }
       else {
           currentGeometryRef.current = null;
           resetPreviousStationFrames();
           drawingLayerRef.current?.eachLayer(layer => {
               if (layer.options?.isPreviewLine)
                   drawingLayerRef.current?.removeLayer(layer);
           });
           editingArrowLayerRef.current?.clearLayers();
       }
    }, [currentAnchors, DEFAULT_HEAD_LENGTH_PX, DEFAULT_HEAD_WIDTH_PX, currentHeadLengthPx, currentHeadWidthPx, editingState, updateCurveAndArrowPreview, resetPreviousStationFrames]);

    useEffect(() => {
        if (currentAnchors.length < 2) {
            resetPreviousStationFrames();
        }
    }, [currentAnchors.length, resetPreviousStationFrames]);


    // Effect for managing anchor/handle markers and connector lines
    useEffect(() => {
        const map = mapRef.current;
        const drawingLayer = drawingLayerRef.current;
        if (!map || !drawingLayer)
            return;
        if (editingState !== EditingState.DrawingNew && editingState !== EditingState.EditingSelected) {
            // If not actively editing/drawing, clear all managed markers/lines from the drawingLayer
            anchorMarkersRef.current.forEach(marker => drawingLayer.removeLayer(marker));
            anchorMarkersRef.current.clear();
            handle1MarkersRef.current.forEach(marker => drawingLayer.removeLayer(marker));
            handle1MarkersRef.current.clear();
            handle2MarkersRef.current.forEach(marker => drawingLayer.removeLayer(marker));
            handle2MarkersRef.current.clear();
            connector1LinesRef.current.forEach(line => drawingLayer.removeLayer(line));
            connector1LinesRef.current.clear();
            connector2LinesRef.current.forEach(line => drawingLayer.removeLayer(line));
            connector2LinesRef.current.clear();
            return;
        }
        const currentAnchorIds = new Set(currentAnchors.map(a => a.id));
        const configureMarker = (marker, anchor, label, onMove, isAnchor = false) => {
            const element = marker.getElement();
            element.setAttribute('aria-label', label);
            element.setAttribute('aria-describedby', 'pointKeyboardHint');
            element.title = label;
            const select = () => {
                if (!shapePickerRef.current) setSelectedAnchorId(anchor.id);
            };
            element.onfocus = select;
            element.onclick = event => {
                if (shapePickerRef.current) return;
                element.focus({ preventScroll: true });
                select();
                if (isAnchor && event.altKey) toggleAnchorMode(anchor.id);
            };
            if (isAnchor) {
                element.setAttribute('role', 'button');
                element.setAttribute('aria-pressed', String(anchor.id === selectedAnchorId));
                element.dataset.handleMode = getHandleMode(map, anchor);
            }
            element.onkeydown = event => {
                if (shapePickerRef.current) return;
                if (event.key === 'Delete' || event.key === 'Backspace') {
                    event.preventDefault();
                    event.stopPropagation();
                    const canRemove = editingState === EditingState.DrawingNew || currentAnchors.length > 2;
                    if (canRemove) {
                        const index = currentAnchors.indexOf(anchor);
                        const next = currentAnchors[index + 1] ?? currentAnchors[index - 1];
                        const focusTarget = anchorMarkersRef.current.get(next?.id)?.getElement() ?? map.getContainer();
                        focusTarget.focus({ preventScroll: true });
                        removeAnchor(anchor.id);
                    }
                    return;
                }
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    select();
                    return;
                }
                const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
                if (!direction) return;
                event.preventDefault();
                event.stopPropagation();
                const distance = event.shiftKey ? 10 : 1;
                const point = map.latLngToLayerPoint(marker.getLatLng());
                history.run(() => {
                    marker.setLatLng(map.layerPointToLatLng(L.point(point.x + direction[0] * distance, point.y + direction[1] * distance)));
                    onMove({ target: marker });
                });
            };
        };
        // Cleanup phase for all types of markers and lines
        [anchorMarkersRef, handle1MarkersRef, handle2MarkersRef, connector1LinesRef, connector2LinesRef].forEach(ref => {
            ref.current.forEach((layer, id) => {
                if (!currentAnchorIds.has(id)) {
                    drawingLayer.removeLayer(layer);
                    ref.current.delete(id);
                }
            });
        });
        // Special cleanup for handles/connectors if anchor exists but handle doesn't
        currentAnchors.forEach(anchor => {
            if (!anchor.handle1) {
                const h1Marker = handle1MarkersRef.current.get(anchor.id);
                if (h1Marker) {
                    drawingLayer.removeLayer(h1Marker);
                    handle1MarkersRef.current.delete(anchor.id);
                }
                const c1Line = connector1LinesRef.current.get(anchor.id);
                if (c1Line) {
                    drawingLayer.removeLayer(c1Line);
                    connector1LinesRef.current.delete(anchor.id);
                }
            }
            if (!anchor.handle2) {
                const h2Marker = handle2MarkersRef.current.get(anchor.id);
                if (h2Marker) {
                    drawingLayer.removeLayer(h2Marker);
                    handle2MarkersRef.current.delete(anchor.id);
                }
                const c2Line = connector2LinesRef.current.get(anchor.id);
                if (c2Line) {
                    drawingLayer.removeLayer(c2Line);
                    connector2LinesRef.current.delete(anchor.id);
                }
            }
        });
        currentAnchors.forEach((anchor, anchorIndex) => {
            const anchorLatLng = L.latLng(anchor.latlng.lat, anchor.latlng.lng);
            // Anchor Marker
            let existingAnchorMarker = anchorMarkersRef.current.get(anchor.id);
            if (existingAnchorMarker) {
                if (!existingAnchorMarker.getLatLng().equals(anchorLatLng)) {
                    existingAnchorMarker.setLatLng(anchorLatLng);
                }
            }
            else {
                existingAnchorMarker = L.marker(anchorLatLng, { icon: anchorIcon, draggable: true, zIndexOffset: 1000 })
                    .addTo(drawingLayer);
                existingAnchorMarker.on('dragstart', handleGenericDragStart);
                existingAnchorMarker.on('drag', (e) => handleAnchorDrag(e, anchor.id));
                existingAnchorMarker.on('dragend', handleGenericDragEnd);
                existingAnchorMarker.on('click', (e) => {
                    L.DomEvent.stopPropagation(e);
                });
                anchorMarkersRef.current.set(anchor.id, existingAnchorMarker);
            }
            configureMarker(existingAnchorMarker, anchor, `Stützpunkt ${anchorIndex + 1}`, event => handleAnchorDrag(event, anchor.id), true);
            // Handle 1 & Connector 1
            if (anchor.handle1 && anchorIndex > 0) {
                const handle1LatLng = L.latLng(anchor.handle1.lat, anchor.handle1.lng);
                let h1Marker = handle1MarkersRef.current.get(anchor.id);
                if (h1Marker) {
                    if (!h1Marker.getLatLng().equals(handle1LatLng))
                        h1Marker.setLatLng(handle1LatLng);
                }
                else {
                    h1Marker = L.marker(handle1LatLng, { icon: handleIcon, draggable: true, zIndexOffset: 900 }).addTo(drawingLayer);
                    h1Marker.on('dragstart', handleGenericDragStart);
                    h1Marker.on('drag', (e) => handleHandleDrag(e, anchor.id, 1));
                    h1Marker.on('dragend', handleGenericDragEnd);
                    h1Marker.on('click', L.DomEvent.stopPropagation);
                    handle1MarkersRef.current.set(anchor.id, h1Marker);
                }
                configureMarker(h1Marker, anchor, `Eingehender Kurvengriff von Stützpunkt ${anchorIndex + 1}`, event => handleHandleDrag(event, anchor.id, 1));
                let c1Line = connector1LinesRef.current.get(anchor.id);
                const c1LatLngs = [anchorLatLng, handle1LatLng];
                if (c1Line) {
                    c1Line.setLatLngs(c1LatLngs);
                }
                else {
                    c1Line = L.polyline(c1LatLngs, { color: 'gray', dashArray: '2,2', weight: 1, interactive: false }).addTo(drawingLayer);
                    connector1LinesRef.current.set(anchor.id, c1Line);
                }
            }
            else { // Cleanup if handle1 should not exist
                const oldH1Marker = handle1MarkersRef.current.get(anchor.id);
                if (oldH1Marker) {
                    drawingLayer.removeLayer(oldH1Marker);
                    handle1MarkersRef.current.delete(anchor.id);
                }
                const oldC1Line = connector1LinesRef.current.get(anchor.id);
                if (oldC1Line) {
                    drawingLayer.removeLayer(oldC1Line);
                    connector1LinesRef.current.delete(anchor.id);
                }
            }
            // Handle 2 & Connector 2
            if (anchor.handle2 && anchorIndex < currentAnchors.length - 1) {
                const handle2LatLng = L.latLng(anchor.handle2.lat, anchor.handle2.lng);
                let h2Marker = handle2MarkersRef.current.get(anchor.id);
                if (h2Marker) {
                    if (!h2Marker.getLatLng().equals(handle2LatLng))
                        h2Marker.setLatLng(handle2LatLng);
                }
                else {
                    h2Marker = L.marker(handle2LatLng, { icon: handleIcon, draggable: true, zIndexOffset: 900 }).addTo(drawingLayer);
                    h2Marker.on('dragstart', handleGenericDragStart);
                    h2Marker.on('drag', (e) => handleHandleDrag(e, anchor.id, 2));
                    h2Marker.on('dragend', handleGenericDragEnd);
                    h2Marker.on('click', L.DomEvent.stopPropagation);
                    handle2MarkersRef.current.set(anchor.id, h2Marker);
                }
                configureMarker(h2Marker, anchor, `Ausgehender Kurvengriff von Stützpunkt ${anchorIndex + 1}`, event => handleHandleDrag(event, anchor.id, 2));
                let c2Line = connector2LinesRef.current.get(anchor.id);
                const c2LatLngs = [anchorLatLng, handle2LatLng];
                if (c2Line) {
                    c2Line.setLatLngs(c2LatLngs);
                }
                else {
                    c2Line = L.polyline(c2LatLngs, { color: 'gray', dashArray: '2,2', weight: 1, interactive: false }).addTo(drawingLayer);
                    connector2LinesRef.current.set(anchor.id, c2Line);
                }
            }
            else { // Cleanup if handle2 should not exist
                const oldH2Marker = handle2MarkersRef.current.get(anchor.id);
                if (oldH2Marker) {
                    drawingLayer.removeLayer(oldH2Marker);
                    handle2MarkersRef.current.delete(anchor.id);
                }
                const oldC2Line = connector2LinesRef.current.get(anchor.id);
                if (oldC2Line) {
                    drawingLayer.removeLayer(oldC2Line);
                    connector2LinesRef.current.delete(anchor.id);
                }
            }
        });
    }, [currentAnchors, editingState, selectedAnchorId, handleAnchorDrag, handleGenericDragStart, handleHandleDrag, handleGenericDragEnd, removeAnchor, toggleAnchorMode, history.run]);
    useEffect(() => {
        // Sampling a source must not drag a target anchor or Bezier handle.
        [anchorMarkersRef, handle1MarkersRef, handle2MarkersRef].forEach(ref => {
            ref.current.forEach(marker => {
                if (isPickingShape) marker.dragging.disable();
                else marker.dragging.enable();
                const element = marker.getElement();
                if (element) {
                    element.style.pointerEvents = isPickingShape ? 'none' : '';
                    element.setAttribute('tabindex', isPickingShape ? '-1' : '0');
                }
            });
        });
    }, [isPickingShape, currentAnchors]);
    history.captureRef.current = () => ({
        arrows: arrowLayerRef.current?.getLayers().map(getSavedArrowData) ?? [],
        selectedArrow: selectedArrowGroup ? getSavedArrowData(selectedArrowGroup) : null,
        editingState,
        anchors: currentAnchors.map(anchor => ({ id: anchor.id, ...createArrowAnchorData(anchor) })),
        parameters: { shaftThicknessPx: currentShaftThicknessPx, rearTaper: currentRearTaper,
            frontTaper: currentFrontTaper, headLengthPx: currentHeadLengthPx,
            headWidthPx: currentHeadWidthPx, baseZoom: currentParamsBaseZoom },
        name: currentArrowName,
        counter: arrowNameCounter,
        backup: savedArrowsBackup.map(createPersistedArrow),
        backupCounter: backupArrowNameCounter,
    });
    history.restoreRef.current = (snapshot, build = buildSavedArrow) => {
        const groups = snapshot.arrows.map(data => build(data));
        const selected = snapshot.selectedArrow ? build(snapshot.selectedArrow) : null;
        if (groups.some(group => !group) || (snapshot.selectedArrow && !selected)) {
            setEditorError('Der Verlauf konnte nicht wiederhergestellt werden. Der aktuelle Stand bleibt erhalten.');
            return false;
        }
        arrowLayerRef.current?.clearLayers();
        groups.forEach(group => arrowLayerRef.current?.addLayer(group));
        setEditingState(snapshot.editingState);
        setSelectedAnchorId(id => snapshot.anchors.some(anchor => anchor.id === id) ? id : null);
        setCurrentAnchors(snapshot.anchors.map(createArrowAnchorEntity));
        setSelectedArrowGroup(selected);
        const params = snapshot.parameters;
        setCurrentShaftThicknessPx(params.shaftThicknessPx);
        setCurrentRearTaper(params.rearTaper);
        setCurrentFrontTaper(params.frontTaper);
        setCurrentHeadLengthPx(params.headLengthPx);
        setCurrentHeadWidthPx(params.headWidthPx);
        setCurrentParamsBaseZoom(params.baseZoom);
        setCurrentArrowName(snapshot.name);
        setArrowNameCounter(snapshot.counter);
        setSavedArrowsBackup(snapshot.backup);
        setBackupArrowNameCounter(snapshot.backupCounter);
        setIsPickingShape(false);
        setEditorError('');
        resetPreviousStationFrames();
        return true;
    };
    useEffect(() => {
        setEditorError('');
    }, [currentAnchors, currentShaftThicknessPx, currentRearTaper, currentFrontTaper, currentHeadLengthPx, currentHeadWidthPx]);
    useEffect(() => {
        const signature = captureProjectSignature();
        if (savedProjectSignatureRef.current === null) savedProjectSignatureRef.current = signature;
        setHasUnsavedChanges(signature !== savedProjectSignatureRef.current);
    });
    useEffect(() => {
        if (!hasUnsavedChanges) return;
        const warnBeforeLeaving = event => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', warnBeforeLeaving);
        return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
    }, [hasUnsavedChanges]);
    // Control panel contract
    const canEditParameters = getCanEditParameters(editingState) && currentAnchors.length >= 2;
    const canCopyCurrentArrow = isEditing(editingState) && currentAnchors.length >= 2;
    const canDeleteArrow = getCanDeleteArrow(editingState, selectedArrowGroup !== null);
    const canCopyGeoJsonCurrent = canEditParameters;
    const canSaveAllGeoJsonExport = getCanSaveAllGeoJson(editingState, arrowLayerRef.current?.getLayers().length ?? 0);
    const selectedAnchorIndex = currentAnchors.findIndex(anchor => anchor.id === selectedAnchorId);
    const selectedAnchor = currentAnchors[selectedAnchorIndex];
    const canChangeAnchor = Boolean(selectedAnchor && !isPickingShape);
    const controlPanelUiState = {
        selectedAnchorIndex,
        selectedAnchorMode: selectedAnchor && getHandleMode(mapRef.current, selectedAnchor),
        canChangeAnchor,
        canInsertAnchor: canChangeAnchor && selectedAnchorIndex < currentAnchors.length - 1,
        canRemoveAnchor: canChangeAnchor && (editingState === EditingState.DrawingNew || currentAnchors.length > 2),
        editingState,
        editorError,
        notice,
        hasUnsavedChanges,
        projectFileName,
        savedArrows: arrowLayerRef.current?.getLayers().map(group => ({ id: group.arrowId, name: group.arrowName })) ?? [],
        templateFileNames,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        parameterBaseZoom: currentParamsBaseZoom,
        mapZoom,
        anchorCount: currentAnchors.length,
        canFinishArrow: isEditing(editingState) && currentAnchors.length >= 2,
        canCopyArrow: canCopyCurrentArrow,
        canDeleteArrow,
        arrowName: currentArrowName,
        canEditName: editingState !== EditingState.Idle,
        canCopyGeoJson: canCopyGeoJsonCurrent,
        canSaveAllGeoJson: canSaveAllGeoJsonExport,
        canEditParameters,
        isPickingShape,
        canPickShape: canEditParameters && (arrowLayerRef.current?.getLayers().length ?? 0) > 0,
        shaftThickness: shaftThicknessPx,
        headLength: currentHeadLengthPx ?? DEFAULT_HEAD_LENGTH_PX,
        headWidth: currentHeadWidthPx ?? DEFAULT_HEAD_WIDTH_PX,
        rearTaper,
        frontTaper,
    };
    const controlPanelActions = {
        onNotify: notify,
        onDismissNotice: () => setNotice(null),
        onSelectArrow: id => {
            const group = arrowLayerRef.current?.getLayers().find(arrow => arrow.arrowId === id);
            if (group) history.run(() => handleSelectArrow(group));
        },
        onSaveProject: handleSaveProject,
        onLoadProject: handleLoadProject,
        onToggleShapePicker: () => setIsPickingShape(previous => !previous),
        onLoadTemplate: handleLoadTemplate,
        onClearTemplate: handleClearTemplate,
        onUndo: history.undo,
        onRedo: history.redo,
        onBeginChange: history.begin,
        onEndChange: history.end,
        onDrawArrow: () => { setNotice(null); history.run(handleDrawArrow); },
        onFinishArrow: () => history.run(endEditingSession),
        onCancelArrow: () => history.run(handleCancel),
        onCopyArrow: () => history.run(handleCopyArrow),
        onDeleteArrow: () => { history.run(handleDeleteSelectedArrow); notify('Pfeil gelöscht. Mit Rückgängig wiederherstellen.'); },
        onArrowNameChange: value => history.run(() => setCurrentArrowName(value)),
        onInsertAnchor: () => addAnchor(null, { index: selectedAnchorIndex, t: 0.5 }),
        onRemoveAnchor: () => removeAnchor(selectedAnchorId),
        onToggleAnchorMode: () => toggleAnchorMode(selectedAnchorId),
        onCopyGeoJson: handleCopyGeoJson,
        onSaveGeoJson: handleSaveGeoJson,
        onSaveAllGeoJson: handleSaveAllGeoJson,
        onShapeParamChange: (key, value) => history.run(() => handleShapeParamChange(key, value)),
    };
    return _jsxs('main', { className: 'app-shell', children: [
        _jsxs('section', { className: 'map-workspace', 'aria-label': 'Karte und Zeichenfläche', children: [
            _jsx('div', { ref: mapContainerRef, id: 'map', className: mutedMap ? 'map-muted' : '' }),
            _jsxs('label', { className: 'map-display-control', children: [
                _jsx('input', { id: 'mutedMapToggle', type: 'checkbox', checked: mutedMap, onChange: event => setMutedMap(event.target.checked) }),
                'dezente Karte',
            ] }),
        ] }),
        _jsx(ControlPanel, { uiState: controlPanelUiState, actions: controlPanelActions }),
    ] });
};
export default App;
