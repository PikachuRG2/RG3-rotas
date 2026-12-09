import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";

export type LatLng = { lat: number; lng: number };
export type Client = { id: string; name: string; street: string; address: string; lat: number; lng: number; user_id?: string };
export type Stop = { id: string; name: string; address: string; lat: number; lng: number };
export type SavedRoute = {
  id: string;
  name: string;
  stops: Stop[];
  snapped_path: LatLng[];
  raw_path: LatLng[];
  distance_m: number;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
};

function env(key: string): string | undefined {
  return (import.meta.env as Record<string, string | undefined>)[key];
}

// Projeto Supabase do app. A chave "anon" é pública por natureza (vai no site),
// então pode ficar embutida. A proteção vem do login + RLS no banco: as rotas são
// privadas de cada conta; os endereços (clientes) são compartilhados para leitura
// — todo mundo logado vê todos — e só o administrador pode apagar. As variáveis
// VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY, quando definidas, têm prioridade.
const SUPABASE_URL = env("VITE_SUPABASE_URL") || "https://aiznyvuppxetsdgqmdyc.supabase.co";
const SUPABASE_ANON_KEY =
  env("VITE_SUPABASE_ANON_KEY") ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFpem55dnVwcHhldHNkZ3FtZHljIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3NzIzNDUsImV4cCI6MjExMTM0ODM0NX0.dLbHQJTQ4I4XZNCU_aGPKgoYxeJoS51GVE5pLLntQ3w";

let cached: SupabaseClient | null = null;

/** Cliente Supabase — a sessão do usuário fica salva no aparelho. */
export function supabase(): SupabaseClient {
  if (!cached) {
    cached = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }
  return cached;
}

function translateAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "E-mail ou senha incorretos.";
  if (m.includes("email not confirmed")) return "Confirme seu e-mail antes de entrar (veja sua caixa de entrada).";
  if (m.includes("already registered") || m.includes("already been registered")) return "Esse e-mail já tem conta. Toque em Entrar.";
  if (m.includes("password should be at least")) return "A senha precisa de pelo menos 6 caracteres.";
  if (m.includes("signups not allowed")) return "O cadastro está desativado neste projeto.";
  if (m.includes("unable to validate email") || m.includes("invalid format")) return "E-mail inválido.";
  if (m.includes("rate limit") || m.includes("for security purposes")) return "Muitas tentativas. Espere um pouco e tente de novo.";
  return message;
}

/** Login, cadastro e sessão. */
export const auth = {
  /** Usuário logado agora (null se ninguém). */
  current: async (): Promise<User | null> => (await supabase().auth.getSession()).data.session?.user ?? null,
  /** Avisa quando alguém entra ou sai. Devolve a função para cancelar. */
  onChange(callback: (user: User | null) => void) {
    const { data } = supabase().auth.onAuthStateChange((_event, session) => callback(session?.user ?? null));
    return () => data.subscription.unsubscribe();
  },
  async signIn(email: string, password: string) {
    const { error } = await supabase().auth.signInWithPassword({ email, password });
    if (error) throw new Error(translateAuthError(error.message));
  },
  /** Devolve "signed-in" quando já entrou, ou "confirm-email" quando precisa confirmar o e-mail. */
  async signUp(email: string, password: string) {
    const { data, error } = await supabase().auth.signUp({ email, password });
    if (error) throw new Error(translateAuthError(error.message));
    return data.session ? ("signed-in" as const) : ("confirm-email" as const);
  },
  async signOut() {
    await supabase().auth.signOut();
  },
};

/** Diz se o usuário logado é o administrador (único que pode apagar endereços). */
export async function loadIsAdmin(): Promise<boolean> {
  const { data, error } = await supabase().from("user_roles").select("role").eq("role", "admin");
  if (error) return false;
  return (data ?? []).length > 0;
}

export async function loadClients(): Promise<Client[]> {
  const { data, error } = await supabase()
    .from("clients")
    .select("id,name,street,address,lat,lng,user_id")
    .order("created_at", { ascending: false });
  if (error) throw new Error("Não consegui carregar seus clientes.");
  return (data ?? []) as Client[];
}

export async function saveClient(client: Client, userId: string): Promise<void> {
  const { error } = await supabase().from("clients").upsert({ ...client, user_id: userId });
  if (error) throw new Error("Não consegui salvar o cliente na nuvem.");
}

export async function deleteClient(id: string): Promise<void> {
  const { error } = await supabase().from("clients").delete().eq("id", id);
  if (error) throw new Error("Não consegui apagar o cliente na nuvem.");
}

export async function loadRoutes(): Promise<SavedRoute[]> {
  const { data, error } = await supabase()
    .from("routes")
    .select("id,name,stops,raw_path,snapped_path,distance_m,started_at,ended_at,created_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error("Não consegui carregar suas rotas.");
  return (data ?? []) as SavedRoute[];
}

export async function saveRoute(route: SavedRoute, userId: string): Promise<void> {
  const { error } = await supabase().from("routes").upsert({
    id: route.id,
    user_id: userId,
    name: route.name,
    stops: route.stops,
    raw_path: route.raw_path,
    snapped_path: route.snapped_path,
    distance_m: route.distance_m,
    started_at: route.started_at,
    ended_at: route.ended_at,
    created_at: route.created_at,
  });
  if (error) throw new Error("Não consegui salvar a rota na nuvem.");
}

export async function deleteRoute(id: string): Promise<void> {
  const { error } = await supabase().from("routes").delete().eq("id", id);
  if (error) throw new Error("Não consegui apagar a rota na nuvem.");
}
