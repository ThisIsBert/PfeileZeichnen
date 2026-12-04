import assert from 'node:assert/strict';
import test from 'node:test';
import { buildArrowCenterline } from '../app/geometry/index.js';
import { findClosestCurveLocation } from '../app/map/interactions/click.js';
import { appendAnchor, getHandleMode, insertAnchorOnCurve, toggleAnchorHandleMode, updateAnchorHandle } from '../app/map/interactions/handleUpdates.js';

const position = (x, y) => ({ lng: x, lat: y });
const project = ({ lng, lat }) => ({ x: lng, y: lat });
const map = { project, unproject: ([x, y]) => position(x, y), latLngToLayerPoint: project };

function assertSymmetric({ latlng, handle1, handle2 }) {
  for (const axis of ['lng', 'lat']) {
    assert.ok(Math.abs(handle1[axis] + handle2[axis] - 2 * latlng[axis]) < 1e-8);
  }
}

test('adding a point creates symmetric handles and preserves previously edited grips', () => {
  let anchors = appendAnchor(map, [], position(0, 0), 'a');
  anchors = appendAnchor(map, anchors, position(200, 0), 'b');
  anchors[1] = updateAnchorHandle(map, anchors[1], 1, position(160, -40));
  const extended = appendAnchor(map, anchors, position(260, 100), 'c');
  assert.equal(extended[1], anchors[1]);
  assertSymmetric(extended[1]);
  assertSymmetric(extended[2]);
});

test('grips move independently only in corner mode and can be coupled again', () => {
  let [anchor] = appendAnchor(map, [], position(100, 50), 'a');
  anchor = updateAnchorHandle(map, anchor, 2, position(140, 70));
  assert.deepEqual(anchor.handle1, position(60, 30));
  const corner = toggleAnchorHandleMode(map, anchor);
  assert.equal(corner.handleMode, 'corner');
  assert.deepEqual(corner.handle2, anchor.handle2);
  const changed = updateAnchorHandle(map, corner, 2, position(120, 10));
  assert.deepEqual(changed.handle1, corner.handle1);
  assertSymmetric(toggleAnchorHandleMode(map, changed));
});

test('legacy asymmetric curves retain independent grips', () => {
  const legacy = { latlng: position(50, 50), handle1: position(25, 30), handle2: position(50, 100) };
  assert.equal(getHandleMode(map, legacy), 'corner');
  assert.deepEqual(updateAnchorHandle(map, legacy, 1, position(10, 10)).handle2, legacy.handle2);
  assert.equal(getHandleMode(map, { ...legacy, handle2: position(75, 70) }), 'symmetric');
});

test('insertion projects the click onto the segment and creates symmetric grips', () => {
  const start = { id: 'a', latlng: position(0, 0), handle2: position(0, 100), handleMode: 'symmetric' };
  const end = { id: 'b', latlng: position(100, 0), handle1: position(100, 100), handleMode: 'symmetric' };
  const anchors = [start, end];
  const centerline = buildArrowCenterline(map, anchors);
  const hit = findClosestCurveLocation(map, position(50, 80), centerline);
  assert.deepEqual(hit, { index: 0, t: 0.5 });
  const result = insertAnchorOnCurve(map, anchors, hit.index, hit.t, 'new');
  assert.deepEqual(result.map(anchor => anchor.id), ['a', 'new', 'b']);
  assert.deepEqual(result[1].latlng, position(50, 75));
  result.forEach(assertSymmetric);
  assert.deepEqual(start.handle2, position(0, 100));
  assert.equal(insertAnchorOnCurve(map, anchors, 0, 0, 'duplicate'), anchors);
});
