import { createFileRoute } from "@tanstack/react-router";
import { DeliveryMap } from "@/components/DeliveryMap";
import { AuthGate } from "@/components/AuthGate";

function Home() {
  return <AuthGate>{(user) => <DeliveryMap userId={user.id} />}</AuthGate>;
}

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Rota Moto — mapa inteligente de entregas" },
      { name: "description", content: "Busque endereços, planeje e grave o trajeto real das suas entregas de moto." },
      { property: "og:title", content: "Rota Moto — mapa inteligente de entregas" },
      { property: "og:description", content: "Busque endereços, planeje e grave o trajeto real das suas entregas de moto." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Home,
});
