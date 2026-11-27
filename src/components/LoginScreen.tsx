import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { auth } from "@/lib/db";

// Porta de entrada do app: sem login não se vê nem se grava nada (RLS no banco).
export function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"in" | "up">("in");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      if (mode === "in") {
        await auth.signIn(email.trim(), password);
      } else {
        const result = await auth.signUp(email.trim(), password);
        if (result === "confirm-email") {
          toast.success("Conta criada. Confirme pelo link enviado no seu e-mail e depois toque em Entrar.");
          setMode("in");
        } else {
          toast.success("Conta criada. Bem-vindo!");
        }
      }
    } catch (err) {
      toast.error((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-card p-6 shadow-panel">
        <div className="text-center">
          <h1 className="font-display text-3xl font-extrabold uppercase text-primary">Rota Moto</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {mode === "in" ? "Entre para ver seus endereços e rotas." : "Crie sua conta para salvar na nuvem."}
          </p>
        </div>
        <Input
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="Seu e-mail"
          className="h-11"
          required
        />
        <Input
          type="password"
          autoComplete={mode === "in" ? "current-password" : "new-password"}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Senha"
          className="h-11"
          minLength={6}
          required
        />
        <Button type="submit" disabled={busy} className="h-12 w-full font-display text-lg font-bold uppercase">
          {busy ? "Aguarde…" : mode === "in" ? "Entrar" : "Criar conta"}
        </Button>
        <button
          type="button"
          onClick={() => setMode(mode === "in" ? "up" : "in")}
          className="w-full text-center text-sm text-muted-foreground underline"
        >
          {mode === "in" ? "Não tenho conta — criar agora" : "Já tenho conta — entrar"}
        </button>
      </form>
    </div>
  );
}
