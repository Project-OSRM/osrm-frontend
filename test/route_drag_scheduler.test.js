'use strict';

/**
 * Dragging a waypoint against the public backend's one request per second
 * limit. Previews stay live, but coalesce to the latest position, and letting go
 * sends one full route for the final position in place of a pending preview.
 */

const scheduler = require('../src/route_drag_scheduler');

function createEmitter() {
  const listeners = {};
  return {
    on(type, fn, context) {
      (listeners[type] = listeners[type] || []).push({ fn, context });
      return this;
    },
    off(type, fn, context) {
      const list = listeners[type];
      if (!list) return this;
      if (!fn) {
        delete listeners[type];
        return this;
      }
      listeners[type] = list.filter((entry) =>
        entry.fn !== fn || (context !== undefined && entry.context !== context)
      );
      return this;
    },
    fire(type, data) {
      const event = Object.assign({ type }, data || {});
      (listeners[type] || []).slice().forEach((entry) => entry.fn.call(entry.context || this, event));
      return this;
    }
  };
}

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

function createControl() {
  const plan = createEmitter();
  const waypoints = [{ latLng: { lat: 1, lng: 1 } }, { latLng: { lat: 2, lng: 2 } }];
  plan.getWaypoints = () => waypoints;
  plan.isReady = () => true;

  const calls = [];
  const control = createEmitter();
  control.options = { autoRoute: true };
  control._plan = plan;
  control.getPlan = () => plan;
  control._clearLines = jest.fn();
  control._clearAlts = jest.fn();
  control._updateLineCallback = jest.fn();

  control.route = function(routeOptions) {
    const requestOptions = routeOptions || {};
    const resolved = requestOptions.waypoints || plan.getWaypoints();
    calls.push({
      options: requestOptions,
      waypoints: resolved.map((waypoint) => ({
        lat: waypoint.latLng.lat,
        lng: waypoint.latLng.lng
      }))
    });
    control.fire('routingstart', { waypoints: resolved });
  };

  control._onWaypointsChanged = function(e) {
    if (this.options.autoRoute) this.route({});
    if (!this._plan.isReady()) {
      this._clearLines();
      this._clearAlts();
    }
    this.fire('waypointschanged', { waypoints: e.waypoints });
  };
  plan.on('waypointschanged', control._onWaypointsChanged, control);

  return { control, plan, waypoints, calls };
}

function move(waypoints, index, lat, lng) {
  waypoints[index].latLng = { lat, lng: lng === undefined ? lat : lng };
}

function drag(plan, index, lat) {
  plan.fire('waypointdrag', { index, latlng: { lat, lng: lat } });
}

function drop(plan, index, lat, waypoints) {
  move(waypoints, index, lat);
  plan.fire('waypointdragend', { index, latlng: { lat, lng: lat } });
  // LRM's plan.dragEnd does both synchronously.
  plan.fire('waypointschanged', { waypoints });
}

function attach(control, clock) {
  scheduler.scheduleDragRequests(control, {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  });
}

