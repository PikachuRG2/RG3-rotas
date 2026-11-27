import type { NavigationStep } from "@/lib/navigation";

export type LatLng = { lat: number; lng: number };

// Google Maps Platform calls made straight from the browser. The key is baked into
// the static bundle at build time (VITE_GOOGLE_MAPS_BROWSER_KEY) and must be
// restricted by HTTP referrer in Google Cloud — see README for the APIs to enable.
function mapsApiKey(): string {
  const env = import.meta.env as Record<string, string | undefined>;
  const key = env["VITE_GOOGLE_MAPS_BROWSER_KEY"];
  if (!key) throw new Error("Chave do Google Maps não configurada (VITE_GOOGLE_MAPS_BROWSER_KEY).");
  return key;
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: { message?: string } };
    if (body.error?.message) return body.error.message;
  } catch {
    /* body is not JSON */
  }
  return text.slice(0, 300);
}

async function check(res: Response): Promise<Record<string, unknown>> {
  if (res.status === 403) {
    throw new Error(`Google Maps negou o acesso (403). Confira se a chave está liberada para este site. ${await errorDetail(res)}`);
  }
  if (!res.ok) throw new Error(`Erro do Google Maps [${res.status}]: ${await errorDetail(res)}`);
  return (await res.json()) as Record<string, unknown>;
}

const textSearchHeaders = () => ({
  "Content-Type": "application/json",
  "X-Goog-Api-Key": mapsApiKey(),
  "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location",
});

export async function searchPlaces(input: { query: string; bias?: LatLng }) {
  const query = String(input.query ?? "").trim().slice(0, 200);
  if (query.length < 3) throw new Error("Digite pelo menos 3 letras.");

  const body: Record<string, unknown> = { textQuery: query, pageSize: 6, languageCode: "pt-BR" };
  if (input.bias) {
    body["locationBias"] = {
      circle: { center: { latitude: input.bias.lat, longitude: input.bias.lng }, radius: 30000 },
    };
  }

  const osmP = searchOsm(query, input.bias).catch(() => []);
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: textSearchHeaders(),
    body: JSON.stringify(body),
  });
  const json = (await check(res)) as {
    places?: { id: string; displayName?: { text: string }; formattedAddress?: string; location: { latitude: number; longitude: number } }[];
  };
  const osm = await osmP;
  const google = (json.places ?? []).map((p) => ({
    id: p.id,
    name: p.displayName?.text ?? "",
    address: p.formattedAddress ?? "",
    lat: p.location.latitude,
    lng: p.location.longitude,
  }));
  return [...osm, ...google].slice(0, 10);
}

// OpenStreetMap (Nominatim) address search — often has more complete street numbers in Brazil.
async function searchOsm(q: string, bias?: LatLng) {
  const u = new URL("https://nominatim.openstreetmap.org/search");
  u.searchParams.set("q", q);
  u.searchParams.set("format", "jsonv2");
  u.searchParams.set("limit", "5");
  u.searchParams.set("countrycodes", "br");
  u.searchParams.set("accept-language", "pt-BR");
  if (bias) {
    const d = 0.3;
    u.searchParams.set("viewbox", `${bias.lng - d},${bias.lat + d},${bias.lng + d},${bias.lat - d}`);
  }
  const res = await fetch(u);
  if (!res.ok) return [];
  const list = (await res.json()) as { place_id: number; name?: string; display_name: string; lat: string; lon: string }[];
  return list.map((p) => ({
    id: `osm-${p.place_id}`,
    name: p.name || p.display_name.split(",")[0] || "",
    address: `${p.display_name} · OSM`,
    lat: Number(p.lat),
    lng: Number(p.lon),
  }));
}

export type RoutePlan = {
  polyline: string;
  distanceMeters: number;
  durationSeconds: number;
  steps: NavigationStep[];
  order: number[];
};

