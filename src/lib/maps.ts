import type { NavigationStep } from "./navigation";

export type LatLng = { lat: number; lng: number };
export type Place = { id: string; name: string; address: string; lat: number; lng: number };
export type RoutePlan = {
  polyline: LatLng[];
  distanceMeters: number;
  durationSeconds: number;
  steps: NavigationStep[];
  order: number[];
};

const MAPTILER = "https://api.maptiler.com";
// Servidor público de demonstração do OSRM: sem chave, mas sem SLA. Para uso
// intenso, troque por um provedor próprio (self-hosted ou pago).
const OSRM = "https://router.project-osrm.org";

function env(key: string): string | undefined {
  return (import.meta.env as Record<string, string | undefined>)[key];
}

// Chave do MapTiler embutida no build. É uma chave de navegador (fica visível no
// site), então restrinja por site no painel do MapTiler. A variável
// VITE_MAPTILER_KEY, quando definida, tem prioridade sobre esta.
const MAPTILER_KEY = "I3BQqKxS0KkTSg7tfLSk";

/** Chave do MapTiler (mapa e busca de endereço). */
export function maptilerKey(): string {
  return env("VITE_MAPTILER_KEY") || MAPTILER_KEY;
}

/** URL dos tiles raster do mapa, para o Leaflet. */
export function maptilerTiles(key: string): string {
  return `${MAPTILER}/maps/streets-v4/256/{z}/{x}/{y}.png?key=${encodeURIComponent(key)}`;
}

/** Decodifica polyline codificada com precisão 5 — formato devolvido pelo OSRM. */
export function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

type MaptilerFeature = { id: string; text: string; place_name: string; center: [number, number] };

async function maptilerGeocode(query: string, params: Record<string, string>): Promise<MaptilerFeature[]> {
  // A vírgula das coordenadas ("lng,lat") precisa ficar literal na URL.
  const path = encodeURIComponent(query).replace(/%2C/g, ",");
  const search = new URLSearchParams({ key: maptilerKey(), language: "pt", ...params });
  const res = await fetch(`${MAPTILER}/geocoding/${path}.json?${search.toString()}`);
  if (!res.ok) throw new Error(`Busca de endereço falhou (${res.status}).`);
  const data = (await res.json()) as { features?: MaptilerFeature[] };
  return data.features ?? [];
}

export async function searchPlaces(input: { query: string; bias?: LatLng }): Promise<Place[]> {
  const params: Record<string, string> = { limit: "6" };
  if (input.bias) params["proximity"] = `${input.bias.lng},${input.bias.lat}`;
  const features = await maptilerGeocode(input.query.trim(), params);
  return features.map((f) => ({
    id: f.id,
    name: f.text || f.place_name,
    address: f.place_name,
    lat: f.center[1],
    lng: f.center[0],
  }));
}

export async function reverseGeocode(pos: LatLng): Promise<{ address: string; street: string }> {
  const features = await maptilerGeocode(`${pos.lng},${pos.lat}`, { limit: "1" });
  const feature = features[0];
  return { address: feature?.place_name ?? "", street: feature?.text ?? "" };
}

type OsrmManeuver = { type: string; modifier?: string; location: [number, number]; exit?: number };
type OsrmStep = { distance: number; duration: number; name: string; geometry: string; maneuver: OsrmManeuver };
type OsrmRoute = {
  code: string;
  message?: string;
  routes?: { geometry: string; distance: number; duration: number; legs: { steps: OsrmStep[] }[] }[];
};
type OsrmTrip = { code: string; waypoints?: { waypoint_index: number }[] };
type OsrmMatch = { code: string; matchings?: { geometry: string }[] };

const coordsOf = (points: LatLng[]) => points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");

async function osrm<T>(path: string): Promise<T> {
  const res = await fetch(`${OSRM}${path}`);
  if (!res.ok) throw new Error(`Serviço de rotas indisponível (${res.status}).`);
  return (await res.json()) as T;
}

function maneuverOf(step: OsrmStep): string {
  const { type, modifier } = step.maneuver;
  const mod = (modifier ?? "").toLowerCase();
  if (mod.includes("uturn")) return mod.includes("left") ? "U_TURN_LEFT" : "U_TURN";
  if (mod.includes("left")) return "TURN_LEFT";
  if (mod.includes("right")) return "TURN_RIGHT";
  if (type === "roundabout" || type === "rotary" || type === "roundabout turn") return "ROUNDABOUT";
  if (type === "arrive") return "ARRIVE";
  return "STRAIGHT";
}

