import { useEffect, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { auth } from "@/lib/db";
import { LoginScreen } from "@/components/LoginScreen";

// Mostra o app só depois do login; sem sessão, mostra a tela de entrar.
export function AuthGate({ children }: { children: (user: User) => ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    void auth.current().then((current) => {
      if (!active) return;
      setUser(current);
      setReady(true);
    });
    const off = auth.onChange((next) => {
      if (!active) return;
      setUser(next);
      setReady(true);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  if (!ready) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background text-muted-foreground">Carregando…</div>
    );
  }
  if (!user) return <LoginScreen />;
  return <>{children(user)}</>;
}