export async function planRoute(input: { origin: LatLng; stops: LatLng[] }): Promise<RoutePlan> {
  const { origin, stops } = input;
  if (!origin || !Array.isArray(stops) || stops.length < 1 || stops.length > 25)
    throw new Error("Adicione de 1 a 25 entregas.");
  const wp = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const destination = stops[stops.length - 1];
  if (!destination) throw new Error("Adicione uma entrega.");

  const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": mapsApiKey(),
      "X-Goog-FieldMask":
        "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.optimizedIntermediateWaypointIndex,routes.legs.steps.navigationInstruction,routes.legs.steps.distanceMeters,routes.legs.steps.startLocation,routes.legs.steps.endLocation",
    },
    body: JSON.stringify({
      origin: wp(origin),
      destination: wp(destination),
      intermediates: stops.slice(0, -1).map(wp),
      travelMode: "TWO_WHEELER",
      optimizeWaypointOrder: stops.length > 2,
      languageCode: "pt-BR",
    }),
  });
  const json = (await check(res)) as {
    routes?: {
      distanceMeters?: number;
      duration?: string;
      polyline?: { encodedPolyline?: string };
      optimizedIntermediateWaypointIndex?: number[];
      legs?: {
        steps?: {
          navigationInstruction?: { instructions?: string; maneuver?: string };
          distanceMeters?: number;
          startLocation?: { latLng?: { latitude?: number; longitude?: number } };
          endLocation?: { latLng?: { latitude?: number; longitude?: number } };
        }[];
      }[];
    }[];
  };
  const r = json.routes?.[0];
  if (!r?.polyline?.encodedPolyline) throw new Error("Nenhuma rota encontrada.");
  const durationSeconds = Number(r.duration?.replace(/s$/, ""));
  if (!r.duration || !Number.isFinite(durationSeconds) || durationSeconds < 0) throw new Error("Tempo da rota inválido.");
  const steps: NavigationStep[] = (r.legs ?? []).flatMap((leg) =>
    (leg.steps ?? []).flatMap((step) => {
      const start = step.startLocation?.latLng;
      const end = step.endLocation?.latLng;
      if (!start || !end || !step.navigationInstruction?.instructions) return [];
      const startLat = start.latitude ?? 0,
        startLng = start.longitude ?? 0;
      const endLat = end.latitude ?? 0,
        endLng = end.longitude ?? 0;
      if (![startLat, startLng, endLat, endLng].every(Number.isFinite)) throw new Error("Coordenadas da rota inválidas.");
      return [
        {
          instruction: step.navigationInstruction.instructions,
          maneuver: step.navigationInstruction.maneuver ?? "STRAIGHT",
          distanceMeters: step.distanceMeters ?? 0,
          start: { lat: startLat, lng: startLng },
          end: { lat: endLat, lng: endLng },
        },
      ];
    }),
  );
  const middle = stops.length - 1;
  const order =
    r.optimizedIntermediateWaypointIndex && r.optimizedIntermediateWaypointIndex.length === middle
      ? [...r.optimizedIntermediateWaypointIndex, middle]
      : stops.map((_, i) => i);
  return {
    polyline: r.polyline.encodedPolyline,
    distanceMeters: r.distanceMeters ?? 0,
    durationSeconds,
    steps,
    order,
  };
}

export async function snapPath(input: { points: LatLng[] }): Promise<LatLng[]> {
  const pts = Array.isArray(input.points) ? input.points.slice(0, 3000) : [];
  if (pts.length < 2) throw new Error("Trajeto muito curto.");
  const key = mapsApiKey();
  const out: LatLng[] = [];
  // Roads API: max 100 points per request; overlap chunks by 1 point for continuity.
  for (let i = 0; i < pts.length - 1; i += 99) {
    const chunk = pts.slice(i, i + 100);
    const path = chunk.map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join("|");
    const res = await fetch(
      `https://roads.googleapis.com/v1/snapToRoads?interpolate=true&key=${encodeURIComponent(key)}&path=${encodeURIComponent(path)}`,
    );
    const json = (await check(res)) as { snappedPoints?: { location: { latitude: number; longitude: number } }[] };
    for (const s of json.snappedPoints ?? []) out.push({ lat: s.location.latitude, lng: s.location.longitude });
  }
  return out;
}

export async function reverseGeocode(input: LatLng): Promise<{ address: string; street: string }> {
  const lat = Number(input.lat),
    lng = Number(input.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    throw new Error("Localização inválida.");
  const key = mapsApiKey();
  const json = (await check(
    await fetch(
      `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=pt-BR&result_type=street_address|premise&key=${encodeURIComponent(key)}`,
    ),
  )) as {
    results?: { formatted_address: string; address_components: { long_name: string; types: string[] }[] }[];
  };
  let r = json.results?.[0];
  if (!r) {
    const fallback = (await check(
      await fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=pt-BR&key=${encodeURIComponent(key)}`),
    )) as typeof json;
    r = fallback.results?.[0];
  }
  const street = r?.address_components.find((c) => c.types.includes("route"))?.long_name ?? "";
  return { address: r?.formatted_address ?? "", street };
}

// Short Google Maps links (maps.app.goo.gl) only reveal the target after a redirect,
// which a browser cannot read cross-origin. Ask the rider to paste the address or the
// coordinates instead of the short link.
export async function resolveMapsLink(_input: { url: string }): Promise<{ url: string }> {
  throw new Error("Links curtos do Google Maps não abrem aqui. Abra o link e cole o endereço ou as coordenadas.");
}
