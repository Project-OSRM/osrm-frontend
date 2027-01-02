/** @jest-environment jsdom */
'use strict';

// The scheduler against a real LRM control and plan: the plan's dragEnd fires
// waypointdragend and then waypointschanged synchronously, which must not turn
// into a second full route request.

const L = require('leaflet');
require('leaflet-routing-machine');
const scheduler = require('../src/route_drag_scheduler');

function createClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: time + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = time + ms;
      for (;;) {
        let nextId = null;
        let next = null;
        timers.forEach((timer, id) => {
          if (timer.at <= target && (!next || timer.at < next.at || (timer.at === next.at && id < nextId))) {
            next = timer;
            nextId = id;
          }
        });
        if (!next) break;
        timers.delete(nextId);
        time = next.at;
        next.fn();
      }
      time = target;
    }
  };
}

function createRealControl() {
  const calls = [];
  const router = {
    route(waypoints, callback, context, options) {
      calls.push({
        waypoints: waypoints.map((wp) => ({ lat: wp.latLng.lat, lng: wp.latLng.lng })),
        options: options || {}
      });
      return { abort() {} };
    }
  };
  const plan = L.Routing.plan([L.latLng(0, 0), L.latLng(1, 1)], {
    routeWhileDragging: true,
    addWaypoints: false
  });
  const control = L.Routing.control({
    plan,
    router,
    routeWhileDragging: true,
    showAlternatives: false,
    autoRoute: true
  });
  return { control, plan, calls };
}

test('previews the latest position once a second and one final route on drop', () => {
  const clock = createClock();
  const { control, plan, calls } = createRealControl();
  scheduler.scheduleDragRequests(control, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });

  const first = plan.getWaypoints()[0];
  first.latLng = L.latLng(10, 10);
  plan.fire('waypointdrag', { index: 0, latlng: first.latLng });
  expect(calls).toHaveLength(1);
  expect(calls[0].options.geometryOnly).toBe(true);
  expect(calls[0].waypoints[0].lat).toBe(10);

  clock.advance(200);
  first.latLng = L.latLng(11, 11);
  plan.fire('waypointdrag', { index: 0, latlng: first.latLng });
  clock.advance(500);
  first.latLng = L.latLng(12, 12);
  plan.fire('waypointdrag', { index: 0, latlng: first.latLng });
  clock.advance(299);
  expect(calls).toHaveLength(1);
  clock.advance(1);
  expect(calls).toHaveLength(2);
  expect(calls[1].options.geometryOnly).toBe(true);
  expect(calls[1].waypoints[0].lat).toBe(12);

  clock.advance(100);
  first.latLng = L.latLng(25, 25);
  plan.fire('waypointdragend', { index: 0, latlng: first.latLng });
  plan._fireChanged();
  expect(calls).toHaveLength(2);
  clock.advance(899);
  expect(calls).toHaveLength(2);
  clock.advance(1);
  expect(calls).toHaveLength(3);
  expect(calls[2].options.geometryOnly).toBeFalsy();
  expect(calls[2].waypoints[0].lat).toBe(25);
  clock.advance(5000);
  expect(calls).toHaveLength(3);
});
