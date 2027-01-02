'use strict';

/**
 * Spaces routing requests while a waypoint is dragged.
 *
 * Leaflet Routing Machine previews a drag on a `routeDragInterval` timer (500 ms
 * in this app) and, on drag end, requests a full route from its own dragend
 * listener before the plan's `waypointschanged` event asks for another one. The
 * public OSRM demo backends allow one request per second, so both the cadence
 * and the duplicate final request can trip their rate limit.
 *
 * This replaces LRM's drag scheduler with one that:
 *  - sends live previews at most once per `MIN_REQUEST_INTERVAL_MS`,
 *  - reads the waypoints when a preview is actually sent, for the latest position,
 *  - replaces a pending preview with one full route request on drag end.
 *
 * Other route requests (a new waypoint, a profile change) still go straight to
 * the router. The scheduler listens for `routingstart` so a drag request is also
 * kept at least one interval after one of them.
 *
 * @module route_drag_scheduler
 */

// The public OSRM demo routing backends rate-limit at one request per second.
var MIN_REQUEST_INTERVAL_MS = 1000;

/**
 * Replaces the LRM control's drag routing with a rate-limited scheduler.
 * Call it during setup, before any other code listens for these plan events.
 *
 * @param {object} control — an LRM control with `route()` and `getPlan()`
 * @param {object} [options]
 * @param {function} [options.now] — () => ms, for tests
 * @param {function} [options.setTimeout] — for tests
 * @param {function} [options.clearTimeout] — for tests
 * @returns {object} the same control
 */
function scheduleDragRequests(control, options) {
  options = options || {};
  if (!control || control._routeDragSchedulerInstalled) return control;
  if (typeof control.route !== 'function' || typeof control.getPlan !== 'function') return control;
  var plan = control.getPlan();
  if (!plan || typeof plan.on !== 'function') return control;

  control._routeDragSchedulerInstalled = true;

  var now = typeof options.now === 'function' ? options.now : function() {
    return Date.now();
  };
  var setTimer = typeof options.setTimeout === 'function' ? options.setTimeout : function(fn, ms) {
    return setTimeout(fn, ms);
  };
  var clearTimer = typeof options.clearTimeout === 'function' ? options.clearTimeout : function(id) {
    clearTimeout(id);
  };

  var pending = null; // 'preview' or 'final'
  var timer = null;
  var suppressResetTimer = null;
  var lastRequestStartedAt = -Infinity;
  var suppressAutoRoute = false;
  var dispatching = false;

  // LRM's built-in scheduler is attached by its constructor. The app attaches
  // this scheduler immediately afterwards, before any other drag listeners
  // exist, so these remove only LRM's timer listener and its dragend listener.
  if (typeof plan.off === 'function') {
    plan.off('waypointdrag');
    plan.off('waypointdragend');
  }

  // On drag end LRM's plan fires waypointschanged right after waypointdragend.
  // Its handler would request a second full route for the same final position;
  // keep the event and the rest of the handler, but skip that extra request.
  var originalOnWaypointsChanged = control._onWaypointsChanged;
  if (typeof plan.off === 'function' && typeof originalOnWaypointsChanged === 'function') {
    plan.off('waypointschanged', originalOnWaypointsChanged, control);
  }

  function startRequest(kind) {
    if (kind === 'preview') {
      // Do not pass cached waypoints: LRM resolves them from the plan when the
      // request starts, so a delayed preview uses the latest position.
      var routeOptions = { geometryOnly: true };
      if (typeof control._updateLineCallback === 'function') {
        routeOptions.callback = control._updateLineCallback.bind(control);
      }
      control.route(routeOptions);
    } else {
      control.route();
    }
  }

  function flush() {
    if (!pending) return;
    var kind = pending;
    pending = null;
    dispatching = true;
    lastRequestStartedAt = now();
    try {
      startRequest(kind);
    } finally {
      dispatching = false;
    }
  }

  function schedulePending() {
    if (!pending || timer !== null) return;
    var delay = Math.max(0, lastRequestStartedAt + MIN_REQUEST_INTERVAL_MS - now());
    if (delay === 0) {
      flush();
      return;
    }
    timer = setTimer(function() {
      timer = null;
      flush();
    }, delay);
  }

  function request(kind) {
    // Latest request wins: a preview replaces a pending preview, a final route
    // replaces a pending preview, and an older pending final route is dropped
    // if the user has started dragging again.
    pending = kind;
    schedulePending();
  }

  function onRoutingStart() {
    lastRequestStartedAt = now();
    // A request started by somewhere else already routes the current state;
    // drop a queued drag request rather than repeating it a second later.
    if (!dispatching) {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      pending = null;
    }
  }

  if (typeof control.on === 'function') control.on('routingstart', onRoutingStart);

  plan.on('waypointdrag', function() {
    request('preview');
  });

  plan.on('waypointdragend', function() {
    suppressAutoRoute = true;
    request('final');
    // LRM's dragEnd fires waypointschanged synchronously; if that ever changes,
    // do not leave the next unrelated waypoint change without its auto route.
    if (suppressResetTimer !== null) clearTimer(suppressResetTimer);
    suppressResetTimer = setTimer(function() {
      suppressResetTimer = null;
      suppressAutoRoute = false;
    }, 0);
  });

  control._onWaypointsChanged = function(e) {
    if (suppressAutoRoute) {
      suppressAutoRoute = false;
      if (suppressResetTimer !== null) {
        clearTimer(suppressResetTimer);
        suppressResetTimer = null;
      }
      // What LRM's _onWaypointsChanged does apart from routing: the scheduler
      // has already requested the one full route for this change.
      if (!this._plan.isReady()) {
        this._clearLines();
        this._clearAlts();
      }
      this.fire('waypointschanged', { waypoints: e.waypoints });
      return;
    }
    if (typeof originalOnWaypointsChanged === 'function') {
      originalOnWaypointsChanged.call(this, e);
      return;
    }
    if (this.options && this.options.autoRoute && typeof this.route === 'function') {
      this.route({});
    }
    if (!this._plan.isReady()) {
      this._clearLines();
      this._clearAlts();
    }
    this.fire('waypointschanged', { waypoints: e.waypoints });
  };
  plan.on('waypointschanged', control._onWaypointsChanged, control);

  return control;
}

module.exports = {
  scheduleDragRequests: scheduleDragRequests,
  MIN_REQUEST_INTERVAL_MS: MIN_REQUEST_INTERVAL_MS
};