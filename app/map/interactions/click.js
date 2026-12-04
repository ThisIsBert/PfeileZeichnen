import { pointAdd, pointMultiply, pointSubtract } from '../../geometry/index.js';

/** Find the nearest point on the sampled centerline, retaining its Bézier parameter. */
export function findClosestCurveLocation(map, latlng, centerline) {
  const click = map.latLngToLayerPoint(latlng);
  const { samples, segments } = centerline;
  let closest = null;
  let minDistance = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const [start, end] = [samples[i - 1], samples[i]];
    if (start.segIndex !== end.segIndex) continue;
    const chord = pointSubtract(end.pt, start.pt);
    const lengthSq = chord.x ** 2 + chord.y ** 2;
    if (!lengthSq) continue;
    const delta = pointSubtract(click, start.pt);
    const fraction = Math.max(0, Math.min(1, (delta.x * chord.x + delta.y * chord.y) / lengthSq));
    const offset = pointSubtract(click, pointAdd(start.pt, pointMultiply(chord, fraction)));
    const distance = offset.x ** 2 + offset.y ** 2;
    if (distance < minDistance) {
      minDistance = distance;
      closest = { index: segments[end.segIndex].anchorIndex, t: start.t + fraction * (end.t - start.t) };
    }
  }
  return closest;
}