describe('scheduleDragRequests', () => {
  let clock;

  beforeEach(() => {
    clock = createClock();
  });

  test('uses the public backend one-second interval', () => {
    expect(scheduler.MIN_REQUEST_INTERVAL_MS).toBe(1000);
  });

  test('previews at most once a second and uses the waypoint position at send time', () => {
    const { control, plan, waypoints, calls } = createControl();
    attach(control, clock);

    move(waypoints, 0, 10);
    drag(plan, 0, 10);
    expect(calls).toHaveLength(1);
    expect(calls[0].options.geometryOnly).toBe(true);
    expect(calls[0].options.waypoints).toBeUndefined();
    expect(calls[0].waypoints[0].lat).toBe(10);

    move(waypoints, 0, 11);
    drag(plan, 0, 11);
    clock.advance(200);
    move(waypoints, 0, 12);
    drag(plan, 0, 12);
    clock.advance(799);
    expect(calls).toHaveLength(1);

    clock.advance(1);
    expect(calls).toHaveLength(2);
    expect(calls[1].options.geometryOnly).toBe(true);
    expect(calls[1].waypoints[0].lat).toBe(12);

    move(waypoints, 0, 13);
    drag(plan, 0, 13);
    clock.advance(500);
    move(waypoints, 0, 14);
    drag(plan, 0, 14);
    clock.advance(499);
    expect(calls).toHaveLength(2);
    clock.advance(1);
    expect(calls).toHaveLength(3);
    expect(calls[2].waypoints[0].lat).toBe(14);
  });

  test('drag end replaces a pending preview with one full route at the final position', () => {
    const { control, plan, waypoints, calls } = createControl();
    const controlEvents = [];
    control.on('waypointschanged', (event) => controlEvents.push(event));
    attach(control, clock);

    move(waypoints, 0, 10);
    drag(plan, 0, 10);
    expect(calls).toHaveLength(1);

    move(waypoints, 0, 20);
    drag(plan, 0, 20);
    clock.advance(300);
    expect(calls).toHaveLength(1); // preview waiting for the interval

    drop(plan, 0, 25, waypoints);
    expect(calls).toHaveLength(1); // pending preview replaced, not sent

    clock.advance(700);
    expect(calls).toHaveLength(2);
    expect(calls[1].options.geometryOnly).toBeFalsy();
    expect(calls[1].waypoints[0].lat).toBe(25);
    // Only the one full route; waypointschanged no longer triggers a second.
    expect(controlEvents).toHaveLength(1);
  });

  test('a full route on drag end waits for the interval after a preview', () => {
    const { control, plan, waypoints, calls } = createControl();
    attach(control, clock);

    move(waypoints, 0, 10);
    drag(plan, 0, 10);
    expect(calls).toHaveLength(1);

    clock.advance(100);
    drop(plan, 0, 15, waypoints);
    expect(calls).toHaveLength(1);
    clock.advance(898);
    expect(calls).toHaveLength(1);
    clock.advance(2);
    expect(calls).toHaveLength(2);
    expect(calls[1].options.geometryOnly).toBeFalsy();
    expect(calls[1].waypoints[0].lat).toBe(15);
  });

  test('a drag end after the interval has elapsed routes immediately once', () => {
    const { control, plan, waypoints, calls } = createControl();
    const controlEvents = [];
    control.on('waypointschanged', (event) => controlEvents.push(event));
    attach(control, clock);

    move(waypoints, 0, 10);
    drag(plan, 0, 10);
    clock.advance(1500);

    drop(plan, 0, 18, waypoints);
    expect(calls).toHaveLength(2);
    expect(calls[1].options.geometryOnly).toBeFalsy();
    expect(calls[1].waypoints[0].lat).toBe(18);
    expect(controlEvents).toHaveLength(1);
  });

  test('a route started elsewhere pushes a pending drag request back', () => {
    const { control, plan, waypoints, calls } = createControl();
    attach(control, clock);

    control.route({});
    expect(calls).toHaveLength(1);

    clock.advance(200);
    move(waypoints, 0, 10);
    drag(plan, 0, 10);
    expect(calls).toHaveLength(1); // scheduled for t=1000

    clock.advance(300);
    control.route({}); // another request went out at t=500
    expect(calls).toHaveLength(2);

    clock.advance(500); // t=1000, only 500 ms after the other request
    expect(calls).toHaveLength(2);
    move(waypoints, 0, 11);
    drag(plan, 0, 11);
    clock.advance(499);
    expect(calls).toHaveLength(2);
    clock.advance(1);
    expect(calls).toHaveLength(3);
    expect(calls[2].options.geometryOnly).toBe(true);
    expect(calls[2].waypoints[0].lat).toBe(11);
  });

  test('starting a new drag replaces a pending final route', () => {
    const { control, plan, waypoints, calls } = createControl();
    attach(control, clock);

    move(waypoints, 0, 10);
    drag(plan, 0, 10);
    clock.advance(100);
    drop(plan, 0, 15, waypoints);
    expect(calls).toHaveLength(1); // final scheduled for t=1000

    clock.advance(100);
    move(waypoints, 0, 16);
    drag(plan, 0, 16);
    clock.advance(799);
    expect(calls).toHaveLength(1);
    clock.advance(1);
    expect(calls).toHaveLength(2);
    expect(calls[1].options.geometryOnly).toBe(true);
    expect(calls[1].waypoints[0].lat).toBe(16);
  });

  test('removes the LRM drag listeners and replaces its waypointschanged route', () => {
    const { control, plan, waypoints, calls } = createControl();
    const builtInDrag = jest.fn();
    const builtInDragEnd = jest.fn();
    plan.on('waypointdrag', builtInDrag);
    plan.on('waypointdragend', builtInDragEnd);

    attach(control, clock);
    drag(plan, 0, 10);
    expect(builtInDrag).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);

    drop(plan, 0, 12, waypoints);
    expect(builtInDragEnd).not.toHaveBeenCalled();

    // A normal waypoint change still routes through the original handler and
    // supersedes the queued drag-end route instead of repeating it later.
    move(waypoints, 1, 30);
    plan.fire('waypointschanged', { waypoints });
    expect(calls).toHaveLength(2);
    expect(calls[1].waypoints[1].lat).toBe(30);
    clock.advance(5000);
    expect(calls).toHaveLength(2);
  });

  test('is idempotent', () => {
    const { control, plan, calls } = createControl();
    attach(control, clock);
    attach(control, clock);
    drag(plan, 0, 10);
    expect(calls).toHaveLength(1);
  });

  test('handles a control without event methods or callback cleanly', () => {
    const { control, plan, calls } = createControl();
    delete control.on;
    delete control._updateLineCallback;
    attach(control, clock);
    drag(plan, 0, 10);
    expect(calls).toHaveLength(1);
    expect(calls[0].options.callback).toBeUndefined();
    expect(scheduler.scheduleDragRequests(null)).toBeNull();
  });
});