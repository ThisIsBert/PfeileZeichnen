import { pointAdd, pointLength, pointMultiply, pointSubtract } from '../../geometry/index.js';
import { createArrowAnchorEntity, createLatLngLiteral } from '../../types/arrowModel.js';

const HANDLE_OFFSET_ON_LINE_PIXELS = 30;
const interpolate = (a, b, t) => pointAdd(a, pointMultiply(pointSubtract(b, a), t));
const handleKeys = ['handle1', 'handle2'];
const reflect = (center, point) => pointAdd(center, pointSubtract(center, point));
const unproject = (map, point) => createLatLngLiteral(map.unproject([point.x, point.y]));

export function getHandleMode(map, anchor) {
  if (anchor.handleMode) return anchor.handleMode;
  if (!anchor.handle1 || !anchor.handle2) return 'symmetric';

  // Older projects never stored the mode. Keep independently placed handles as corners.
  const center = map.project(anchor.latlng);
  const incoming = map.project(anchor.handle1);
  const outgoing = map.project(anchor.handle2);
  const mismatch = pointLength(pointSubtract(reflect(center, incoming), outgoing));
  return mismatch < 1e-6 ? 'symmetric' : 'corner';
}

export function updateAnchorHandle(map, anchor, handleNumber, latlng) {
  const handleMode = getHandleMode(map, anchor);
  const handles = { ...anchor, handleMode, [handleKeys[handleNumber - 1]]: createLatLngLiteral(latlng) };
  if (handleMode === 'symmetric') {
    handles[handleKeys[2 - handleNumber]] = unproject(map, reflect(map.project(anchor.latlng), map.project(latlng)));
  }
  return handles;
}

export function toggleAnchorHandleMode(map, anchor) {
  if (getHandleMode(map, anchor) === 'symmetric') return { ...anchor, handleMode: 'corner' };
  if (!anchor.handle1 && !anchor.handle2) return { ...anchor, handleMode: 'symmetric' };

  const center = map.project(anchor.latlng);
  const incoming = map.project(anchor.handle1 ?? anchor.latlng);
  const outgoing = map.project(anchor.handle2 ?? anchor.latlng);
  const hasBothHandles = anchor.handle1 && anchor.handle2;
  let offset = pointMultiply(pointSubtract(outgoing, incoming), hasBothHandles ? 0.5 : 1);
  // Coincident grips can form a sharp cusp. Reuse an existing grip in that case.
  if (pointLength(offset) < 1e-6) offset = pointSubtract(outgoing, center);
  return {
    ...anchor,
    handleMode: 'symmetric',
    handle1: unproject(map, pointSubtract(center, offset)),
    handle2: unproject(map, pointAdd(center, offset)),
  };
}

export function appendAnchor(map, anchors, latlng, id) {
  const anchor = createArrowAnchorEntity({ id, latlng, handleMode: 'symmetric' });
  const previous = anchors.at(-1);
  if (!previous) return [...anchors, anchor];

  const start = map.project(previous.latlng);
  const end = map.project(latlng);
  const chord = pointSubtract(end, start);
  const length = pointLength(chord);
  if (length < 1e-6) return anchors;
  const offset = pointMultiply(chord, Math.min(HANDLE_OFFSET_ON_LINE_PIXELS, length / 3) / length);
  const tail = previous.handle2 ? previous : updateAnchorHandle(map, previous, 2, unproject(map, pointAdd(start, offset)));
  return [...anchors.slice(0, -1), tail, updateAnchorHandle(map, anchor, 1, unproject(map, pointSubtract(end, offset)))];
}

export function insertAnchorOnCurve(map, anchors, index, t, id) {
  const start = anchors[index];
  const end = anchors[index + 1];
  if (!start || !end || t <= 0 || t >= 1) return anchors;

  const p0 = map.project(start.latlng);
  const p1 = map.project(start.handle2 ?? start.latlng);
  const p2 = map.project(end.handle1 ?? end.latlng);
  const p3 = map.project(end.latlng);
  const a = interpolate(p0, p1, t);
  const b = interpolate(p1, p2, t);
  const c = interpolate(p2, p3, t);
  const incoming = interpolate(a, b, t);
  const outgoing = interpolate(b, c, t);
  const center = interpolate(incoming, outgoing, t);
  if (pointLength(pointSubtract(center, p0)) < 1 || pointLength(pointSubtract(center, p3)) < 1) return anchors;

  // Use the shorter split grip on both sides to keep the curve from folding near an endpoint.
  const offset = t <= 0.5 ? pointSubtract(center, incoming) : pointSubtract(outgoing, center);
  const anchor = createArrowAnchorEntity({
    id, latlng: unproject(map, center), handleMode: 'symmetric',
    handle1: unproject(map, pointSubtract(center, offset)),
    handle2: unproject(map, pointAdd(center, offset)),
  });
  return [
    ...anchors.slice(0, index),
    updateAnchorHandle(map, start, 2, unproject(map, a)),
    anchor,
    updateAnchorHandle(map, end, 1, unproject(map, c)),
    ...anchors.slice(index + 2),
  ];
}
