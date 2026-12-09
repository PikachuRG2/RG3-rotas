import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { maptilerKey, maptilerTiles, searchPlaces, planRoute, snapPath, reverseGeocode, resolveMapsLink } from "@/lib/maps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InstallPrompt } from "@/components/InstallPrompt";
import { ArrowUp, Compass, CornerUpLeft, CornerUpRight, Flag, Navigation, RotateCcw, RotateCw, Volume2, VolumeX } from "lucide-react";
import { advanceStep, distanceBetween, offRouteFixes, shouldRecalculate, navigationDistance, type NavigationPlan } from "@/lib/navigation";
import { parseCoords } from "@/lib/coords";
import { speak, stopSpeaking, unlockVoice, voiceAvailable } from "@/lib/voice";
import { useKeepAwake } from "@/hooks/use-keep-awake";
import { useHeading, requestCompassPermission } from "@/hooks/use-heading";
import {
  auth,
  deleteClient as deleteClientInCloud,
  deleteRoute as deleteRouteInCloud,
  loadClients as loadClientsInCloud,
  loadIsAdmin,
  loadRoutes as loadRoutesInCloud,
  saveClient as saveClientInCloud,
  saveRoute as saveRouteInCloud,
  type Client,
  type LatLng,
  type SavedRoute,
  type Stop,
} from "@/lib/db";

const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const REC_KEY = "rotamoto-recording";
const ROUTES_KEY = "rotamoto-routes";
const CLIENTS_KEY = "rotamoto-clients";
const COLORS = { plan: "#7aa7ff", live: "#ff8a3d", snapped: "#f5c518", stop: "#2fd07a" };

// ---- Leaflet (carregado do CDN; sem dependência no build) ----
type LeafletIcon = unknown;
type LeafletClick = (event: { latlng: LatLng }) => void;
interface LeafletTileLayer { addTo(map: LeafletMap): LeafletTileLayer; }
interface LeafletMarker { addTo(map: LeafletMap): LeafletMarker; setLatLng(point: LatLng): void; setIcon(icon: LeafletIcon): void; remove(): void; }
interface LeafletPolyline { addTo(map: LeafletMap): LeafletPolyline; setLatLngs(points: LatLng[]): void; remove(): void; }
interface LeafletBounds { extend(point: LatLng): LeafletBounds; isValid(): boolean; }
interface LeafletMap {
  panTo(center: LatLng): void;
  setZoom(zoom: number): void;
  fitBounds(bounds: LeafletBounds, options?: { padding?: [number, number] }): void;
  invalidateSize(): void;
  on(event: "click", handler: LeafletClick): void;
  off(event: "click", handler: LeafletClick): void;
}
interface LeafletStatic {
  map(element: HTMLElement, options?: Record<string, unknown>): LeafletMap;
  tileLayer(url: string, options?: Record<string, unknown>): LeafletTileLayer;
  marker(point: LatLng, options?: { icon?: LeafletIcon; title?: string; zIndexOffset?: number }): LeafletMarker;
  divIcon(options: { className?: string; html?: string; iconSize?: [number, number]; iconAnchor?: [number, number] }): LeafletIcon;
  polyline(points: LatLng[], options?: Record<string, unknown>): LeafletPolyline;
  latLngBounds(points: LatLng[]): LeafletBounds;
}

const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";

// Carrega o Leaflet UMA vez (CSS + JS) e devolve o namespace global.
function loadLeaflet(): Promise<LeafletStatic> {
  const holder = window as unknown as { L?: LeafletStatic; __leaflet?: Promise<LeafletStatic> };
  if (holder.L) return Promise.resolve(holder.L);
  if (holder.__leaflet) return holder.__leaflet;
  const promise = new Promise<LeafletStatic>((resolve, reject) => {
    if (!document.querySelector("link[data-leaflet]")) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = LEAFLET_CSS;
      link.dataset["leaflet"] = "true";
      document.head.appendChild(link);
    }
    const script = document.createElement("script");
    script.src = LEAFLET_JS;
    script.async = true;
    script.onload = () => {
      const leaflet = (window as unknown as { L?: LeafletStatic }).L;
      if (leaflet) resolve(leaflet);
      else reject(new Error("Mapa não carregou."));
    };
    script.onerror = () => reject(new Error("Falha ao carregar o mapa."));
    document.head.appendChild(script);
  });
  holder.__leaflet = promise;
  return promise;
}

