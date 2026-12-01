/** @jest-environment jsdom */

'use strict';

// A /new/ link that restricts a stop with no place yet, opened on the classic
// demo, where the stop is then placed by clicking the map. The approach has to
// reach both the routing request and the share link.
//
// The classic edition is built from a pinned commit that cannot be built in
// every clone, so this test runs this tree's copies of the modules classic
// shares (approaches, waypoint_placement) or mirrors (url_state, the
// router_patches approaches patch, the state.js waypoint rebuild).
// classic_demo_patch.test.js checks that classic actually wires them up.

jest.mock('leaflet', () => ({
  latLng: function(lat, lng) {
    var obj = { lat: lat, lng: lng };
    obj.wrap = function() {
      return { lat: obj.lat, lng: ((obj.lng + 180) % 360 + 360) % 360 - 180 };
    };
    return obj;
  },
  Routing: {
    waypoint: function(latlng, name) { return { latLng: latlng, name: name || '' }; }
  }
}));

jest.mock('jsonp', () => {});

const L = require('leaflet');
const qs = require('qs');
const urlState = require('../src/url_state');
const approaches = require('../src/approaches');
const routerPatches = require('../src/router_patches');
const waypointPlacement = require('../src/waypoint_placement');

const NEW_EDITION_SEARCH = 'loc=50,8&loc=&ap=%3Bopposite';

// What the classic state.js hunk in deploy/classic-demo.patch does with the
// plain waypoints url_state.parse hands out.
function buildWaypointsLikeClassicState(plainWaypoints) {
  return plainWaypoints.map(function(wp) {
    if (wp && typeof wp.lat === 'number' && typeof wp.lng === 'number') {
      return approaches.setApproach(L.Routing.waypoint(L.latLng(wp.lat, wp.lng)), wp.approach);
    }
    if (wp && typeof wp.approach === 'string') {
      return approaches.setApproach(L.Routing.waypoint(null), wp.approach);
    }
    return L.Routing.waypoint(null);
  });
}

// What classic's patched addWaypoint does on a map click, splicing the way
// lrmControl.spliceWaypoints does.
function placeClickedWaypoint(waypoints, latlng) {
  const action = waypointPlacement.resolveWaypointSlot(waypoints, false);
  const clicked = approaches.setApproach(L.Routing.waypoint(latlng), waypointPlacement.approachForSlot(waypoints, action));
  const result = waypoints.slice();
  result.splice(action.index, action.deleteCount, clicked);
  return result;
}

// Classic before the fix: LRM turns the bare LatLng into a waypoint of its own.
function placeClickedLatLngWithoutApproach(waypoints, latlng) {
  const action = waypointPlacement.resolveWaypointSlot(waypoints, false);
  const result = waypoints.slice();
  result.splice(action.index, action.deleteCount, L.Routing.waypoint(latlng));
  return result;
}

// Stands in for LRM's OSRMv1, as in router_patches.test.js.
function createRouterStub() {
  return {
    buildRouteUrl: function(waypoints) {
      return 'http://backend/route/v1/driving/' +
        waypoints.map(w => w.latLng.lng + ',' + w.latLng.lat).join(';') +
        '?overview=false&alternatives=true&steps=true';
    }
  };
}

describe('classic placement of an empty stop restricted on /new/', () => {
  test('the link gives the empty destination its approach', () => {
    expect(urlState.parse(NEW_EDITION_SEARCH).waypoints).toEqual([{ lat: 50, lng: 8 }, { approach: 'opposite' }]);
  });

  test('the click fills the empty destination slot', () => {
    const waypoints = buildWaypointsLikeClassicState(urlState.parse(NEW_EDITION_SEARCH).waypoints);
    expect(waypointPlacement.resolveWaypointSlot(waypoints, false)).toEqual({ index: 1, deleteCount: 1 });
  });

  test('the placed destination keeps opposite', () => {
    const waypoints = buildWaypointsLikeClassicState(urlState.parse(NEW_EDITION_SEARCH).waypoints);
    const placed = placeClickedWaypoint(waypoints, L.latLng(51, 9));
    expect(placed[1].latLng).toEqual(expect.objectContaining({ lat: 51, lng: 9 }));
    expect(approaches.formatApproaches(placed)).toBe(';opposite');
  });

  test('the share link writes ap=;opposite', () => {
    const waypoints = buildWaypointsLikeClassicState(urlState.parse(NEW_EDITION_SEARCH).waypoints);
    const placed = placeClickedWaypoint(waypoints, L.latLng(51, 9));
    const shared = qs.parse(urlState.format({ waypoints: placed }));
    expect(shared.loc).toEqual(['50.000000,8.000000', '51.000000,9.000000']);
    expect(shared.ap).toBe(';opposite');
  });

  test('the routing request sends approaches=;opposite', () => {
    const waypoints = buildWaypointsLikeClassicState(urlState.parse(NEW_EDITION_SEARCH).waypoints);
    const placed = placeClickedWaypoint(waypoints, L.latLng(51, 9));
    const router = createRouterStub();
    routerPatches.appendApproaches(router);
    expect(router.buildRouteUrl(placed)).toMatch(/&approaches=;opposite$/);
  });

  test('placing the bare LatLng, as classic did, drops the approach', () => {
    const waypoints = buildWaypointsLikeClassicState(urlState.parse(NEW_EDITION_SEARCH).waypoints);
    const placed = placeClickedLatLngWithoutApproach(waypoints, L.latLng(51, 9));
    expect(approaches.formatApproaches(placed)).toBeUndefined();
  });
});