function instructionFor(step: OsrmStep): string {
  const { type, modifier, exit } = step.maneuver;
  const mod = (modifier ?? "").toLowerCase();
  const street = step.name ? ` na ${step.name}` : "";
  if (type === "depart") return `Siga${street}`;
  if (type === "arrive") return "Você chegou ao destino";
  if (type === "roundabout" || type === "rotary" || type === "roundabout turn")
    return `Entre na rotatória${exit ? ` e saia na ${exit}ª saída` : ""}`;
  if (mod.includes("uturn")) return "Faça o retorno";
  if (mod.includes("sharp left")) return `Vire acentuadamente à esquerda${street}`;
  if (mod.includes("sharp right")) return `Vire acentuadamente à direita${street}`;
  if (mod.includes("slight left")) return `Vire levemente à esquerda${street}`;
  if (mod.includes("slight right")) return `Vire levemente à direita${street}`;
  if (mod.includes("left")) return `Vire à esquerda${street}`;
  if (mod.includes("right")) return `Vire à direita${street}`;
  if (type === "merge") return `Entre na via${street}`;
  if (type === "fork") return `Siga pela bifurcação${street}`;
  return `Continue${street}`;
}

function toSteps(steps: OsrmStep[]): NavigationStep[] {
  return steps.map((step) => {
    const geometry = decodePolyline(step.geometry);
    const fallback = { lat: step.maneuver.location[1], lng: step.maneuver.location[0] };
    const start = geometry[0] ?? fallback;
    const end = geometry[geometry.length - 1] ?? start;
    return {
      instruction: instructionFor(step),
      maneuver: maneuverOf(step),
      distanceMeters: step.distance,
      start,
      end,
    };
  });
}

/** Melhor ordem de visita das entregas (OSRM Trip). Cai para a ordem do usuário se falhar. */
async function bestOrder(origin: LatLng, stops: LatLng[]): Promise<number[]> {
  const identity = stops.map((_, i) => i);
  if (stops.length < 3) return identity;
  try {
    const data = await osrm<OsrmTrip>(
      `/trip/v1/driving/${coordsOf([origin, ...stops])}?roundtrip=false&source=first&destination=any&geometries=polyline`,
    );
    const rest = data.waypoints?.slice(1);
    if (data.code !== "Ok" || !rest || rest.length !== stops.length) return identity;
    const order = new Array<number>(stops.length).fill(-1);
    rest.forEach((waypoint, input) => {
      const position = waypoint.waypoint_index;
      if (position >= 1 && position <= stops.length) order[position - 1] = input;
    });
    return order.includes(-1) ? identity : order;
  } catch {
    return identity;
  }
}

export async function planRoute(input: { origin: LatLng; stops: LatLng[] }): Promise<RoutePlan> {
  if (!input.stops.length) throw new Error("Adicione pelo menos uma entrega.");
  const order = await bestOrder(input.origin, input.stops);
  const points = [input.origin, ...order.map((i) => input.stops[i] as LatLng)];
  const data = await osrm<OsrmRoute>(
    `/route/v1/driving/${coordsOf(points)}?overview=full&geometries=polyline&steps=true`,
  );
  const route = data.routes?.[0];
  if (data.code !== "Ok" || !route) throw new Error(data.message || "Não consegui calcular a rota.");
  return {
    polyline: decodePolyline(route.geometry),
    distanceMeters: route.distance,
    durationSeconds: route.duration,
    steps: toSteps(route.legs.flatMap((leg) => leg.steps)),
    order,
  };
}

/** Alinha o trajeto gravado às ruas (OSRM Match), em blocos de 100 pontos. */
export async function snapPath(input: { points: LatLng[] }): Promise<LatLng[]> {
  const points = input.points;
  if (points.length < 2) return points;
  const snapped: LatLng[] = [];
  for (let i = 0; i < points.length - 1; i += 99) {
    const chunk = points.slice(i, i + 100);
    const radiuses = chunk.map(() => 50).join(";");
    const data = await osrm<OsrmMatch>(
      `/match/v1/driving/${coordsOf(chunk)}?overview=full&geometries=polyline&radiuses=${radiuses}`,
    );
    const geometry = data.matchings?.flatMap((m) => decodePolyline(m.geometry)) ?? [];
    if (data.code !== "Ok" || !geometry.length) throw new Error("Não encontrei ruas próximas ao trajeto.");
    snapped.push(...(snapped.length ? geometry.slice(1) : geometry));
  }
  return snapped;
}

// Links curtos (maps.app.goo.gl) não abrem no navegador por causa do CORS.
export async function resolveMapsLink(_input: { url: string }): Promise<{ url: string }> {
  throw new Error("Links curtos do Google Maps não abrem aqui. Abra o link e cole o endereço ou as coordenadas.");
}