function numberIcon(L: LeafletStatic, text: string): LeafletIcon {
  return L.divIcon({
    className: "",
    html: `<span style="display:flex;width:26px;height:26px;align-items:center;justify-content:center;border-radius:9999px;background:${COLORS.stop};border:2px solid #111;color:#111;font-weight:700;font-size:13px">${text}</span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

// Sem login/back-end: rotas e clientes ficam salvos no próprio aparelho.
function readStore<T>(key: string): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}
function writeStore<T>(key: string, items: T[]) {
  localStorage.setItem(key, JSON.stringify(items));
}
const uid = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;

function haversine(a: LatLng, b: LatLng) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const pathLength = (p: LatLng[]) => p.reduce((s, c, i) => { const previous = p[i - 1]; return previous ? s + haversine(previous, c) : s; }, 0);
const km = (m: number) => `${(m / 1000).toFixed(1)} km`;

// Tamanho (px) do quadrado em que o mapa vira para cobrir os cantos da tela em
// qualquer rotação, mas SEM passar do limite de textura dos celulares: no
// Chrome/Android a camada composta não pode passar de 4096 px por lado em
// pixels físicos, senão o navegador pinta o mapa inteiro de preto. Usamos a
// diagonal da tela (o mínimo que cobre em qualquer ângulo) e travamos em
// 4096 / devicePixelRatio.
function coverSizePx(): number {
  if (typeof window === "undefined") return 0;
  const dpr = window.devicePixelRatio || 1;
  const need = Math.hypot(window.innerWidth, window.innerHeight);
  const cap = Math.floor(4096 / dpr) - 1;
  return Math.max(320, Math.min(need, cap));
}

export function DeliveryMap({ userId }: { userId: string }) {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const markers = useRef<LeafletMarker[]>([]);
  const meMarker = useRef<LeafletMarker | null>(null);
  const planLine = useRef<LeafletPolyline | null>(null);
  const liveLine = useRef<LeafletPolyline | null>(null);
  const snapLine = useRef<LeafletPolyline | null>(null);
  const watchId = useRef<number | null>(null);
  const homeWatch = useRef<number | null>(null);
  const plannedPath = useRef<LatLng[]>([]);
  const remainingStops = useRef<Stop[]>([]);
  const deviation = useRef(0);
  const lastRecalculation = useRef(0);
  const navigationSession = useRef(0);
  const recalculationPending = useRef(false);
  const [recalculating, setRecalculating] = useState(false);
  const [mapDestination, setMapDestination] = useState(false);

  const [L, setL] = useState<LeafletStatic | null>(null);
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState<LatLng | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Stop[]>([]);
  const [searching, setSearching] = useState(false);
  const [stops, setStops] = useState<Stop[]>([]);
  const [plan, setPlan] = useState<NavigationPlan | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [recording, setRecording] = useState(false);
  const [raw, setRaw] = useState<LatLng[]>([]);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [routes, setRoutes] = useState<SavedRoute[]>([]);
  const [tab, setTab] = useState<"entregas" | "clientes" | "historico">("entregas");
  const [clients, setClients] = useState<Client[]>([]);
  const [clientName, setClientName] = useState("");
  const [savingClient, setSavingClient] = useState(false);
  const [open, setOpen] = useState(true);
  const [voiceOn, setVoiceOn] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [twisting, setTwisting] = useState(false);
  const [coverPx, setCoverPx] = useState(coverSizePx);
  const rotationRef = useRef(0);
  const spokenInstruction = useRef("");

  // Mantém a tela acesa enquanto o app estiver aberto em primeiro plano.
  useKeepAwake(true);
  const compass = useHeading(recording);
  const [gpsHeading, setGpsHeading] = useState<number | null>(null);
  const heading = recording ? compass ?? gpsHeading ?? 0 : 0;

  useEffect(() => {
    if (!recording || !me || !plan) return;
    setStepIndex((current) => advanceStep(plan.steps, current, me));
  }, [recording, me, plan]);

  // Anuncia a próxima manobra em voz alta quando ela muda (e a chegada).
  useEffect(() => {
    if (!recording || !plan || !voiceOn) { spokenInstruction.current = ""; return; }
    const steps = plan.steps;
    const phrase = stepIndex >= steps.length
      ? "Você chegou ao destino"
      : (steps[stepIndex + 1] ?? steps[stepIndex])?.instruction;
    if (!phrase || spokenInstruction.current === phrase) return;
    spokenInstruction.current = phrase;
    speak(phrase);
  }, [recording, plan, stepIndex, voiceOn]);

  useEffect(() => {
    if (!recording || !me || !plan) return;
    const next = remainingStops.current[0];
    if (next && distanceBetween(me, next) <= 25) remainingStops.current = remainingStops.current.slice(1);
    if (!remainingStops.current.length) return;
    deviation.current = offRouteFixes(me, plannedPath.current, deviation.current);
    if (!shouldRecalculate(deviation.current, Date.now(), lastRecalculation.current, recalculationPending.current)) return;
    lastRecalculation.current = Date.now();
    recalculationPending.current = true;
    setRecalculating(true);
    const session = navigationSession.current;
    const list = [...remainingStops.current];
    void planRoute({ origin: me, stops: list.map(({ lat, lng }) => ({ lat, lng })) }).then((r) => {
      if (session !== navigationSession.current) return;
      remainingStops.current = r.order.map((i) => list[i]).filter((s): s is Stop => !!s);
      drawPlan(r.polyline);
      setPlan(r);
      setStepIndex(0);
      deviation.current = 0;
    }).catch(() => {
      if (session === navigationSession.current) toast.error("Não consegui recalcular. Vou tentar novamente.");
    }).finally(() => {
      recalculationPending.current = false;
      setRecalculating(false);
    });
  }, [recording, me, plan]);

  // Release GPS on unmount and invalidate in-flight route updates.
  useEffect(() => () => {
    navigationSession.current++;
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    if (homeWatch.current !== null) navigator.geolocation.clearWatch(homeWatch.current);
    stopSpeaking();
  }, []);

  // Map init (Leaflet + tiles do MapTiler)
  useEffect(() => {
    let cancelled = false;
    let key: string;
    try {
      key = maptilerKey();
    } catch (err) {
      toast.error((err as Error).message);
      return;
    }
    loadLeaflet().then((leaflet) => {
      if (cancelled || !mapEl.current) return;
      const instance = leaflet.map(mapEl.current, { center: [-23.55, -46.63], zoom: 14, zoomControl: true });
      leaflet.tileLayer(maptilerTiles(key), {
        maxZoom: 19,
        attribution:
          '© <a href="https://www.maptiler.com/">MapTiler</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(instance);
      map.current = instance;
      setL(leaflet);
      setReady(true);
    }).catch((e) => toast.error((e as Error).message));
    return () => { cancelled = true; };
  }, []);

  // Ao iniciar/parar o trajeto (ou girar com os dedos) o contêiner do mapa sai
  // de "tela cheia" para um quadrado maior, que cobre os cantos quando o mapa
  // gira. O Leaflet calcula o tamanho só na criação e em `resize` da janela —
  // por isso os tiles ficavam faltando e só voltavam ao girar o celular. O
  // ResizeObserver avisa o Leaflet sempre que o contêiner muda de tamanho.
  useEffect(() => {
    if (!ready || !mapEl.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => map.current?.invalidateSize());
    observer.observe(mapEl.current);
    return () => observer.disconnect();
  }, [ready]);

  // Recalcula o quadrado que cobre a tela (ver coverSizePx) quando a janela muda
  // de tamanho ou de orientação.
  useEffect(() => {
    const update = () => setCoverPx(coverSizePx());
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);

  // Guarda o giro atual para o gesto começar sempre do valor certo.
  useEffect(() => { rotationRef.current = rotation; }, [rotation]);

  // Gira o mapa com dois dedos (360°), como no Google Maps. O Leaflet não tem
  // rotação nativa, então giramos o contêiner por CSS — como já é feito no modo
  // rota. O gesto roda na fase de captura e interrompe a propagação do toque,
  // senão o Leaflet entenderia os dois dedos como zoom por pinça e arrasto.
  useEffect(() => {
    const el = mapEl.current;
    if (!el || !ready || recording) return;

    let startAngle = 0;
    let startRotation = 0;
    let active = false;

    const angleOf = (touches: TouchList) => {
      const a = touches[0];
      const b = touches[1];
      return (Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX) * 180) / Math.PI;
    };
    const toShortest = (deg: number) => ((deg + 540) % 360) - 180;

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      active = true;
      startAngle = angleOf(event.touches);
      startRotation = rotationRef.current;
      setTwisting(true);
    };
    const onMove = (event: TouchEvent) => {
      if (!active || event.touches.length !== 2) return;
      event.stopPropagation();
      event.preventDefault();
      setRotation(toShortest(startRotation + angleOf(event.touches) - startAngle));
    };
    const onEnd = (event: TouchEvent) => {
      if (event.touches.length >= 2) return;
      active = false;
      setTwisting(false);
    };

    el.addEventListener("touchstart", onStart, { capture: true, passive: true });
    el.addEventListener("touchmove", onMove, { capture: true, passive: false });
    el.addEventListener("touchend", onEnd, { capture: true, passive: true });
    el.addEventListener("touchcancel", onEnd, { capture: true, passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart, { capture: true });
      el.removeEventListener("touchmove", onMove, { capture: true });
      el.removeEventListener("touchend", onEnd, { capture: true });
      el.removeEventListener("touchcancel", onEnd, { capture: true });
    };
  }, [ready, recording]);

  useEffect(() => {
    if (!ready || !map.current || !L) return;
    const instance = map.current;
    const handleClick: LeafletClick = (event) => {
      if (recording || busy) return;
      const pos = { lat: event.latlng.lat, lng: event.latlng.lng };
      const id = `map-${pos.lat},${pos.lng}`;
      const destination: Stop = { ...pos, id, name: "Local selecionado", address: `${pos.lat.toFixed(6)}, ${pos.lng.toFixed(6)}` };
      setStops([destination]);
      setMapDestination(true);
      setPlan(null);
      setResults([]);
      setQuery("");
      clearLines();
      setOpen(false);
      void reverseGeocode(pos).then((address) => {
        setStops((current) => current.map((stop) => stop.id === id ? { ...stop, name: address.street || stop.name, address: address.address || stop.address } : stop));
      }).catch(() => { /* The selected coordinate remains usable without an address. */ });
    };
    instance.on("click", handleClick);
    return () => instance.off("click", handleClick);
  }, [ready, recording, busy, L]);

  // Acompanha a posição em tempo real na tela inicial (fora da gravação): o
  // ponto azul anda junto conforme o motoboy se move. Durante a rota quem
  // comanda o GPS é o watch da gravação (startWatch), então aqui pausamos.
  useEffect(() => {
    if (!ready || recording || !navigator.geolocation) return;
    let centered = false;
    let warned = false;
    homeWatch.current = navigator.geolocation.watchPosition(
      (p) => {
        if (p.coords.accuracy > 35) return; // evita pulos por GPS impreciso
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        setMe(pos);
        if (!centered) { centered = true; map.current?.panTo(pos); }
      },
      () => { if (!warned) { warned = true; toast("Ative a localização para ver você no mapa."); } },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
    return () => {
      if (homeWatch.current !== null) navigator.geolocation.clearWatch(homeWatch.current);
      homeWatch.current = null;
    };
  }, [ready, recording]);

  // My position marker
  useEffect(() => {
    if (!ready || !me || !map.current || !L) return;
    const icon: LeafletIcon = recording
      ? L.divIcon({
          className: "",
          html: `<div style="transform:rotate(${heading}deg)"><svg width="34" height="34" viewBox="-17 -17 34 34"><path d="M0,-14 L10,10 L0,4 L-10,10 Z" fill="#4ea1ff" stroke="#fff" stroke-width="2.5"/></svg></div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        })
      : L.divIcon({
          className: "",
          html: `<div style="width:18px;height:18px;border-radius:9999px;background:#4ea1ff;border:3px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.25)"></div>`,
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        });
    if (!meMarker.current) {
      meMarker.current = L.marker(me, { icon, zIndexOffset: 999 }).addTo(map.current);
    } else {
      meMarker.current.setLatLng(me);
      meMarker.current.setIcon(icon);
    }
  }, [ready, me, recording, heading, L]);

  // Stop markers
  useEffect(() => {
    if (!ready || !map.current || !L) return;
    const instance = map.current;
    markers.current.forEach((m) => m.remove());
    markers.current = stops.map((s, i) => L.marker(s, { title: s.name, icon: numberIcon(L, String(i + 1)) }).addTo(instance));
  }, [ready, stops, L]);

  // Live recorded line
  useEffect(() => {
    if (!ready || !map.current || !L) return;
    if (!liveLine.current) liveLine.current = L.polyline([], { color: COLORS.live, weight: 5, opacity: 0.9 }).addTo(map.current);
    liveLine.current.setLatLngs(raw);
  }, [ready, raw, L]);

  // Resume an interrupted recording
  useEffect(() => {
    const saved = localStorage.getItem(REC_KEY);
    if (!saved) return;
    try {
      const s = JSON.parse(saved) as { raw: LatLng[]; stops: Stop[]; startedAt: string };
      setRaw(s.raw); setStops(s.stops); setStartedAt(s.startedAt);
      startWatch();
      toast("Gravação retomada.");
    } catch { localStorage.removeItem(REC_KEY); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (recording && startedAt) localStorage.setItem(REC_KEY, JSON.stringify({ raw, stops, startedAt }));
  }, [recording, raw, stops, startedAt]);

  // Só o administrador pode apagar endereços — os demais apenas veem.
  useEffect(() => {
    let cancelled = false;
    void loadIsAdmin().then((admin) => { if (!cancelled) setIsAdmin(admin); });
    return () => { cancelled = true; };
  }, [userId]);

  // Sincroniza com a nuvem: carrega o que já está na conta e envia o que só
  // existe no aparelho (migração dos endereços salvos antes de haver banco).
  useEffect(() => {
    let cancelled = false;
    const localClients = readStore<Client>(CLIENTS_KEY);
    const localRoutes = readStore<SavedRoute>(ROUTES_KEY);
    void (async () => {
      try {
        const [cloudClients, cloudRoutes] = await Promise.all([loadClientsInCloud(), loadRoutesInCloud()]);
        if (cancelled) return;
        const missingClients = localClients.filter((local) => !cloudClients.some((cloud) => cloud.id === local.id));
        const missingRoutes = localRoutes.filter((local) => !cloudRoutes.some((cloud) => cloud.id === local.id));
        await Promise.all([
          ...missingClients.map((client) => saveClientInCloud(client, userId).catch(() => {})),
          ...missingRoutes.map((route) => saveRouteInCloud(route, userId).catch(() => {})),
        ]);
        if (cancelled) return;
        const mergedClients = [...missingClients, ...cloudClients];
        const mergedRoutes = [...missingRoutes, ...cloudRoutes].sort((a, b) => b.created_at.localeCompare(a.created_at));
        setClients(mergedClients);
        writeStore(CLIENTS_KEY, mergedClients);
        setRoutes(mergedRoutes);
        writeStore(ROUTES_KEY, mergedRoutes);
        const sent = missingClients.length + missingRoutes.length;
        if (sent) toast.success(`Enviei ${sent} ${sent === 1 ? "item salvo no aparelho" : "itens salvos no aparelho"} para a nuvem.`);
      } catch {
        if (cancelled) return;
        setClients(localClients);
        setRoutes(localRoutes);
        toast.error("Sem conexão com a nuvem. Mostrando o que está salvo no aparelho.");
      }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  function persistClients(next: Client[]) {
    writeStore(CLIENTS_KEY, next);
    setClients(next);
  }

  async function saveClient() {
    const name = clientName.trim();
    if (!name) { toast.error("Digite o nome do cliente."); return; }
    if (!navigator.geolocation) { toast.error("GPS indisponível."); return; }
    setSavingClient(true);
    try {
      const p = await new Promise<GeolocationPosition>((ok, fail) =>
        navigator.geolocation.getCurrentPosition(ok, fail, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }));
      const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
      let addr = { address: "", street: "" };
      try { addr = await reverseGeocode(pos); } catch { /* keep coords */ }
      const client: Client = { id: uid(), name: name.slice(0, 100), ...addr, ...pos };
      persistClients([client, ...readStore<Client>(CLIENTS_KEY)]);
      try {
        await saveClientInCloud(client, userId);
        toast.success(`${name} salvo${p.coords.accuracy > 30 ? ` (precisão ${Math.round(p.coords.accuracy)} m)` : ""}`);
      } catch {
        toast.warning(`${name} salvo no aparelho, mas não subiu para a nuvem.`);
      }
      setClientName("");
    } catch (err) { toast.error((err as Error).message || "Não consegui pegar sua localização."); }
    setSavingClient(false);
  }

  function deleteClient(id: string) {
    persistClients(readStore<Client>(CLIENTS_KEY).filter((x) => x.id !== id));
    void deleteClientInCloud(id).catch(() => toast.error("Apaguei no aparelho, mas a nuvem não respondeu."));
  }

  async function routeToClient(c: Client) {
    setMapDestination(false);
    const s: Stop = { id: `client-${c.id}`, name: `👤 ${c.name}`, address: c.address || c.street, lat: c.lat, lng: c.lng };
    const list = stops.some((p) => p.id === s.id) ? stops : [...stops, s];
    setStops(list); setResults([]); setQuery(""); setTab("entregas");
    await optimize(list);
  }

  const q = norm(query.trim());
  const matchedClients = q.length >= 2 ? clients.filter((c) => norm(`${c.name} ${c.street} ${c.address}`).includes(q)).slice(0, 8) : [];

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 3) return;
    setSearching(true);
    try {
      let text = query.trim();
      if (/^https:\/\/(maps\.app\.)?goo\.gl\//.test(text)) {
        text = (await resolveMapsLink({ url: text })).url;
      }
      const c = parseCoords(text);
      if (!c && text !== query.trim()) throw new Error("Não achei a localização nesse link.");
      if (c) {
        let addr = { address: "", street: "" };
        try { addr = await reverseGeocode(c); } catch { /* keep coords */ }
        setResults([{ id: `coord-${c.lat},${c.lng}`, name: addr.street || "Coordenada", address: addr.address || `${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`, ...c }]);
      } else
      setResults(await searchPlaces({ query, ...(me ? { bias: me } : {}) }));
    } catch (err) { toast.error((err as Error).message); }
    setSearching(false);
  }

  function addStop(s: Stop) {
    setMapDestination(false);
    setStops((prev) => (prev.some((p) => p.id === s.id) ? prev : [...prev, s]));
    setResults([]); setQuery(""); setPlan(null);
    clearLines();
    map.current?.panTo(s);
  }

  function clearLines() {
    planLine.current?.remove(); planLine.current = null;
    plannedPath.current = [];
    snapLine.current?.remove(); snapLine.current = null;
  }

  function drawPlan(points: LatLng[]) {
    if (!L || !map.current) return;
    clearLines();
    plannedPath.current = points;
    planLine.current = L.polyline(points, { color: COLORS.plan, weight: 7, opacity: 1 }).addTo(map.current);
  }

  async function optimize(list: Stop[] = stops, origin = me, overview = true) {
    if (!origin) { toast.error("Preciso da sua localização para planejar."); return false; }
    if (!list.length || !ready || !map.current || !L) return false;
    setBusy(true);
    try {
      const r = await planRoute({ origin, stops: list.map(({ lat, lng }) => ({ lat, lng })) });
      const ordered = r.order.map((i) => list[i]).filter((x): x is Stop => !!x);
      setStops(ordered);
      remainingStops.current = ordered;
      drawPlan(r.polyline);
      if (overview && plannedPath.current.length) map.current.fitBounds(L.latLngBounds(plannedPath.current), { padding: [60, 60] });
      setPlan(r);
      setStepIndex(0);
      return true;
    } catch (err) { toast.error((err as Error).message); return false; }
    finally { setBusy(false); }
  }

  function startWatch() {
    if (!navigator.geolocation) { toast.error("Seu aparelho não tem GPS disponível."); return; }
    navigationSession.current++;
    deviation.current = 0;
    lastRecalculation.current = 0;
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    setRecording(true);
    void requestCompassPermission();
    map.current?.setZoom(18);
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        if (p.coords.accuracy > 35) return; // ignore imprecise fixes
        setMe(pos);
        if (p.coords.heading !== null && !Number.isNaN(p.coords.heading) && (p.coords.speed ?? 0) > 2) setGpsHeading(p.coords.heading);
        setRaw((prev) => {
          const last = prev[prev.length - 1];
          if (last && haversine(last, pos) < 6) return prev;
          return [...prev, pos];
        });
        map.current?.panTo(pos);
      },
      (err) => toast.error(`GPS: ${err.message}`),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }

  async function start() {
    if (!ready || busy || recording) return;
    if (voiceOn) unlockVoice();
    void requestCompassPermission();
    if (!navigator.geolocation) { toast.error("Seu aparelho não tem GPS disponível."); return; }
    setBusy(true);
    let origin: LatLng;
    try {
      const p = await new Promise<GeolocationPosition>((ok, fail) => navigator.geolocation.getCurrentPosition(ok, fail, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }));
      if (p.coords.accuracy > 35) throw new Error("GPS impreciso. Aguarde em um local aberto e tente novamente.");
      origin = { lat: p.coords.latitude, lng: p.coords.longitude };
      setMe(origin);
    } catch { toast.error("Não consegui sua localização precisa. Ative o GPS e tente novamente."); setBusy(false); return; }
    if (stops.length && !(await optimize(stops, origin, false))) return;
    setBusy(false);
    snapLine.current?.remove(); snapLine.current = null;
    setRaw([origin]);
    setStartedAt(new Date().toISOString());
    startWatch();
    map.current?.panTo(origin);
    setOpen(false);
  }

  async function finish() {
    navigationSession.current++;
    setRecalculating(false);
    stopSpeaking();
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    setRecording(false);
    if (raw.length < 2) {
      localStorage.removeItem(REC_KEY);
      setRaw([]);
      { toast("Trajeto muito curto, nada foi salvo."); return; }
    }
    setBusy(true);
    let snapped: LatLng[] = raw;
    try {
      snapped = await snapPath({ points: raw });
    } catch (err) {
      toast.error(`Não consegui alinhar às ruas: ${(err as Error).message}. Salvando trajeto do GPS.`);
    }
    const name = stops.length ? stops.map((s) => s.name).slice(0, 2).join(" → ") : "Trajeto livre";
    const endedAt = new Date().toISOString();
    const record: SavedRoute = {
      id: uid(), name, stops, raw_path: raw, snapped_path: snapped, distance_m: pathLength(snapped),
      started_at: startedAt, ended_at: endedAt, created_at: endedAt,
    };
    const next = [record, ...readStore<SavedRoute>(ROUTES_KEY)];
    writeStore(ROUTES_KEY, next);
    setRoutes(next);
    localStorage.removeItem(REC_KEY);
    drawSnapped(snapped);
    setRaw([]); setStops([]); setPlan(null); setStepIndex(0);
    let inCloud = true;
    try { await saveRouteInCloud(record, userId); } catch { inCloud = false; }
    setBusy(false);
    if (inCloud) toast.success("Rota salva!");
    else toast.warning("Rota salva no aparelho, mas não subiu para a nuvem.");
  }

  function drawSnapped(path: LatLng[]) {
    if (!L || !map.current) return;
    clearLines();
    snapLine.current = L.polyline(path, { color: COLORS.snapped, weight: 6, opacity: 1 }).addTo(map.current);
    if (path.length) map.current.fitBounds(L.latLngBounds(path), { padding: [60, 60] });
  }

  function showRoute(r: SavedRoute) {
    if (!map.current || !L || recording) return;
    setPlan(null);
    drawSnapped(r.snapped_path?.length ? r.snapped_path : r.raw_path);
    markers.current.forEach((m) => m.remove());
    markers.current = (r.stops ?? []).map((s, i) => L.marker(s, { icon: numberIcon(L, String(i + 1)) }).addTo(map.current!));
    setOpen(false);
  }

  function removeRoute(id: string) {
    const next = readStore<SavedRoute>(ROUTES_KEY).filter((r) => r.id !== id);
    writeStore(ROUTES_KEY, next);
    setRoutes(next);
    clearLines();
    void deleteRouteInCloud(id).catch(() => toast.error("Apaguei no aparelho, mas a nuvem não respondeu."));
  }

  const recDistance = pathLength(raw);
  const currentStep = plan?.steps[stepIndex];
  const nextStep = plan?.steps[stepIndex + 1];
  const guidance = recording ? nextStep ?? currentStep : currentStep;
  const distanceToTurn = recording && currentStep && me ? distanceBetween(me, currentStep.end) : null;
  const arrived = recording && !!plan?.steps.length && stepIndex >= plan.steps.length;
  const maneuver = guidance?.maneuver ?? "";
  const DirectionIcon = arrived ? Flag : maneuver.includes("U_TURN") ? (maneuver.includes("LEFT") ? RotateCcw : RotateCw)
    : maneuver.includes("LEFT") ? CornerUpLeft : maneuver.includes("RIGHT") ? CornerUpRight : ArrowUp;
  const cover = coverPx ? `${coverPx}px` : "150vmax";

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-background">
      <div
        ref={mapEl}
        className={`absolute left-1/2 top-1/2 z-0 ${twisting ? "" : "transition-transform duration-300 ease-out"}`}
        style={recording || rotation !== 0
          ? { width: cover, height: cover, transform: `translate(-50%, -50%) rotate(${recording ? -heading : rotation}deg)` }
          : { width: "100%", height: "100%", transform: "translate(-50%, -50%)" }}
      />

      {/* Top bar */}
      <header className="absolute left-3 right-3 top-3 z-10 flex items-center justify-between gap-2">
        <span className="rounded-lg bg-card/90 px-3 py-1.5 font-display text-2xl font-extrabold uppercase text-primary shadow-panel backdrop-blur">Rota Moto</span>
        {!recording && rotation !== 0 && (
          <Button variant="secondary" size="icon" aria-label="Voltar o mapa para o norte" title="Voltar ao norte" onClick={() => setRotation(0)}>
            <Compass />
          </Button>
        )}
      </header>

      {(guidance || arrived) && (
        <aside aria-label="Próxima direção" aria-live="polite" className="absolute inset-x-3 top-16 z-10 mx-auto flex max-w-xl items-center gap-3 rounded-lg border border-border bg-card/95 p-3 shadow-panel">
          <DirectionIcon className="h-9 w-9 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-primary">{recalculating ? "Recalculando caminho…" : arrived ? "Destino alcançado" : distanceToTurn !== null ? `${nextStep ? "Em" : "Destino em"} aproximadamente ${navigationDistance(distanceToTurn)}` : "Saída"}</p>
            <p className="text-base font-bold leading-tight">{arrived ? "Fim do caminho planejado" : guidance?.instruction}</p>
          </div>
          {recording && voiceAvailable() && (
            <Button variant="ghost" size="icon" aria-label={voiceOn ? "Desligar voz" : "Ligar voz"} title={voiceOn ? "Desligar voz" : "Ligar voz"} onClick={() => setVoiceOn((v) => !v)}>
              {voiceOn ? <Volume2 /> : <VolumeX />}
            </Button>
          )}
          <Button variant="secondary" size="icon" aria-label="Centralizar na minha localização" title="Minha localização" onClick={() => { if (me) { map.current?.panTo(me); map.current?.setZoom(18); } }}><Navigation /></Button>
        </aside>
      )}

      {recording && (
        <div className={`absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full bg-card/95 px-4 py-2 shadow-panel ${guidance || arrived ? "bottom-24" : "top-16"}`}>
          <span className="rec-pulse h-3 w-3 rounded-full bg-destructive" />
          <span className="font-display text-lg font-bold">GRAVANDO · {km(recDistance)}</span>
        </div>
      )}

      {/* Bottom sheet */}
      <section className="absolute inset-x-0 bottom-0 z-10 mx-auto max-h-[calc(100dvh-12rem)] max-w-xl overflow-y-auto rounded-t-2xl border-t border-border bg-card/95 shadow-panel backdrop-blur md:bottom-4 md:left-4 md:right-auto md:w-[420px] md:rounded-2xl md:border">
        <button onClick={() => setOpen(!open)} className="flex w-full justify-center py-2" aria-label="Abrir painel">
          <span className="h-1.5 w-12 rounded-full bg-muted-foreground/40" />
        </button>

        <div className="px-4 pb-4">
          <InstallPrompt />
          {mapDestination && !recording && stops[0] && (
            <div className="mb-3 flex items-center gap-3" aria-label="Destino selecionado">
              <Flag className="h-5 w-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="font-bold">{stops[0].name}</p>
                <p className="break-words text-xs text-muted-foreground">{stops[0].address}</p>
              </div>
              <Button variant="ghost" size="icon" disabled={busy} aria-label="Cancelar destino" onClick={() => { setStops([]); setMapDestination(false); setPlan(null); clearLines(); setOpen(true); }}>✕</Button>
            </div>
          )}
          {recording ? (
            <Button variant="destructive" disabled={busy} onClick={finish} className="h-14 w-full font-display text-xl font-bold uppercase">
              {busy ? "Alinhando às ruas…" : "Finalizar e salvar rota"}
            </Button>
          ) : (
            <Button disabled={busy || !ready} onClick={start} className="h-14 w-full font-display text-xl font-bold uppercase">
              {busy ? "Calculando caminho…" : `Iniciar trajeto ${stops.length ? `(${stops.length} entregas)` : ""}`}
            </Button>
          )}

          {open && !recording && (
            <div className="mt-4">
              <div className="mb-3 grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
                {(["entregas", "clientes", "historico"] as const).map((t) => (
                  <button key={t} onClick={() => setTab(t)}
                    className={`rounded-md py-1.5 text-sm font-semibold capitalize transition ${tab === t ? "bg-secondary text-foreground" : "text-muted-foreground"}`}>
                    {t === "historico" ? "Rotas salvas" : t === "clientes" ? "Clientes" : "Entregas"}
                  </button>
                ))}
              </div>

              {tab === "clientes" ? (
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">Na porta do cliente, digite o nome e salve usando sua localização atual.</p>
                  <div className="flex gap-2">
                    <Input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="Nome do cliente…" className="h-11" />
                    <Button onClick={saveClient} disabled={savingClient} className="h-11">{savingClient ? "Salvando…" : "Salvar minha localização"}</Button>
                  </div>
                  <ul className="max-h-60 space-y-1.5 overflow-auto">
                    {clients.map((c) => (
                      <li key={c.id} className="flex items-center gap-2 rounded-lg bg-secondary px-3 py-2">
                        <button onClick={() => routeToClient(c)} className="min-w-0 flex-1 text-left">
                          <div className="truncate font-semibold">{c.name}</div>
                          <div className="truncate text-xs text-muted-foreground">{c.address || `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`}</div>
                        </button>
                        {isAdmin && (
                          <button onClick={() => deleteClient(c.id)} className="text-muted-foreground hover:text-destructive" aria-label={`Apagar ${c.name}`}>✕</button>
                        )}
                      </li>
                    ))}
                    {!clients.length && <li className="py-2 text-center text-sm text-muted-foreground">Nenhum cliente salvo ainda.</li>}
                  </ul>
                </div>
              ) : tab === "entregas" ? (
                <div className="space-y-3">
                  <form onSubmit={search} className="flex gap-2">
                    <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Endereço da entrega…" className="h-11" />
                    <Button type="submit" variant="secondary" disabled={searching} className="h-11">{searching ? "…" : "Buscar"}</Button>
                  </form>
                  {matchedClients.length > 0 && (
                    <ul aria-label="Clientes encontrados" className="max-h-48 overflow-auto rounded-lg border border-primary/50">
                      {matchedClients.map((c) => (
                        <li key={c.id}>
                          <button onClick={() => routeToClient(c)} className="w-full border-b border-border px-3 py-2 text-left last:border-0 hover:bg-secondary">
                            <div className="font-semibold"><span className="mr-2 rounded bg-primary px-1.5 py-0.5 text-xs font-bold text-primary-foreground">CLIENTE</span>{c.name}</div>
                            <div className="text-xs text-muted-foreground">{c.address || c.street}</div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {results.length > 0 && (
                    <ul className="max-h-48 overflow-auto rounded-lg border border-border">
                      {results.map((r) => (
                        <li key={r.id}>
                          <button onClick={() => addStop(r)} className="w-full border-b border-border px-3 py-2 text-left last:border-0 hover:bg-secondary">
                            <div className="font-semibold">{r.name}</div>
                            <div className="text-xs text-muted-foreground">{r.address}</div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <ol className="max-h-52 space-y-1.5 overflow-auto">
                    {stops.map((s, i) => (
                      <li key={s.id} className="flex items-center gap-3 rounded-lg bg-secondary px-3 py-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent font-bold text-accent-foreground">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-semibold">{s.name}</div>
                          <div className="truncate text-xs text-muted-foreground">{s.address}</div>
                        </div>
                         <button onClick={() => { setStops(stops.filter((x) => x.id !== s.id)); setPlan(null); clearLines(); }} className="text-muted-foreground hover:text-destructive" aria-label="Remover">✕</button>
                      </li>
                    ))}
                    {!stops.length && <li className="py-2 text-center text-sm text-muted-foreground">Busque e adicione os endereços das entregas.</li>}
                  </ol>
                  {stops.length > 0 && (
                    <Button variant="outline" disabled={busy} onClick={() => optimize()} className="w-full">
                      {busy ? "Calculando…" : "Planejar melhor ordem"}
                    </Button>
                  )}
                  {plan && (
                    <>
                    <p className="text-center text-sm text-muted-foreground">
                      Previsto: <b className="text-foreground">{km(plan.distanceMeters)}</b> · {Math.round(plan.durationSeconds / 60)} min
                    </p>
                    <p className="text-xs text-muted-foreground">Rotas de moto estão em fase de testes; podem não incluir vias adequadas. Respeite a sinalização.</p>
                    {plan.steps.length > 0 && <details className="border-t border-border pt-2">
                      <summary className="cursor-pointer text-sm font-semibold">Conversões · {plan.steps.length}</summary>
                      <ol className="mt-2 max-h-36 space-y-2 overflow-auto">
                        {plan.steps.map((step, i) => <li key={i} className="flex gap-2 text-sm"><span className="text-primary">{i + 1}.</span><div>{step.instruction}<span className="block text-xs text-muted-foreground">{navigationDistance(step.distanceMeters)}</span></div></li>)}
                      </ol>
                    </details>}
                    </>
                  )}
                </div>
              ) : (
                <ul className="max-h-72 space-y-1.5 overflow-auto">
                  {routes.map((r) => (
                    <li key={r.id} className="flex items-center gap-2 rounded-lg bg-secondary px-3 py-2">
                      <button onClick={() => showRoute(r)} className="min-w-0 flex-1 text-left">
                        <div className="truncate font-semibold">{r.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {new Date(r.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · {km(r.distance_m)}
                        </div>
                      </button>
                      <button onClick={() => removeRoute(r.id)} className="text-muted-foreground hover:text-destructive" aria-label="Apagar">✕</button>
                    </li>
                  ))}
                  {!routes.length && <li className="py-2 text-center text-sm text-muted-foreground">Nenhuma rota salva ainda.</li>}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
