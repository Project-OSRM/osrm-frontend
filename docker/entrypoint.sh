#!/bin/sh
set -e

# Default values
OSRM_BACKEND="${OSRM_BACKEND:-http://localhost:5000}"
OSRM_CENTER="${OSRM_CENTER:-38.8995,-77.0269}"
OSRM_ZOOM="${OSRM_ZOOM:-13}"
OSRM_LANGUAGE="${OSRM_LANGUAGE:-en}"
OSRM_DEFAULT_LAYER="${OSRM_DEFAULT_LAYER:-streets}"
OSRM_ENVIRONMENT="${OSRM_ENVIRONMENT:-docker}"
# Empty by default: a self-hosted deployment gets watermarked CARTO tiles until
# it supplies a key of its own.
OSRM_CARTO_KEY="${OSRM_CARTO_KEY:-}"
# Empty by default: only a deployment with its own tile server sets these.
OSRM_TILE_URL="${OSRM_TILE_URL:-}"
OSRM_TILE_NAME="${OSRM_TILE_NAME:-}"
OSRM_TILE_ATTRIBUTION="${OSRM_TILE_ATTRIBUTION:-}"
OSRM_VECTOR_STYLE="${OSRM_VECTOR_STYLE:-}"
OSRM_VECTOR_NAME="${OSRM_VECTOR_NAME:-}"
OSRM_VECTOR_ATTRIBUTION="${OSRM_VECTOR_ATTRIBUTION:-}"
OSRM_VECTOR_THEME="${OSRM_VECTOR_THEME:-dark}"
# Empty by default: the frontend then offers the bundled Nominatim instance.
# Set to a JSON array of {"name","url"} to choose the geocoders on offer; an
# entry with an empty url contacts nothing and names waypoints by coordinates.
OSRM_GEOCODERS="${OSRM_GEOCODERS:-}"

# A deployment naming its own tile server usually cannot reach the public
# providers either, so make that layer the default unless the operator picked
# one. "streets" is the image default, so it reads as "not specified" here.
if [ -n "$OSRM_VECTOR_STYLE" ] && [ "$OSRM_DEFAULT_LAYER" = "streets" ]; then
  OSRM_DEFAULT_LAYER=vector
elif [ -n "$OSRM_TILE_URL" ] && [ "$OSRM_DEFAULT_LAYER" = "streets" ]; then
  OSRM_DEFAULT_LAYER=custom
fi

# Validate OSRM_ZOOM is numeric (for valid JSON output)
case "$OSRM_ZOOM" in
  ''|*[!0-9-]*|-) OSRM_ZOOM=13 ;;
esac

# Escape JSON string values (handles backslash, double-quote, and control chars)
# Multi-line input is collapsed to a single line (newlines are stripped).
escape_json() {
  printf '%s' "$1" | awk '{
    gsub(/\\/, "\\\\")
    gsub(/"/, "\\\"")
    gsub(/\t/, "\\t")
    gsub(/\r/, "\\r")
    printf "%s", $0
  }' | tr -d '\n'
}

# Load routing modes from the preferred OSRM_MODES config.
# OSRM_BACKEND is deprecated and only kept as a single-backend fallback.
MODES_JSON=""
CONFIG_BACKEND=""

if [ -n "$OSRM_MODES" ]; then
  # Use the JSON-based mode configuration directly.
  MODES_JSON="$OSRM_MODES"
  if [ "$OSRM_BACKEND" != "http://localhost:5000" ]; then
    CONFIG_BACKEND="$OSRM_BACKEND"
  fi
elif [ -f /etc/osrm/modes.json ]; then
  # Fall back to a mounted JSON file with the same shape as OSRM_MODES.
  MODES_JSON=$(cat /etc/osrm/modes.json)
  if [ "$OSRM_BACKEND" != "http://localhost:5000" ]; then
    CONFIG_BACKEND="$OSRM_BACKEND"
  fi
elif [ -n "$OSRM_BACKEND" ] && [ "$OSRM_BACKEND" != "http://localhost:5000" ]; then
  # Backward compatibility: a non-default OSRM_BACKEND means one deprecated single backend.
  CONFIG_BACKEND="$OSRM_BACKEND"
else
  # Default: use the three public OSRM profiles (same as non-Docker mode).
  # Override with OSRM_MODES or OSRM_BACKEND to point at a self-hosted server.
  MODES_JSON='[{"name":"driving","url":"https://router.project-osrm.org","path":"https://router.project-osrm.org/route/v1","profile":"driving","showEmissionsBadge":true},{"name":"bike","url":"https://routing.openstreetmap.de","path":"https://routing.openstreetmap.de/routed-bike/route/v1","profile":"bike"},{"name":"foot","url":"https://routing.openstreetmap.de","path":"https://routing.openstreetmap.de/routed-foot/route/v1","profile":"foot"}]'
fi

# Generate config.json with proper JSON escaping. The web root links to it in /tmp, so
# the container can run as any user and with a read-only root filesystem.
cat > /tmp/config.json << EOF
{
  "OSRM_BACKEND": "$(escape_json "$CONFIG_BACKEND")",
  "OSRM_CENTER": "$(escape_json "$OSRM_CENTER")",
  "OSRM_ZOOM": $OSRM_ZOOM,
  "OSRM_LANGUAGE": "$(escape_json "$OSRM_LANGUAGE")",
  "OSRM_DEFAULT_LAYER": "$(escape_json "$OSRM_DEFAULT_LAYER")",
  "OSRM_ENVIRONMENT": "$(escape_json "$OSRM_ENVIRONMENT")",
  "OSRM_CARTO_KEY": "$(escape_json "$OSRM_CARTO_KEY")",
  "OSRM_TILE_URL": "$(escape_json "$OSRM_TILE_URL")",
  "OSRM_TILE_NAME": "$(escape_json "$OSRM_TILE_NAME")",
  "OSRM_TILE_ATTRIBUTION": "$(escape_json "$OSRM_TILE_ATTRIBUTION")",
  "OSRM_VECTOR_STYLE": "$(escape_json "$OSRM_VECTOR_STYLE")",
  "OSRM_VECTOR_NAME": "$(escape_json "$OSRM_VECTOR_NAME")",
  "OSRM_VECTOR_ATTRIBUTION": "$(escape_json "$OSRM_VECTOR_ATTRIBUTION")",
  "OSRM_VECTOR_THEME": "$(escape_json "$OSRM_VECTOR_THEME")",
  "OSRM_GEOCODERS": "$(escape_json "$OSRM_GEOCODERS")",
  "OSRM_MODES": "$(escape_json "$MODES_JSON")"
}
EOF

# Run the entrypoint of the nginx image with the container command
exec /docker-entrypoint.sh "$@"
